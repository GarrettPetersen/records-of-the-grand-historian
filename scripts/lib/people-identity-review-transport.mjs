import { identityArtifactHash } from './people-identity-artifacts.mjs';
import { peopleDigest } from './people-identity-seal.mjs';
// Preparation pins its chosen bound; recording must reproduce that exact layout.
export const MAX_IDENTITY_REVIEW_TRANSPORT_BYTES = 768 * 1024;
export const DEFAULT_IDENTITY_REVIEW_PART_BYTES = 256 * 1024;

export function identityReviewTransportPolicy(maxBytes = DEFAULT_IDENTITY_REVIEW_PART_BYTES) {
  const policy = { schemaVersion: 1, maxBytes };
  identityReviewTransportMaxBytes(policy);
  return policy;
}

export function identityReviewTransportMaxBytes(policy) {
  if (!policy || Object.keys(policy).sort().join(',') !== 'maxBytes,schemaVersion' || policy.schemaVersion !== 1 ||
      !Number.isSafeInteger(policy.maxBytes) || policy.maxBytes < 1024 || policy.maxBytes > MAX_IDENTITY_REVIEW_TRANSPORT_BYTES) {
    throw new Error('Explicit sealed identity transport policy required; reconcile retained preparation before dispatch or recording');
  }
  return policy.maxBytes;
}

const unitCollections = new Map([
  ['paragraph-sentence', 'sentences'],
  ['table-header-cell', 'sentences'],
  ['table-body-cell', 'cells'],
]);

export function compactChapterIdentityReviewPacket(packet) {
  if (!Array.isArray(packet.units) || !packet.units.length) throw new Error('Native primary source units are required');
  for (const unit of packet.units) {
    if (!unit || typeof unit.id !== 'string') throw new Error('Native primary source unit ID is required');
    if (!unitCollections.has(unit.kind) || unit.collection !== unitCollections.get(unit.kind) ||
        !Number.isSafeInteger(unit.blockIndex) || unit.blockIndex < 0 ||
        !Number.isSafeInteger(unit.itemIndex) || unit.itemIndex < 0) {
      throw new Error(`Missing or invalid native primary source location: ${unit.book}/${unit.chapter}/${unit.id}`);
    }
  }
  return replaySealedChapterIdentityReviewTransport(packet);
}

// Reproduce existing sealed bytes during recovery. Native reconciliation still
// compares each proof's source fingerprints against the current chapter.
export function replaySealedChapterIdentityReviewTransport(p) {
  let cases = p.plan.cases;
  if (p.reviewCaseIds !== undefined) {
    const known = new Set(cases.map(c => c.id));
    if (!Array.isArray(p.reviewCaseIds) || !p.reviewCaseIds.length || new Set(p.reviewCaseIds).size !== p.reviewCaseIds.length ||
      p.reviewCaseIds.some(id => !known.has(id))) throw new Error('Explicit remaining identity cases must be a unique nonempty plan subset');
    const selected = new Set(p.reviewCaseIds); cases = cases.filter(c => selected.has(c.id));
  }
  const sourcePacketSha256 = identityArtifactHash(Buffer.from(JSON.stringify(p, null, 2) + '\n'));
const compact={schemaVersion:1,kind:'bounded-dossier-source-review-transport',sourcePacketSha256:sourcePacketSha256,scope:p.scope,
 planFingerprint:p.plan.fingerprint,authorAgentIds:p.authorAgentIds,registryProvenance:p.registryProvenance,acceptedMembershipAuthority:p.acceptedMembershipAuthority,
 reviewCases:cases.map(c=>({caseId:c.id,canonicalPersonId:c.canonicalPersonId,localPeople:c.localPeople,canonicalMembership:c.canonicalMembership,
  candidateDossiers:c.candidateDossiers.map(d=>d.id),retrieval:{overflow:c.retrieval.overflow,missingBlockingName:c.retrieval.missingBlockingName,
  omittedKeys:c.retrieval.queries.filter(q=>q.omitted).map(q=>({key:q.key,totalDossiers:q.totalDossiers,visited:q.postingIdsVisited}))},proposal:c.proposal})),
 fieldLegends:{claims:['id','predicate','value','certainty','evidence'],mentions:['id','unitId','kind','spans','notes'],candidateNames:['key','forms','kinds']},
 people:p.people.map(person=>({localId:person.localId,preferredNameSuggestion:person.preferredNameSuggestion,historicity:person.historicity,descriptorSuggestion:person.descriptorSuggestion,
 identityHints:person.identityHints,claims:person.claims.map(c=>[c.id,c.predicate,c.value,c.certainty,c.evidence]),
 mentions:person.mentions.map(m=>[m.id,m.unit.id,m.kind,m.spans,m.notes??null])})),
 units:p.units.map(u=>({book:u.book,chapter:u.chapter,id:u.id,zh:u.zh,en:u.en,literal:u.literal})),
 candidateDossiers:p.candidateDossiers.map(d=>({id:d.id,version:d.version,acceptedSourceMembers:d.localPeople.length,names:d.names.filter(n=>n.blocking).map(n=>[n.key,n.forms,n.kinds])})),
 candidateDisclosure:'These are bounded name-index headers, not primary-evidence proofs of equivalence or difference. Full immutable registry and posting counts/fingerprints remain sealed on host. No candidate may be merged or separated by this report. Uninspected aliases or overflow remain uncertain.',
 ...(p.retainedHolds?.length ? {retainedHolds:p.retainedHolds.filter(hold=>cases.some(item=>item.id===hold.caseId))} : {}),
 requiredReport:p.requiredReport,instructions:p.instructions};
  if (compact.people.reduce((sum, person) => sum + person.claims.length, 0) !== p.people.reduce((sum, person) => sum + person.claims.length, 0) || compact.people.reduce((sum, person) => sum + person.mentions.length, 0) !== p.people.reduce((sum, person) => sum + person.mentions.length, 0)) throw new Error('Source claims or mentions were lost during transport compaction');
  return compact;
}

// Split case ownership only. Each part retains the complete target chapter and
// every claim/mention source unit of its people and canonical anchors. The full
// immutable source packet remains the common authority; no part can certify it.
export function splitChapterIdentityReviewTransport(transport, maxBytes) {
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 1024 || !transport.reviewCases?.length) throw new Error('Invalid bounded identity review partition request');
  const byPerson = new Map(transport.people.map(p => [p.localId, p])), byUnit = new Map(transport.units.map(u => [`${u.book}:${u.chapter}:${u.id}`, u])), byDossier = new Map(transport.candidateDossiers.map(d => [d.id, d]));
  const targetUnits = transport.units.filter(u => u.book === transport.scope.book && u.chapter === transport.scope.chapter);
  const project = cases => {
    const ids = new Set(cases.flatMap(c => [...c.localPeople, c.canonicalMembership.anchorLocalId]));
    const people = [...ids].map(id => byPerson.get(id));
    if (people.some(p => !p)) throw new Error('Missing review part person or anchor');
    const evidence = new Set();
    for (const p of people) {
      const prefix = p.localId.split(':').slice(0, 2).join(':');
      for (const claim of p.claims) for (const id of claim[4]) evidence.add(id.includes(':') ? id : `${prefix}:${id}`);
      for (const mention of p.mentions) evidence.add(mention[1].includes(':') ? mention[1] : `${prefix}:${mention[1]}`);
    }
    const candidateIds = new Set(cases.flatMap(c => c.candidateDossiers));
    const unitIds = new Set(targetUnits.map(u => `${u.book}:${u.chapter}:${u.id}`));
    for (const id of evidence) unitIds.add(id);
    const units = [...unitIds].map(id => byUnit.get(id)).filter(Boolean);
    const available = new Set(units.map(u => `${u.book}:${u.chapter}:${u.id}`));
    const missing = [...evidence].filter(id => !available.has(id));
    if (missing.length) throw new Error('Missing primary evidence in review part: ' + missing.slice(0, 8).join(', '));
    const candidateDossiers = [...candidateIds].map(id => byDossier.get(id));
    if (candidateDossiers.some(d => !d)) throw new Error('Missing bounded candidate dossier');
    return { ...transport, kind: 'bounded-dossier-source-review-part', reviewCases: cases, people, units, candidateDossiers,
      partitionAuthority: 'This part owns only its listed cases. All parts must pass exact coverage and independent source validation against the common full plan before any chapter certificate.' };
  };
  const size = p => Buffer.byteLength(JSON.stringify(p) + '\n');
  const parts = [];
  const split = cases => { const part = project(cases); if (size(part) <= maxBytes) { parts.push(part); return; } if (cases.length === 1) throw new Error(`Identity case ${cases[0].caseId} exceeds the inspected transport bound; preserve its complete evidence`); const middle = Math.floor(cases.length / 2); split(cases.slice(0, middle)); split(cases.slice(middle)); };
  split(transport.reviewCases);
  const expected = transport.reviewCases.map(c => c.caseId), actual = parts.flatMap(p => p.reviewCases.map(c => c.caseId));
  if (expected.length !== new Set(expected).size || JSON.stringify(actual) !== JSON.stringify(expected)) throw new Error('Review partition lost or duplicated case ownership');
  return parts;
}

export function assembleChapterIdentityReviewParts(plan, transports, reports, actualReviewerAgentIds, authorAgentIds, reviewCaseIds = plan.cases.map(c => c.id)) {
  if (!transports.length || transports.length !== reports.length || reports.length !== actualReviewerAgentIds.length) throw new Error('Missing independent identity review parts');
  const known = new Set(plan.cases.map(c => c.id));
  if (!Array.isArray(reviewCaseIds) || !reviewCaseIds.length || new Set(reviewCaseIds).size !== reviewCaseIds.length ||
    reviewCaseIds.some(id => !known.has(id))) throw new Error('Invalid explicit identity assembly coverage');
  const selected = new Set(reviewCaseIds), ownedCases = plan.cases.filter(c => selected.has(c.id));
  const reviews = new Map(), seen = new Set();
  // A combined report names a real reviewer who independently contributed. Every
  // other actual producer remains in the immutable part receipts, validated here.
  for (let i = 0; i < reports.length; i++) {
    const t = transports[i], r = reports[i], agent = actualReviewerAgentIds[i];
    if (t.kind !== 'bounded-dossier-source-review-part' || t.sourcePacketSha256 !== transports[0].sourcePacketSha256 || Object.keys(r).sort().join(',') !== 'planFingerprint,reviewer,reviews,schemaVersion' || Object.keys(r.reviewer ?? {}).sort().join(',') !== 'agentId,name' || !agent || authorAgentIds.includes(agent) || r.schemaVersion !== 1 || r.reviewer?.agentId !== agent || !r.reviewer.name?.trim() || r.planFingerprint !== plan.fingerprint || t.planFingerprint !== plan.fingerprint) throw new Error('Stale or nonindependent identity review part');
    const expected = t.reviewCases.map(c => c.caseId), actual = r.reviews?.map(c => c.caseId);
    if (!actual || new Set(actual).size !== actual.length || JSON.stringify([...actual].sort()) !== JSON.stringify([...expected].sort())) throw new Error('Identity review part does not cover its exact owned cases');
    for (const row of r.reviews) { if (seen.has(row.caseId)) throw new Error('Duplicate identity review case'); seen.add(row.caseId); reviews.set(row.caseId, row); }
  }
  if (seen.size !== ownedCases.length || ownedCases.some(c => !seen.has(c.id))) throw new Error('Incomplete full chapter identity coverage');
  // Parts can use independent conversations without accumulating earlier parts in
  // one context. Each real producer remains bound to its exact owned case rows.
  return { schemaVersion: 1, planFingerprint: plan.fingerprint, reviewer: reports[0].reviewer, reviews: ownedCases.map(c => reviews.get(c.id)) };
}

// Publication retains the real per-part producer/run and exact reviewed rows.
// This is additional provenance; the full-plan identity validator still decides
// whether the chapter evidence and every retained assignment can be certified.
export function assertCapturedIdentityReviewParts(report, receipt) {
  if (receipt.reviewParts === undefined) return;
  if (!Array.isArray(receipt.reviewParts) || !receipt.reviewParts.length) throw new Error('Captured identity review parts are missing');
  if (report.reviewer?.agentId !== receipt.actualReviewerAgentId || !Array.isArray(receipt.authorAgentIds)) throw new Error('Invalid aggregate identity reviewer provenance');
  const rows = new Map(report.reviews.map(row => [row.caseId, row])), seen = new Set(), producers = new Set();
  const expectedKeys = ['agentId','runId','packetSha256','transportSha256','reportSha256','caseIds','reviewsFingerprint'].sort().join(',');
  let packet;
  for (const part of receipt.reviewParts) {
    if (Object.keys(part).sort().join(',') !== expectedKeys || typeof part.agentId !== 'string' || !part.agentId.trim() || receipt.authorAgentIds.includes(part.agentId) || typeof part.runId !== 'string' || !part.runId.trim() ||
        ![part.packetSha256,part.transportSha256,part.reportSha256].every(v => /^[a-f0-9]{64}$/u.test(v)) || !Array.isArray(part.caseIds) || !part.caseIds.length || new Set(part.caseIds).size !== part.caseIds.length) throw new Error('Invalid actual identity part provenance');
    if (packet && packet !== part.packetSha256) throw new Error('Identity parts do not share their full source packet'); packet = part.packetSha256;
    producers.add(part.agentId);
    const reviewed = part.caseIds.map(id => { if (!rows.has(id) || seen.has(id)) throw new Error('Captured identity parts lost or duplicated case coverage'); seen.add(id); return rows.get(id); });
    if (peopleDigest(reviewed) !== part.reviewsFingerprint) throw new Error('Captured identity part reviews changed');
  }
  if (!producers.has(receipt.actualReviewerAgentId)) throw new Error('Aggregate reviewer did not contribute an actual identity part');
  if (seen.size !== report.reviews.length) throw new Error('Captured identity parts do not cover the complete report');
}
