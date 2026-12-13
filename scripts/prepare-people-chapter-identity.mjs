#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { inspectLocalDisk } from './check-local-disk.mjs';
import { REPO_ROOT, PEOPLE_DIR, readJson } from './lib/people-content.mjs';
import { editorialDecisionPath } from './lib/people-editorial-decisions.mjs';
import { dateAuditStatus } from './lib/people-date-audit.mjs';
import { loadProperNounMatcher } from './lib/people-candidates.mjs';
import { loadValidatedPeopleChapter } from './lib/people-validated-chapter.mjs';
import { assertChapterGates } from './lib/people-qualified-scope.mjs';
import { localNameKeys } from './lib/people-resolution.mjs';
import { peopleDigest, identityDossierInputs } from './lib/people-identity-seal.mjs';
import { compactChapterIdentityReviewPacket, splitChapterIdentityReviewTransport, identityReviewTransportPolicy, identityReviewTransportMaxBytes } from './lib/people-identity-review-transport.mjs';
import { extractionAuthorAgentIds } from './lib/people-extraction-authorship.mjs';
import { identityArtifactHash } from './lib/people-identity-artifacts.mjs';
import { memberContract, planChapterIdentityReview, IDENTITY_REVIEW_LIMITS } from './lib/people-identity-dossiers.mjs';
import { readIdentityDossierRegistry as readIdentityDossierStore } from './lib/people-identity-dossier-delta.mjs';
import { ChapterIdentityReviewError, chapterIdentityInputs, chapterIdentityReviewPath, validateChapterIdentityBundle } from './lib/people-chapter-identity.mjs';
import { loadCurrentIdentityEvidence } from './lib/people-identity-evidence.mjs';
import { pinnedIdentityChapterContext, provePinnedDossierReuse, assertPinnedIdentityRuntime } from './lib/people-pinned-identity-source.mjs';
import { reconcileIdentityProofComposition, identityCompositionSourcePlans } from './lib/people-identity-proof-composition.mjs';
import { loadPrivateIdentityCandidate, projectPrivateIdentityIndex } from './lib/people-private-identity-inputs.mjs';
import { acceptedIdentityUncertaintyInstruction } from './lib/people-identity-uncertainty.mjs';
import { parallelIdentitySource } from './lib/people-parallel-identity-witness.mjs';
const HOST_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const need = (ok, message) => { if (!ok) throw new Error(message); };
export function collectChapterIdentityPrimaryUnits(own, sources, relevant) {
  const units = new Map(), ownPrefix = `${own.extraction.book}:${own.extraction.chapter}`;
  for (const unit of own.packet.units) units.set(`${ownPrefix}:${unit.id}`, { book: own.extraction.book, chapter: own.extraction.chapter, ...unit });
  for (const person of relevant.values()) {
    const prefix = person.localId.split(':').slice(0, 2).join(':');
    const evidence = new Set([...person.claims.flatMap(c => c.evidence), ...person.mentions.map(m => m.unit.id.includes(':') ? m.unit.id : `${prefix}:${m.unit.id}`)]);
    for (const id of evidence) {
      const [book, chapter, unitId] = id.split(':'), source = sources.get(`${book}:${chapter}`);
      need(source, `Missing primary chapter for ${id}`);
      if (!source.unitMap) source.unitMap = new Map(source.packet.units.map(unit => [unit.id, unit]));
      const unit = source.unitMap.get(unitId); need(unit, `Missing current primary unit ${id}`);
      units.set(id, { book, chapter, ...unit });
    }
  }
  return units;
}

export async function buildChapterIdentityReviewPacket({ book, chapter, registry, sourceRevision, retainedComposition = null, privateCandidate = null, transportMaxBytes }) {
  need(!inspectLocalDisk(HOST_ROOT).errors.length, 'Host resource guard rejected dossier preparation');
  const pinned = sourceRevision ? pinnedIdentityChapterContext(REPO_ROOT, sourceRevision) : null;
  const matcher = loadProperNounMatcher();
  need(!privateCandidate || pinned, 'Private candidate preparation requires an exact accepted source revision');
  const candidate = privateCandidate ? loadPrivateIdentityCandidate({book,chapter,files:privateCandidate,properNounMatcher:matcher}) : null;
  const acceptedLoad = pinned ? pinned.load : loadValidatedPeopleChapter;
  const readInputs = candidate ? () => candidate.assertUnchanged() : pinned ? pinned.inputs : chapterIdentityInputs;
  const loadChapter = candidate ? (b,c,options) => b===book&&c===chapter ? candidate.own : acceptedLoad(b,c,options) : acceptedLoad;
  const inputs = readInputs(book, chapter), scope = { book, chapter };
  const own = loadChapter(book, chapter, { properNounMatcher: matcher });
  const editorialFile = editorialDecisionPath(book, chapter);
  if (!candidate) assertChapterGates(own.extraction, (pinned ? pinned.config : readJson(path.join(PEOPLE_DIR, 'config.json'))).promptVersion,
    pinned ? pinned.dates(book, chapter) : dateAuditStatus(book, chapter), pinned ? pinned.editorial(book, chapter) : fs.existsSync(editorialFile) ? readJson(editorialFile) : null);
  const index = await readIdentityDossierStore(registry, new Map());
  try {
    const projectedSources = new Map([[book+':'+chapter,own]]);
    const privateProjection = candidate ? projectPrivateIdentityIndex(index,own,scope,id=>{
      const[b,c]=id.split(':'),key=b+':'+c;
      if(!projectedSources.has(key))projectedSources.set(key,acceptedLoad(b,c,{properNounMatcher:matcher,strictAliasDispositions:false}));
      return projectedSources.get(key).localPeople.get(id);
    }) : null;
    const registryReuse = pinned && !candidate ? provePinnedDossierReuse(index.provenance, pinned.snapshot) : null;
    const identityInputs = pinned ? null : identityDossierInputs(REPO_ROOT);
    if (!pinned && !candidate) need(index.provenance.identityInputs === identityInputs, 'Registry is not current; build a new immutable generation before preparing fresh work');
    let plan = planChapterIdentityReview(index, scope, inputs, IDENTITY_REVIEW_LIMITS);
    if(candidate){const {fingerprint,...body}=plan;for(const item of body.cases)item.proposal={...item.proposal,unresolvedIdentity:true,reason:'Private source-backed membership is provisional; retain cross-chapter uncertainty until actual accepted membership is verified.'};plan={...body,fingerprint:peopleDigest(body)};}
    if (retainedComposition) need(path.isAbsolute(retainedComposition), 'Absolute retained composition required');
    const previous = retainedComposition ? readJson(retainedComposition) : null;
    const sources = new Map([[book+':'+chapter, own]]), relevant = new Map();
    for (const item of plan.cases) for (const id of [...item.localPeople, item.canonicalMembership.anchorLocalId]) {
      const [sourceBook, sourceChapter] = id.split(':'), key = `${sourceBook}:${sourceChapter}`;
      if (!sources.has(key)) sources.set(key, loadChapter(sourceBook, sourceChapter,
        { properNounMatcher: matcher, strictAliasDispositions: false }));
      const person = sources.get(key).localPeople.get(id);
      need(person && peopleDigest(memberContract(person, localNameKeys(person))) === index.memberVersions.get(id), `Stale dossier member ${id}; update the registry from accepted source deltas`);
      relevant.set(id, person);
    }
    if (pinned) assertPinnedIdentityRuntime(pinned.snapshot);
    need(peopleDigest(readInputs(book, chapter)) === peopleDigest(inputs) && (candidate || pinned || identityDossierInputs(REPO_ROOT) === identityInputs), 'Source or identity inputs changed while preparing identity review');
    const units = collectChapterIdentityPrimaryUnits(own, sources, relevant);
    for (const id of relevant.keys()) {
      const extra = parallelIdentitySource(id);
      if (!extra) continue;
      const {book: b, chapter: c, unitId} = extra, sourceScope = b + ':' + c;
      if (!sources.has(sourceScope)) {
        sources.set(sourceScope, loadChapter(b, c, {properNounMatcher: matcher, strictAliasDispositions: false}));
      }
      const unit = sources.get(sourceScope).packet.units.find(unit => unit.id === unitId);
      need(unit, 'Missing documented parallel identity unit ' + sourceScope + ':' + unitId);
      units.set(sourceScope + ':' + unitId, {book: b, chapter: c, ...unit});
    }
    let retainedIdentityProof = null, remainingCaseIds = null, reusedCases = 0, retainedHolds = [];
    if (retainedComposition) {
      need(path.isAbsolute(retainedComposition), 'Absolute retained composition required');
      const sourcePlans = identityCompositionSourcePlans(previous,plan);
      for (const component of previous.components) for (const dependency of component.receipt.sourcePeople) {
        const [b,c] = dependency.localId.split(':'), key = `${b}:${c}`;
        if (!sources.has(key)) sources.set(key,loadChapter(b,c,{properNounMatcher:matcher,strictAliasDispositions:false}));
      }
      const result = reconcileIdentityProofComposition({localPersonMap:index.localPersonMap,canonicalByKnownId:index.canonicalByKnownId},sources,plan,sourcePlans,previous.components);
      retainedHolds = result.held.map(hold => ({...hold, reviewerAgentId: previous.components.find(component => component.id === hold.componentId).receipt.actualReviewerAgentId}));
      retainedIdentityProof = {schemaVersion:1,kind:'chapter-identity-review-composition',scope,plan,sourcePlans,components:previous.components,selections:result.selections};
      remainingCaseIds = result.remainingCaseIds; reusedCases = result.eligible.size;
      if (!remainingCaseIds.length) {
        if(candidate)return{composition:retainedIdentityProof,receipt:{status:'private-evidence-current',scope,inputs,planFingerprint:plan.fingerprint,newReviewCases:0,
          privateEvidenceReviewedCases:result.eligible.size,generatedPairs:0,acceptedMembershipStillRequired:true,independentReviewCompleted:false,dataQualified:false,published:false}};
        const certificate = validateChapterIdentityBundle({localPersonMap:index.localPersonMap,canonicalByKnownId:index.canonicalByKnownId},sources,scope,retainedIdentityProof,inputs);
        return {composition:retainedIdentityProof,receipt:{status:'identity-review-current',scope,inputs,planFingerprint:plan.fingerprint,newReviewCases:0,
          reviewedCases:certificate.retained.length,reviewedAmbiguousCases:certificate.ambiguity.length,generatedPairs:0,independentReviewCompleted:true,dataQualified:false,published:false}};
      }
    }
    const candidateIds = [...new Set(plan.cases.flatMap(item => item.candidateDossiers.map(row => row.id)))];
    const packet = { schemaVersion: 1, kind: 'source-chapter-dossier-review-packet', scope, plan,
      ...(retainedIdentityProof ? {retainedIdentityProof,retainedHolds,reviewCaseIds:remainingCaseIds,transportPolicy:identityReviewTransportPolicy()} : {}),
      authorAgentIds: extractionAuthorAgentIds(own.extraction), registryProvenance: index.provenance,
      ...(candidate ? {privateCandidate:candidate.metadata,privateProjection} : {}),
      ...(registryReuse ? { registryReuse } : {}),
      acceptedMembershipAuthority: candidate ? 'PRIVATE preview only: projected membership is not yet an accepted canonical record. Review exact source people and proposed anchors conservatively. Publication requires normal source/date/editorial approval and actual installed membership; native proof composition must prove every unchanged case against that accepted view. Preserve unresolvedIdentity:true; never infer merges or separations from missing candidates.' : 'Existing native validated and source-reviewed canonical membership is the baseline. Review this chapter and current anchor; hold concrete contradictions. This report cannot merge, split or separate records.',
      people: [...relevant.values()], units: [...units.values()],
      candidateDossiers: candidateIds.map(id => { const dossier = index.dossiers.get(id); return { id, version: dossier.version, names: dossier.names, matching: dossier.matching, localPeople: dossier.localPeople }; }),
      requiredReport: { schemaVersion: 1, planFingerprint: plan.fingerprint, reviewer: { agentId: 'ACTUAL_REVIEWER_AGENT_ID', name: 'REVIEWER_NAME' },
        reviews: [{ caseId: 'EXACT_CASE_ID', verdict: 'approve OR hold', canonicalPersonId: 'EXACT_RETAINED_ID', membershipReviewed: true,
          membershipFingerprint: 'EXACT_CASE_MEMBERSHIP_FINGERPRINT', ambiguityReviewed: true, unresolvedIdentity: true,
          reason: 'Specific source-based reason. Hold a concrete wrong actor or false existing merge. Preserve uncertainty about cross-chapter equivalence.',
          sourceWitnesses: [{ localId: 'TARGET_OR_ANCHOR_ID', book: 'BOOK', chapter: 'NNN', unitId: 'UNIT_ID', quote: 'EXACT_CHINESE_NAME_IN_CURRENT_SOURCE' }] }] },
      instructions: 'Review every case and every target local person. Quote the primary Chinese for each target and the retained canonical anchor. Confirm actual individual, supported chapter attribution, and accepted membership; hold contradictions. Keep unresolvedIdentity true when proposed, including small candidate buckets and overflow. Omitted names are unreviewed uncertainty, never separation evidence. No positive merges, no all-pairs comparisons, no recursive external chapter completion. Return the closed required report only. Supply definite English repairs separately with complete exact before/after, source reason, both fields and repetitions; do not silently ignore them.' };
    if (previous) packet.instructions += acceptedIdentityUncertaintyInstruction(plan, previous);
    if (retainedHolds.length) packet.instructions += ' Current retained concrete holds remain unapproved. Only their original independent reviewer may explicitly resolve them after source/membership reconciliation. For an approved held case, add resolvesHolds: [EXACT_RETAINED_COMPONENT_ID] to the current case row and explain the source-based resolution in reason. A new actual captured run, full current native witnesses and unchanged publication gates are required. Preserve unresolved holds and original reports.';
    const bytes = Buffer.from(JSON.stringify(packet, null, 2) + '\n');
    const receipt = { scope, inputs, planFingerprint: plan.fingerprint, packetFingerprint: peopleDigest(packet), packetBytes: bytes.length,
      transportPolicy: identityReviewTransportPolicy(transportMaxBytes),
      metrics: plan.metrics, evidenceChapters: sources.size, primaryUnits: units.size, sourcePeople: relevant.size,
      generatedPairs: 0, independentReviewCompleted: false, dataQualified: false, published: false,
      ...(candidate ? {privateCandidate:candidate.metadata,privateProjection,acceptedMembershipStillRequired:true} : {}),
      ...(retainedIdentityProof ? {reusedCases,newReviewCases:remainingCaseIds.length,retainedHoldCases:retainedHolds.length,retainedCompositionFingerprint:peopleDigest(retainedIdentityProof)} : {}),
      ...(registryReuse ? { sourceRevision, registryReuse } : {}) };
    need(!inspectLocalDisk(HOST_ROOT).errors.length, 'Host guard failed after dossier preparation; preserve artifacts, dispatch no new work');
    const transport = compactChapterIdentityReviewPacket(packet);
    const transportBytes = Buffer.from(JSON.stringify(transport) + '\n');
    const maxBytes = identityReviewTransportMaxBytes(receipt.transportPolicy);
    const reviewParts = transportBytes.length > maxBytes ? splitChapterIdentityReviewTransport(transport, maxBytes) : [];
    if (reviewParts.length) receipt.reviewParts = reviewParts.map((part, index) => { const bytes = Buffer.from(JSON.stringify(part) + '\n'); return { file: `transport-part-${String(index + 1).padStart(3, '0')}.json`, bytes: bytes.length, sha256: identityArtifactHash(bytes), caseIds: part.reviewCases.map(c => c.caseId) }; });
    receipt.sourcePacketSha256 = identityArtifactHash(bytes); receipt.transportSha256 = identityArtifactHash(transportBytes); receipt.transportBytes = transportBytes.length;
    return { plan, packet, transport, receipt, reviewParts };
  } finally { index.close(); }
}

// Write the exact byte encodings sealed by preparation. The source packet is
// readable JSON; the model transport is compact JSON and its bound/hash apply to
// that actual file, not to an encoding that was never written.
export function validatePreparedIdentityReviewArtifacts({ packet, transport, receipt, reviewParts = [] }) {
  const maxBytes = identityReviewTransportMaxBytes(receipt.transportPolicy);
  const sourceBytes = Buffer.from(JSON.stringify(packet, null, 2) + '\n');
  const transportBytes = Buffer.from(JSON.stringify(transport) + '\n');
  need(sourceBytes.length === receipt.packetBytes && identityArtifactHash(sourceBytes) === receipt.sourcePacketSha256,
    'Sealed source packet bytes do not match preparation receipt');
  need(transportBytes.length === receipt.transportBytes && identityArtifactHash(transportBytes) === receipt.transportSha256,
    'Sealed transport bytes do not match preparation receipt');
  need(transportBytes.length <= maxBytes || reviewParts.length > 0, 'Source-complete review transport exceeds the inspected bound');
  if (reviewParts.length) {
    const expected = splitChapterIdentityReviewTransport(transport, maxBytes);
    need(peopleDigest(expected) === peopleDigest(reviewParts) && receipt.reviewParts?.length === reviewParts.length, 'Review partition evidence differs from the sealed source transport');
    for (const [i, part] of reviewParts.entries()) { const bytes = Buffer.from(JSON.stringify(part) + '\n'), sealed = receipt.reviewParts[i]; need(sealed.file === `transport-part-${String(i + 1).padStart(3, '0')}.json` && sealed.bytes === bytes.length && sealed.sha256 === identityArtifactHash(bytes) && peopleDigest(sealed.caseIds) === peopleDigest(part.reviewCases.map(c => c.caseId)), 'Review part bytes differ from preparation receipt'); }
  }
  return { sourceBytes, transportBytes };
}

export function writePreparedIdentityReviewArtifacts(out, prepared) {
  const { plan, receipt, reviewParts = [] } = prepared;
  const { sourceBytes, transportBytes } = validatePreparedIdentityReviewArtifacts(prepared);
  fs.mkdirSync(out, { recursive: false });
  for (const [file, bytes] of [
    ['plan.json', Buffer.from(JSON.stringify(plan, null, 2) + '\n')],
    ['source-review-packet.json', sourceBytes], ['transport-packet.json', transportBytes],
    ['preparation-receipt.json', Buffer.from(JSON.stringify(receipt, null, 2) + '\n')],
  ]) fs.writeFileSync(path.join(out, file), bytes, { flag: 'wx' });
  for (const [i, part] of reviewParts.entries()) fs.writeFileSync(path.join(out, receipt.reviewParts[i].file), JSON.stringify(part) + '\n', { flag: 'wx' });
}

export async function prepareChapterIdentityReview({ out, ...options }) {
  const { book, chapter, registry } = options, savedPath = chapterIdentityReviewPath(book, chapter);
  if (options.sourceRevision && !options.retainedComposition) {
    const source = pinnedIdentityChapterContext(REPO_ROOT, options.sourceRevision);
    need(!source.snapshot.files.has(`data/people/identity-reviews/${book}/${chapter}.json`) && !fs.existsSync(savedPath), 'Retained identity proof exists; reconcile it before preparing new pinned work');
  }
  if (fs.existsSync(savedPath) && !options.retainedComposition) {
    need(!inspectLocalDisk(HOST_ROOT).errors.length, 'Host resource guard rejected proof revalidation');
    const savedBytes = fs.readFileSync(savedPath), saved = JSON.parse(savedBytes), inputs = chapterIdentityInputs(book, chapter);
    const matcher = loadProperNounMatcher(), own = loadValidatedPeopleChapter(book, chapter, { properNounMatcher: matcher });
    const editorial = editorialDecisionPath(book, chapter);
    assertChapterGates(own.extraction, readJson(path.join(PEOPLE_DIR, 'config.json')).promptVersion,
      dateAuditStatus(book, chapter), fs.existsSync(editorial) ? readJson(editorial) : null);
    const index = await readIdentityDossierStore(registry, new Map());
    try {
      const identityInputs = identityDossierInputs(REPO_ROOT);
      need(index.provenance.identityInputs === identityInputs, 'Registry is not current; update it before revalidating a saved proof');
      const sources = loadCurrentIdentityEvidence(saved, own, matcher);
      let certificate;
      try {
        certificate = validateChapterIdentityBundle({ localPersonMap: index.localPersonMap, canonicalByKnownId: index.canonicalByKnownId }, sources, { book, chapter }, saved, inputs);
      } catch (error) {
        // A failed saved proof is a visible hold. Never silently commission a
        // replacement conversation or repeat an unchanged historical hold.
        if (!(error instanceof ChapterIdentityReviewError)) throw error;
        throw new Error(`Saved identity proof requires reconciliation: ${error.message}`, { cause: error });
      }
      need(identityDossierInputs(REPO_ROOT) === identityInputs && peopleDigest(chapterIdentityInputs(book, chapter)) === peopleDigest(inputs) &&
        identityArtifactHash(fs.readFileSync(savedPath)) === identityArtifactHash(savedBytes), 'Saved proof or current source changed during revalidation');
      const receipt = { status: 'identity-review-current', scope: { book, chapter }, inputs,
        savedProof: savedPath, savedProofSha256: identityArtifactHash(savedBytes), newReviewCases: 0,
        reviewedCases: certificate.retained.length, reviewedAmbiguousCases: certificate.ambiguity.length,
        generatedPairs: 0, independentReviewCompleted: true, dataQualified: false, published: false };
      fs.mkdirSync(out, { recursive: false });
      fs.writeFileSync(path.join(out, 'preparation-receipt.json'), JSON.stringify(receipt, null, 2) + '\n', { flag: 'wx' });
      need(!inspectLocalDisk(HOST_ROOT).errors.length, 'Host guard failed after proof reuse; dispatch no new work');
      return receipt;
    } finally { index.close(); }
  }
  const prepared = await buildChapterIdentityReviewPacket(options);
  const { receipt } = prepared;
  if (prepared.composition) {
    fs.mkdirSync(out,{recursive:false});
    fs.writeFileSync(path.join(out,'composition.json'),JSON.stringify(prepared.composition,null,2)+'\n',{flag:'wx'});
    fs.writeFileSync(path.join(out,'preparation-receipt.json'),JSON.stringify(receipt,null,2)+'\n',{flag:'wx'});
    need(!inspectLocalDisk(HOST_ROOT).errors.length,'Host guard failed after composition reuse');
    return receipt;
  }
  writePreparedIdentityReviewArtifacts(out, prepared);
  return receipt;
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2), options = {};
  for (let i = 0; i < args.length; i += 2) {
    const key = args[i].slice(2); need(['book', 'chapter', 'registry', 'out', 'source-revision','retained-composition'].includes(key) && args[i].startsWith('--') && args[i+1], 'Usage: --book BOOK --chapter NNN --registry IMMUTABLE_DIRECTORY --out NEW_ARTIFACT_DIRECTORY [--source-revision FULL_GIT_SHA] [--retained-composition FILE]');
    const option = key === 'source-revision' ? 'sourceRevision' : key === 'retained-composition' ? 'retainedComposition' : key;
    need(!Object.hasOwn(options, option), `Duplicate option ${key}`); options[option] = args[i+1];
  }
  for (const key of ['registry', 'out']) { need(options[key] && path.isAbsolute(options[key]), `Absolute --${key} required`); }
  console.log(JSON.stringify(await prepareChapterIdentityReview(options), null, 2));
}
