import { isDocumentedParallelWitness, reviewedParallelIdentityWitnesses } from './people-parallel-identity-witness.mjs';
import { peopleDigest } from './people-identity-seal.mjs';
import { identityArtifactHash } from './people-identity-artifacts.mjs';
import { memberContract, validateDossierIdentityEvidence, DossierWitnessError, IDENTITY_REVIEW_LIMITS } from './people-identity-dossiers.mjs';
import { localNameKeys } from './people-resolution.mjs';
import { extractionAuthorAgentIds } from './people-extraction-authorship.mjs';
import { compactChapterIdentityReviewPacket, splitChapterIdentityReviewTransport, identityReviewTransportMaxBytes } from './people-identity-review-transport.mjs';
import { semanticIdentitySourceFingerprint, identityChapterChineseFingerprint } from './people-identity-semantic-source.mjs';
import { replayDossierClaimOrdinals } from './people-identity-ordinal-proof.mjs';

const need = (ok, message) => { if (!ok) throw new Error(message); };
const same = (a, b) => peopleDigest(a) === peopleDigest(b);
const only = (value, keys) => value && same(Object.keys(value).sort(), [...keys].sort());
const sha = value => /^[a-f0-9]{64}$/u.test(value ?? '');
const fingerprint = value => /^sha256:[a-f0-9]{64}$/u.test(value ?? '');
const rowKeys = ['caseId','verdict','canonicalPersonId','membershipReviewed','membershipFingerprint','ambiguityReviewed','unresolvedIdentity','reason','sourceWitnesses'];
const dependencyIds = (item, row) => [...new Set([...item.localPeople, item.canonicalMembership.anchorLocalId, ...row.sourceWitnesses.map(w => w.localId)])];
const assignment = item => Object.fromEntries(['id','canonicalPersonId','dossierVersion','canonicalMembership','localPeople','memberVersions'].map(k => [k,item[k]]));

// A singleton's generated claim labels may change while every actual source
// fact/occurrence stays identical. Its whole protected membership is the one
// already-captured semantic dependency. Never infer this for a larger dossier.
function sameProtectedSingleton(before,current){
 const id=before.localPeople[0];
 return before.id===current.id&&before.canonicalPersonId===current.canonicalPersonId&&
  same(before.localPeople,[id])&&same(current.localPeople,[id])&&
  same(before.canonicalMembership.protectedLocalPeople,[id])&&same(current.canonicalMembership.protectedLocalPeople,[id])&&
  before.canonicalMembership.anchorLocalId===id&&current.canonicalMembership.anchorLocalId===id&&
  same(Object.keys(before.memberVersions),[id])&&same(Object.keys(current.memberVersions),[id]);
}

function assertPlan(plan) {
  const { fingerprint: digest, ...body } = plan;
  need(plan.schemaVersion === 1 && plan.kind === 'chapter-identity-dossier-review' && digest === peopleDigest(body) &&
    plan.grantsNewMerges === false && plan.publicFactsQualified === false && plan.metrics?.generatedPairs === 0 &&
    Array.isArray(plan.cases) && plan.cases.length > 0 && new Set(plan.cases.map(c => c.id)).size === plan.cases.length,
    'Changed or invalid original identity source plan');
  for (const [key, maximum] of Object.entries(IDENTITY_REVIEW_LIMITS)) need(Number.isSafeInteger(plan.limits?.[key]) &&
    plan.limits[key] > 0 && plan.limits[key] <= maximum, 'Invalid composition retrieval limit');
  for (const item of plan.cases) need(item.candidateDossiers.length <= plan.limits.maxDossiersPerCase, 'Unbounded composition candidate list');
}

function assertComponent(component, sourcePlan) {
  need(only(component, ['id','schemaVersion','kind','sourcePlanFingerprint','reportText','receipt']) && component.schemaVersion === 1 &&
    component.kind === 'captured-identity-proof-component', 'Invalid captured identity component');
  const { id, ...body } = component;
  need(id === peopleDigest(body) && component.sourcePlanFingerprint === sourcePlan.fingerprint, 'Changed identity component or parent plan');
  const r = component.receipt;
  need(only(r, ['actualReviewerAgentId','runId','authorAgentIds','sourcePacketSha256','transportSha256','reportSha256','reviewedCaseIds','sourcePeople','chapterChinese','sourceEvidenceVersion']) &&
    typeof r.actualReviewerAgentId === 'string' && r.actualReviewerAgentId && typeof r.runId === 'string' && r.runId.trim() &&
    Array.isArray(r.authorAgentIds) && r.authorAgentIds.length && r.authorAgentIds.every(a => typeof a === 'string' && a) &&
    !r.authorAgentIds.includes(r.actualReviewerAgentId) && [r.sourcePacketSha256,r.transportSha256,r.reportSha256].every(sha) &&
    fingerprint(r.chapterChinese) && [1,2].includes(r.sourceEvidenceVersion) && typeof component.reportText === 'string' &&
    identityArtifactHash(Buffer.from(component.reportText)) === r.reportSha256, 'Invalid original component capture provenance');
  const report = JSON.parse(component.reportText);
  need(only(report, ['schemaVersion','planFingerprint','reviewer','reviews']) && only(report.reviewer, ['agentId','name']) &&
    report.schemaVersion === 1 && report.planFingerprint === sourcePlan.fingerprint && report.reviewer.agentId === r.actualReviewerAgentId &&
    typeof report.reviewer.name === 'string' && report.reviewer.name.trim() && Array.isArray(report.reviews) && report.reviews.length &&
    Array.isArray(r.reviewedCaseIds) && new Set(r.reviewedCaseIds).size === r.reviewedCaseIds.length &&
    same(report.reviews.map(row => row.caseId).sort(), [...r.reviewedCaseIds].sort()), 'Original report lost its actual producer, plan or owned cases');
  const cases = new Map(sourcePlan.cases.map(c => [c.id,c])), required = new Set();
  for (const row of report.reviews) {
    need(only(row, row.resolvesHolds === undefined ? rowKeys : [...rowKeys,'resolvesHolds']) && cases.has(row.caseId) && ['approve','hold'].includes(row.verdict) && Array.isArray(row.sourceWitnesses),
      'Invalid original identity case row');
    if (row.resolvesHolds !== undefined) need(row.verdict === 'approve' && Array.isArray(row.resolvesHolds) && row.resolvesHolds.length > 0 && new Set(row.resolvesHolds).size === row.resolvesHolds.length && row.resolvesHolds.every(fingerprint), 'Explicit retained hold component IDs required');
    for (const id of dependencyIds(cases.get(row.caseId), row)) required.add(id);
  }
  need(Array.isArray(r.sourcePeople) && r.sourcePeople.length === required.size && new Set(r.sourcePeople.map(p => p.localId)).size === required.size &&
    r.sourcePeople.every(p => only(p,['localId','fingerprint']) && required.has(p.localId) &&
      (fingerprint(p.fingerprint) || (r.sourceEvidenceVersion === 2 && p.fingerprint === null &&
        p.localId.split(':').slice(0,2).join(':') !== sourcePlan.scope.book + ':' + sourcePlan.scope.chapter))) &&
    (r.sourceEvidenceVersion === 1 || r.sourcePeople.some(p => p.fingerprint === null)), 'Missing original semantic source dependencies');
  return { report, cases, dependencies: new Map(r.sourcePeople.map(p => [p.localId,p.fingerprint])) };
}

export function identityCompositionSourcePlans(bundle,currentPlan) {
  need(bundle?.schemaVersion === 1 && bundle.kind === 'chapter-identity-review-composition' && same(bundle.scope,currentPlan.scope) &&
    Array.isArray(bundle.sourcePlans), 'Wrong retained identity composition');
  const seen = new Set(), result = [];
  for (const parent of [bundle.plan,...bundle.sourcePlans]) {
    assertPlan(parent); need(!seen.has(parent.fingerprint), 'Duplicate retained source plan'); seen.add(parent.fingerprint);
    if (parent.fingerprint !== currentPlan.fingerprint) result.push(parent);
  }
  return result;
}

export function identityOrdinalReplayMembers(plan, replays = []) {
  need(Array.isArray(replays), 'Ordinal replays must be an array');
  const cases = new Map(plan.cases.map(item => [item.id, item]));
  const seen = new Set(), members = new Set();
  for (const row of replays) {
    need(only(row, ['caseId', 'componentId', 'adapters']) && fingerprint(row.componentId) &&
      cases.has(row.caseId) && !seen.has(row.caseId) && Array.isArray(row.adapters) && row.adapters.length,
    'Invalid or duplicate ordinal replay');
    seen.add(row.caseId);
    for (const id of cases.get(row.caseId).canonicalMembership.protectedLocalPeople) members.add(id);
  }
  return members;
}

// The host passes actual captured bytes and producer metadata. Preserve the
// original report text verbatim, including its ORIGINAL plan fingerprint. The
// semantic dependency receipt is derived from the exact original source packet.
export function captureIdentityProofComponent(packetBytes, reportBytes, transportBytes, job, transportPolicy, aggregateJob = null) {
  return captureComponent(packetBytes, reportBytes, transportBytes, job, transportPolicy, aggregateJob, false);
}

// The original native published proof identifies the same reviewer and exact
// report. Pre-partition packets sometimes omit external non-witness mention
// units. Preserve the report bytes but make those cases permanently ineligible.
export function capturePublishedUnpartitionedIdentityComponent(packetBytes, reportBytes, transportBytes, job, transportPolicy, published) {
  const packet = JSON.parse(packetBytes), report = JSON.parse(reportBytes), transport = JSON.parse(transportBytes);
  need(published?.kind === 'chapter-identity-review' && !published.receipt.reviewParts &&
    published.receipt.actualReviewerAgentId === job.agentId && published.receipt.reportFingerprint === peopleDigest(report) &&
    same(published.report, report) && same(published.scope,packet.scope) && same(published.plan,packet.plan) &&
    same(published.receipt.authorAgentIds,job.authorAgentIds) && transport.kind === 'bounded-dossier-source-review-transport' &&
    report.reviews.length === packet.plan.cases.length && report.reviews.every(row => row.verdict === 'approve') &&
    published.receipt.chapterChinese === identityChapterChineseFingerprint({
      units: packet.units.filter(u => u.book === packet.scope.book && u.chapter === packet.scope.chapter),
    }),
    'Exact originally published unpartitioned capture required');
  for(const row of report.reviews) for(const witness of row.sourceWitnesses) {
    const unit=packet.units.find(u=>u.book===witness.book && u.chapter===witness.chapter && u.id===witness.unitId);
    need(unit?.zh.includes(witness.quote), 'Historical packet omitted an actual review witness');
  }
  return captureComponent(packetBytes, reportBytes, transportBytes, job, transportPolicy, null, true);
}

function captureComponent(packetBytes, reportBytes, transportBytes, job, transportPolicy, aggregateJob, allowExternalMentionGaps) {
  const packet = JSON.parse(packetBytes), report = JSON.parse(reportBytes), transport = JSON.parse(transportBytes);
  need(packet.schemaVersion === 1 && packet.kind === 'source-chapter-dossier-review-packet', 'Original source packet required');
  assertPlan(packet.plan);
  need(job.schemaVersion === 1 && ['captured-independent-identity-review-part','captured-independent-identity-review'].includes(job.kind) &&
    job.phase === 'report-recorded' && same(job.scope, packet.scope) && job.sourcePacketSha256 === identityArtifactHash(packetBytes) &&
    job.reportSha256 === identityArtifactHash(reportBytes) && job.transportSha256 === identityArtifactHash(transportBytes) &&
    report.reviewer?.agentId === job.agentId && report.planFingerprint === packet.plan.fingerprint, 'Actual original capture bytes/provenance do not match');
  const compact = compactChapterIdentityReviewPacket(packet), maxBytes = identityReviewTransportMaxBytes(transportPolicy);
  need(compact.sourcePacketSha256 === job.sourcePacketSha256, 'Original packet bytes differ from their native transport reference');
  const expected = Buffer.byteLength(JSON.stringify(compact) + '\n') > maxBytes ? splitChapterIdentityReviewTransport(compact, maxBytes) : [compact];
  need(expected.some(part => identityArtifactHash(Buffer.from(JSON.stringify(part) + '\n')) === job.transportSha256), 'Original transport is not its exact sealed native partition');
  const people = new Map(packet.people.map(p => [p.localId,p])), cases = new Map(packet.plan.cases.map(c => [c.id,c]));
  need(job.kind !== 'captured-independent-identity-review-part' || aggregateJob, 'Captured part requires its exact aggregate author journal');
  need((transport.kind === 'bounded-dossier-source-review-part') === (job.kind === 'captured-independent-identity-review-part'), 'Capture kind differs from the actual native transport');
  if (aggregateJob) need(aggregateJob.schemaVersion === 1 && same(aggregateJob.scope,packet.scope) && Array.isArray(aggregateJob.authorAgentIds) &&
    aggregateJob.kind === 'captured-independent-identity-review-parts' && aggregateJob.phase === 'report-recorded' &&
    aggregateJob.sourcePacketSha256 === job.sourcePacketSha256 && Array.isArray(aggregateJob.parts) && aggregateJob.parts.some(p =>
      p.agentId === job.agentId && p.runId === job.runId && p.reportSha256 === job.reportSha256 && p.transportSha256 === job.transportSha256),
    'Aggregate journal does not contain this actual captured part');
  const authorGroups = [packet.authorAgentIds,job.authorAgentIds ?? [],aggregateJob?.authorAgentIds ?? []];
  need(authorGroups.every(group => Array.isArray(group) && group.every(id => typeof id === 'string' && id)), 'Actual packet/job/aggregate author IDs required');
  need(Array.isArray(report.reviews) && same(report.reviews.map(r => r.caseId).sort(), transport.reviewCases.map(c => c.caseId).sort()), 'Captured report does not cover its exact transport');
  const required = new Set();
  for (const row of report.reviews) {
    need(cases.has(row.caseId) && Array.isArray(row.sourceWitnesses), 'Unknown captured identity case');
    for (const witness of row.sourceWitnesses) {
      if (!isDocumentedParallelWitness(witness)) continue;
      const person = people.get(witness.localId);
      const units = new Map(transport.units.map(unit => [[unit.book, unit.chapter, unit.id].join(':'), unit.zh]));
      need(person && reviewedParallelIdentityWitnesses(person, units, row.sourceWitnesses).includes(witness),
        'Captured independent parallel requires both exact source passages in the selected transport');
    }
    for (const id of dependencyIds(cases.get(row.caseId), row)) required.add(id);
  }
  const sourcePeople = [...required].sort().map(localId => {
    const person = people.get(localId);
    need(person, 'Missing captured primary person ' + localId);
    const units = packet.units.filter(u => u.book === person.book && u.chapter === person.chapter);
    if (allowExternalMentionGaps && (person.book !== packet.scope.book || person.chapter !== packet.scope.chapter)) {
      const available = new Set(units.map(unit => unit.id));
      const prefix = person.book + ':' + person.chapter + ':';
      need(person.claims.every(claim => claim.evidence.every(id => id.startsWith(prefix) && available.has(id.slice(prefix.length)))),
        'Historical packet omitted primary claim evidence');
      if (person.mentions.some(mention => !available.has(mention.unit.id))) return { localId, fingerprint: null };
    }
    return { localId, fingerprint: semanticIdentitySourceFingerprint(person, { units }) };
  });
  const body = { schemaVersion: 1, kind: 'captured-identity-proof-component', sourcePlanFingerprint: packet.plan.fingerprint,
    reportText: Buffer.from(reportBytes).toString('utf8'), receipt: {
      actualReviewerAgentId: job.agentId, runId: job.runId, authorAgentIds: [...new Set(authorGroups.flat())],
      sourcePacketSha256: job.sourcePacketSha256, transportSha256: job.transportSha256, reportSha256: job.reportSha256,
      reviewedCaseIds: transport.reviewCases.map(c => c.caseId), sourceEvidenceVersion: sourcePeople.some(p => p.fingerprint === null) ? 2 : 1,
      chapterChinese: identityChapterChineseFingerprint({ units: packet.units.filter(u => u.book === packet.scope.book && u.chapter === packet.scope.chapter) }),
      sourcePeople } };
  const component = { id: peopleDigest(body), ...body }; assertComponent(component, packet.plan);
  return { sourcePlan: packet.plan, component };
}

function currentEvidence(view, sourceChapters, scope) {
  const localPeople = new Map(), memberVersions = new Map(), units = new Map(), subjects = new Map(), ownKey = scope.book + ':' + scope.chapter;
  const own = sourceChapters.get(ownKey); need(own, 'Current native-validated target chapter required');
  for (const [key, source] of sourceChapters) {
    need(key === source.extraction.book + ':' + source.extraction.chapter, 'Current composition source scope mismatch');
    for (const [id, person] of source.localPeople) {
      need(id === person.localId && !localPeople.has(id), 'Duplicate or misattributed current composition person');
      localPeople.set(id,person); memberVersions.set(id, peopleDigest(memberContract(person,localNameKeys(person))));
      if (key === ownKey) {
        const canonical = view.localPersonMap.get(id); need(canonical, 'Missing current accepted canonical identity ' + id);
        if (!subjects.has(canonical)) subjects.set(canonical,[]); subjects.get(canonical).push(id);
      }
    }
    for (const unit of source.packet.units) { const id = key + ':' + unit.id; need(!units.has(id), 'Duplicate composition primary unit'); units.set(id,unit.zh); }
  }
  return { index: { ...view, localPeople, memberVersions, chapters: new Map([[ownKey,subjects]]) }, units, own, ownKey };
}

// This validator projection is private and never saved as a new model report.
// It passes an unchanged original case row through the existing native case
// gate. Original plan/report byte hashes remain in the immutable component.
function validateOneCase(evidence, plan, item, report, row, actualAuthors) {
  const {resolvesHolds, ...nativeRow} = row;
  row = nativeRow;
  const body = { ...plan, cases: [item] }; delete body.fingerprint;
  const projection = { ...body, fingerprint: peopleDigest(body) };
  const scoped = { ...evidence.index, chapters: new Map([[evidence.ownKey, new Map([[item.canonicalPersonId,item.localPeople]])]]) };
  return validateDossierIdentityEvidence(scoped, projection, { ...report, planFingerprint: projection.fingerprint, reviews: [row] },
    evidence.units, report.reviewer.agentId, actualAuthors, localNameKeys);
}

// Expected source/case changes become explicit remaining work. Malformed
// captures, provenance failures and impossible native states always throw.
export function reconcileIdentityProofComposition(view, sourceChapters, plan, sourcePlans, components, ordinalReplays = []) {
  assertPlan(plan);
  identityOrdinalReplayMembers(plan, ordinalReplays);
  const evidence = currentEvidence(view, sourceChapters, plan.scope), authors = extractionAuthorAgentIds(evidence.own.extraction);
  const currentCases = new Map(plan.cases.map(c => [c.id,c])), parents = new Map([[plan.fingerprint,plan]]);
  const replayByCase = new Map(ordinalReplays.map(row => [row.caseId, row]));
  const replayMembership = new Map(ordinalReplays.map(row => [currentCases.get(row.caseId).canonicalPersonId, []]));
  if (replayMembership.size) for (const [id, canonical] of view.localPersonMap) replayMembership.get(canonical)?.push(id);
  const appliedReplays = new Set();
  need(Array.isArray(sourcePlans) && Array.isArray(components), 'Explicit original plans/components required');
  for (const parent of sourcePlans) { assertPlan(parent); need(!parents.has(parent.fingerprint), 'Duplicate original plan'); parents.set(parent.fingerprint,parent); }
  const componentById = new Map(components.map(component => [component.id, component]));
  const currentApprovedCases = new Set(components.filter(component => component.sourcePlanFingerprint === plan.fingerprint)
    .flatMap(component => JSON.parse(component.reportText).reviews.filter(row => row.verdict === 'approve').map(row => row.caseId)));
  const eligible = new Map(), invalidated = [], held = [], componentIds = new Set(), currentFingerprints = new Map();
  for (const component of components) {
    need(!componentIds.has(component.id), 'Duplicate captured identity component'); componentIds.add(component.id);
    const parent = parents.get(component.sourcePlanFingerprint); need(parent && same(parent.scope, plan.scope), 'Missing/wrong-scope original source plan');
    const original = assertComponent(component,parent), actualAuthors = [...new Set([...component.receipt.authorAgentIds,...authors])];
    need(!actualAuthors.includes(component.receipt.actualReviewerAgentId), 'Current or original extractor cannot independently review their own person');
    for (const row of original.report.reviews) {
      const before = original.cases.get(row.caseId), current = currentCases.get(row.caseId);
      const replay = replayByCase.get(row.caseId);
      const ordinalRebind = replay?.componentId === component.id;
      need(!replay || row.verdict !== 'hold', 'Ordinal replay cannot clear a retained hold');
      let reason = null, singletonRebind = false;
      if (!current) reason = 'Current chapter case or canonical membership changed';
      else if (!same(assignment(before),assignment(current))) {
        if (ordinalRebind) {
          need(row.verdict === 'approve' && row.unresolvedIdentity === true && !row.resolvesHolds?.length &&
            row.membershipReviewed === true && row.membershipFingerprint === before.canonicalMembership.fingerprint,
          'Ordinal replay requires an original approval with preserved uncertainty and no hold resolution');
          const members = current.canonicalMembership.protectedLocalPeople;
          need(same([...replayMembership.get(current.canonicalPersonId)].sort(), [...members].sort()),
            'Ordinal replay requires the whole current canonical membership');
          const contracts = members.map(id => {
            const person = evidence.index.localPeople.get(id);
            need(person, `Missing current ordinal replay source person ${id}`);
            return memberContract(person, localNameKeys(person));
          });
          const proof = replayDossierClaimOrdinals(before, current, contracts, replay.adapters);
          need(!proof.retrievalChanged, 'Ordinal replay requires unchanged candidate retrieval');
        }
        else if(row.unresolvedIdentity===true&&sameProtectedSingleton(before,current))singletonRebind=true;
        else reason = 'Current assigned dossier, member or anchor contract changed';
      }
      else if (!row.unresolvedIdentity && !same(before,current)) reason = 'Previously certain candidate search changed; fresh ambiguity review required';
      if (!reason && component.receipt.chapterChinese !== identityChapterChineseFingerprint(evidence.own.packet)) reason = 'Full target Chinese or unit coverage changed';
      if (!reason) for (const id of dependencyIds(before,row)) {
        if (original.dependencies.get(id) === null) { reason = 'Original review omitted external mention context: ' + id; break; }
        const person = evidence.index.localPeople.get(id), source = person && sourceChapters.get(person.book + ':' + person.chapter);
        need(source, 'Missing current native-validated review dependency ' + id);
        if (!currentFingerprints.has(id)) currentFingerprints.set(id, semanticIdentitySourceFingerprint(person,source.packet));
        if (currentFingerprints.get(id) !== original.dependencies.get(id)) { reason = 'Primary context, claims or name occurrences changed: ' + id; break; }
      }
      // Reuse only an exact resolved case from one original plan. All current
      // Chinese, semantic dependencies, membership and retrieval must still match.
      if (!reason && row.resolvesHolds?.length && parent.fingerprint !== plan.fingerprint &&
          (!same(before,current) || currentApprovedCases.has(row.caseId) ||
           row.resolvesHolds.some(id => componentById.get(id)?.sourcePlanFingerprint !== parent.fingerprint)))
        reason = 'Hold resolution requires a fresh current-plan capture from the original independent reviewer';
      if (reason) { invalidated.push({ componentId: component.id,caseId: row.caseId,reason }); continue; }
      if (row.verdict === 'hold') { held.push({ componentId: component.id,caseId: row.caseId,reason: row.reason }); continue; }
      need(!eligible.has(row.caseId), 'Duplicate eligible independent case proofs require explicit reconciliation');
      // Only after ALL original semantic dependencies and full Chinese match,
      // validate against the current native case contract. This projection
      // is never saved as a new model report; original bytes/hash/plan stay exact.
      let proof;
      try {
        proof = singletonRebind || ordinalRebind
          ?validateOneCase(evidence,plan,current,original.report,{...row,membershipFingerprint:current.canonicalMembership.fingerprint},actualAuthors)
          :validateOneCase(evidence,parent,before,original.report,row,actualAuthors);
      } catch (error) {
        if (!(error instanceof DossierWitnessError) || row.resolvesHolds?.length || ordinalRebind) throw error;
        invalidated.push({ componentId: component.id, caseId: row.caseId, reason: error.message });
        continue;
      }
      if (ordinalRebind && !same(assignment(before), assignment(current))) appliedReplays.add(row.caseId);
      eligible.set(row.caseId, { componentId: component.id, caseId: row.caseId, proof,
        resolvesHolds: row.resolvesHolds ?? [], resolutionPlan: parent.fingerprint,
        sourceReview: { agentId: component.receipt.actualReviewerAgentId, runId: component.receipt.runId,
          reportSha256: component.receipt.reportSha256, sourcePlanFingerprint: parent.fingerprint }, candidateSearchChanged: !same(before,current) });
    }
  }
  // Ordinary approvals cannot clear a hold. Both a current capture and an
  // exact historical replay must explicitly name every applicable original hold.
  for (const [caseId, proof] of eligible) for (const componentId of proof.resolvesHolds) {
    const hold = held.find(row => row.componentId === componentId && row.caseId === caseId);
    need(hold, 'Hold resolution must reference an applicable retained hold for this case');
    const original = componentById.get(componentId);
    need((proof.resolutionPlan === plan.fingerprint || proof.resolutionPlan === original.sourcePlanFingerprint) &&
      proof.sourceReview.agentId === original.receipt.actualReviewerAgentId &&
      proof.sourceReview.runId !== original.receipt.runId,
      'Hold resolution requires a fresh current-plan capture from the original independent reviewer');
  }
  const unresolvedHolds = held.filter(row => !eligible.get(row.caseId)?.resolvesHolds.includes(row.componentId));
  for (const row of unresolvedHolds) eligible.delete(row.caseId);
  need(ordinalReplays.every(row => appliedReplays.has(row.caseId) && eligible.get(row.caseId)?.componentId === row.componentId),
    'An ordinal replay did not certify its selected original review');
  const selections = new Map();
  for (const item of plan.cases) if (eligible.has(item.id)) {
    const row = eligible.get(item.id); if (!selections.has(row.componentId)) selections.set(row.componentId,[]); selections.get(row.componentId).push(item.id);
  }
  return { eligible, selections: [...selections].map(([componentId,caseIds]) => ({ componentId,caseIds })), invalidated, held: unresolvedHolds,
    remainingCaseIds: plan.cases.filter(c => !eligible.has(c.id)).map(c => c.id), evidence };
}

export function validateIdentityProofComposition(view, sourceChapters, scope, bundle, inputs) {
  const keys = ['schemaVersion','kind','scope','plan','sourcePlans','components','selections'];
  if (bundle.ordinalReplays !== undefined) keys.push('ordinalReplays');
  need(only(bundle,keys) && bundle.schemaVersion === 1 &&
    bundle.kind === 'chapter-identity-review-composition' && same(scope,bundle.scope) && same(scope,bundle.plan.scope), 'Malformed identity proof composition');
  need(only(inputs,['source','extraction','editorial','dateAudit']) && Object.values(inputs).every(fingerprint), 'Current composition source fingerprints required');
  const result = reconcileIdentityProofComposition(view,sourceChapters,bundle.plan,bundle.sourcePlans,bundle.components,bundle.ordinalReplays);
  need(same(result.selections,bundle.selections) && !result.remainingCaseIds.length && !result.held.length, 'Incomplete or held current chapter identity composition');
  const actual = [...result.evidence.own.localPeople.keys()].sort(), planned = bundle.plan.cases.flatMap(c => c.localPeople).sort();
  need(same(actual,planned) && new Set(planned).size === planned.length, 'Current chapter person coverage changed');
  const retained = [], ambiguity = [], reviewers = new Map();
  for (const item of bundle.plan.cases) {
    const row = result.eligible.get(item.id), proof = row.proof.retained[0];
    retained.push({ ...proof, sourceReview: row.sourceReview }); reviewers.set(row.sourceReview.agentId,row.sourceReview);
    if (proof.unresolvedIdentity) ambiguity.push({ caseId:item.id,canonicalPersonId:item.canonicalPersonId,candidateDossiers:item.candidateDossiers,retrieval:item.retrieval });
  }
  return { schemaVersion:1,kind:'revalidated-composed-chapter-identity-dossiers',scope,inputs:bundle.plan.inputs,currentInputs:inputs,
    planFingerprint:bundle.plan.fingerprint,originalBundle:peopleDigest(bundle),retained,ambiguity,reviewers:[...reviewers.values()],
    unchangedSourceProofsReused:true,grantsNewMerges:false,grantsNewSeparations:false,chronologyApproval:false,sourceEditorialApproval:false,publicationApproval:false };
}
