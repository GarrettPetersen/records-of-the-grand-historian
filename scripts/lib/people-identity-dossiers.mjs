import { reviewedParallelIdentityWitnesses } from './people-parallel-identity-witness.mjs';
import { inferredKinshipWitness } from './people-inferred-relative-witness.mjs';
import {maternalEdictWitness} from './people-maternal-edict-witness.mjs';
import {collectiveEmpressWitness, inferredSpouseWitness} from './people-inferred-spouse-witness.mjs';
import {bereavedParentsWitness, inferredIntermediaryWitness} from './people-inferred-intermediary-witness.mjs';
import {collectiveNamedSonsFatherWitness, inferredFatherFromGrandfatherWitness, inferredPaternalWitness} from './people-inferred-paternal-witness.mjs';
import { peopleDigest } from './people-identity-seal.mjs';
import { chineseVariantComparisonKey } from './people-chinese-variants.mjs';
import { identityNameKeyState } from './people-resolution.mjs';

export const IDENTITY_REVIEW_LIMITS = Object.freeze({ maxDossiersPerCase: 8, maxKeysPerCase: 16, maxPostingReadsPerKey: 8 });

const digestPattern = /^sha256:[a-f0-9]{64}$/u;
const requireValue = (condition, message) => { if (!condition) throw new Error(message); };
export class DossierWitnessError extends Error {}
const requireWitness = (condition, message) => { if (!condition) throw new DossierWitnessError(message); };
const compare = (a, b) => a.localeCompare(b, 'en');
const hasOnlyKeys = (object, keys) => object && Object.keys(object).sort().join('\0') === [...keys].sort().join('\0');
const normalizeKey = key => key.startsWith('zh:') ? chineseVariantComparisonKey(key) : key;
const identityPredicates = new Set(['name', 'birth', 'death', 'sex', 'role', 'office',
  'native-place', 'family-relationship', 'relationship', 'kinship', 'lineage']);

export function memberContract(person, keys) {
  return { localId: person.localId, promptVersion: person.promptVersion, names: keys,
    claims: person.claims.filter(claim => identityPredicates.has(claim.predicate)) };
}

// Matching indexes accepted canonical people. Local records remain provenance,
// never vertices of a new complete comparison graph.
export function buildIdentityDossierIndex(localPeople, clusters, nameKeysForPerson) {
  requireValue(localPeople instanceof Map && Array.isArray(clusters) && typeof nameKeysForPerson === 'function',
    'Validated people, accepted clusters and the normal name-key reader are required');
  const index = streamIdentityDossierIndex(localPeople, clusters, nameKeysForPerson);
  index.dossiers = new Map(index.dossiers);
  return index;
}

// The persistent writer consumes this once. Dossier evidence exists only for the
// current canonical person; compact posting/membership metadata accumulates for
// the final index. Both in-memory and persisted indexes use this same algorithm.
export function streamIdentityDossierIndex(localPeople, clusters, nameKeysForPerson) {
  requireValue(Number.isSafeInteger(localPeople?.size) && typeof localPeople.get === 'function' &&
    Array.isArray(clusters) && typeof nameKeysForPerson === 'function', 'Validated source lookup and accepted clusters required');
  const index = { schemaVersion: 1, localPeople, dossiers: null, dossierVersions: new Map(),
    localPersonMap: new Map(), postings: new Map(), englishUnknownPostings: new Map(),
    chapters: new Map(), memberVersions: new Map(), canonicalByKnownId: new Map() };
  index.dossiers = iterateIdentityDossiers(index, clusters, nameKeysForPerson);
  return index;
}

function* iterateIdentityDossiers(index, clusters, nameKeysForPerson) {
  const { localPeople, dossierVersions, localPersonMap, postings, englishUnknownPostings,
    chapters, memberVersions, canonicalByKnownId } = index;
  for (const cluster of clusters) {
    requireValue(typeof cluster.canonicalPersonId === 'string' && !dossierVersions.has(cluster.canonicalPersonId), 'Duplicate/invalid canonical dossier');
    const members = [...cluster.localPeople].sort(compare), names = new Map(), contracts = [], anchors = [];
    for (const knownId of [cluster.canonicalPersonId, ...(cluster.retiredIds ?? [])]) {
      requireValue(!canonicalByKnownId.has(knownId), 'Conflicting accepted canonical lineage');
      canonicalByKnownId.set(knownId, cluster.canonicalPersonId);
    }
    requireValue(members.length > 0 && new Set(members).size === members.length, 'Empty/duplicate canonical membership');
    for (const localId of members) {
      const person = localPeople.get(localId);
      requireValue(person && person.localId === localId && !localPersonMap.has(localId) && Array.isArray(person.claims),
        `Invalid, missing or multiply assigned source member ${localId}`);
      localPersonMap.set(localId, cluster.canonicalPersonId);
      const chapterKey = localId.split(':').slice(0, 2).join(':');
      if (!chapters.has(chapterKey)) chapters.set(chapterKey, new Map());
      const subjects = chapters.get(chapterKey);
      if (!subjects.has(cluster.canonicalPersonId)) subjects.set(cluster.canonicalPersonId, []);
      subjects.get(cluster.canonicalPersonId).push(localId);
      const keys = nameKeysForPerson(person);
      requireValue(Array.isArray(keys), 'Name-key reader did not return an array');
      const contract = memberContract(person, keys);
      contracts.push(contract); memberVersions.set(localId, peopleDigest(contract));
      const state = identityNameKeyState(keys);
      anchors.push({ localId, rank: state.chinese.size ? 2 : keys.some(key => key.language === 'zh' && key.sources.some(source => source !== 'preferred')) ? 1 : 0 });
      for (const name of keys) {
        requireValue(typeof name.key === 'string' && Array.isArray(name.kinds) && typeof name.blocking === 'boolean', 'Invalid source name key');
        const key = normalizeKey(name.key);
        if (!names.has(key)) names.set(key, { key, language: name.language, forms: new Set(), kinds: new Set(), blocking: false, claimRefs: new Set() });
        const entry = names.get(key);
        entry.forms.add(name.value);
        for (const kind of name.kinds) entry.kinds.add(kind);
        for (const source of name.sources ?? []) if (source !== 'preferred') entry.claimRefs.add(source);
        entry.blocking ||= name.blocking;
      }
    }
    const identityNames = [...names.values()].map(name => ({ ...name,
      forms: [...name.forms].sort(compare), kinds: [...name.kinds].sort(compare), claimRefs: [...name.claimRefs].sort(compare),
    })).sort((a, b) => keyPriority(a) - keyPriority(b) || compare(a.key, b.key));
    const keyState = identityNameKeyState(identityNames);
    const dossier = { id: cluster.canonicalPersonId, localPeople: members, names: identityNames,
      identityEvidence: contracts.map(({ localId, claims }) => ({ localId, claims })),
      anchorCandidates: anchors.sort((a, b) => b.rank - a.rank || compare(a.localId, b.localId)).map(anchor => anchor.localId),
      matching: { chineseIdentityKeys: [...keyState.chinese].sort(compare), englishIdentityKeys: [...keyState.english].sort(compare) },
      version: peopleDigest({ canonicalPersonId: cluster.canonicalPersonId, contracts }),
      evidenceContract: 'Version covers normalized source-backed identity claims and names; review certificates separately pin current chapter bytes and exact primary witnesses.' };
    dossierVersions.set(dossier.id, dossier.version);
    for (const name of identityNames) if (name.blocking) {
      if (!postings.has(name.key)) postings.set(name.key, []);
      postings.get(name.key).push(dossier.id);
      if (name.language === 'en') {
        if (!englishUnknownPostings.has(name.key)) englishUnknownPostings.set(name.key, []);
        if (!keyState.english.has(name.key) || keyState.chinese.size === 0) englishUnknownPostings.get(name.key).push(dossier.id);
      }
    }
    yield [dossier.id, dossier];
  }
  requireValue(localPersonMap.size === localPeople.size, 'Canonical dossiers do not cover every validated local person');
  for (const map of [postings, englishUnknownPostings]) for (const [key, ids] of map) {
    ids.sort(compare);
    map.set(key, { ids, total: ids.length, fingerprint: peopleDigest({ key, ids }) });
  }
}

const keyPriority = name => name.key.startsWith('zh:') ? 0 : name.key.includes(' ') ? 1 : 2;

export function planChapterIdentityReview(index, scope, inputs, limits) {
  requireValue(/^[a-z0-9_-]+$/u.test(scope?.book ?? '') && /^\d{3}$/u.test(scope?.chapter ?? ''), 'One explicit chapter is required');
  for (const key of ['source', 'extraction', 'editorial', 'dateAudit']) requireValue(digestPattern.test(inputs?.[key] ?? ''), `Missing current ${key} byte fingerprint`);
  for (const key of ['maxDossiersPerCase', 'maxKeysPerCase', 'maxPostingReadsPerKey']) {
    requireValue(Number.isSafeInteger(limits?.[key]) && limits[key] >= 1 && limits[key] <= IDENTITY_REVIEW_LIMITS[key], `Invalid hard retrieval limit ${key}`);
  }
  const subjects = index.chapters.get(`${scope.book}:${scope.chapter}`) ?? new Map();
  requireValue(subjects.size > 0, 'A zero-person chapter cannot prove the nonempty completion path');
  const cases = [], metrics = { cases: subjects.size, targetLocalPeople: 0, postingIdsVisited: 0, candidateDossiers: 0,
    generatedPairs: 0, maxDossiersInCase: 0, overflowCases: 0 };
  for (const [canonicalId, members] of [...subjects].sort(([a], [b]) => compare(a, b))) {
    const dossier = index.dossiers.get(canonicalId), keys = dossier.names.filter(name => name.blocking), englishIdentityKeys = new Set(dossier.matching.englishIdentityKeys);
    const candidates = new Map(), queries = []; let overflow = false;
    for (const [position, name] of keys.entries()) {
      const allPosting = index.postings.get(name.key);
      requireValue(allPosting, `Missing dossier index entry ${name.key}`);
      const partitioned = name.language === 'en' && dossier.matching.chineseIdentityKeys.length > 0 && englishIdentityKeys.has(name.key);
      const posting = partitioned ? index.englishUnknownPostings.get(name.key) : allPosting;
      requireValue(posting, `Missing canonical source-name partition ${name.key}`);
      const selected = position < limits.maxKeysPerCase;
      const readCount = selected ? Math.min(posting.total, limits.maxPostingReadsPerKey) : 0;
      const query = { key: name.key, mode: partitioned ? 'source-Chinese-partition' : 'exact-name',
        fullNamePostingCount: allPosting.total, fullNamePostingFingerprint: allPosting.fingerprint, postingFingerprint: posting.fingerprint, totalDossiers: posting.total,
        postingIdsVisited: readCount, omitted: !selected || posting.total > readCount };
      overflow ||= query.omitted;
      for (let offset = 0; offset < readCount; offset += 1) {
        metrics.postingIdsVisited += 1;
        const id = posting.ids[offset];
        if (id === canonicalId) continue;
        if (!candidates.has(id)) {
          if (candidates.size === limits.maxDossiersPerCase) { overflow = true; continue; }
          const version = index.dossierVersions.get(id);
          requireValue(digestPattern.test(version ?? ''), `Missing indexed dossier version ${id}`);
          candidates.set(id, { id, version, sharedKeys: [] });
        }
        candidates.get(id).sharedKeys.push(name.key);
      }
      queries.push(query);
    }
    const localPeople = members.sort(compare), candidateDossiers = [...candidates.values()], localSet = new Set(localPeople);
    const anchorLocalId = dossier.anchorCandidates.find(id => !localSet.has(id)) ?? dossier.anchorCandidates[0];
    requireValue(anchorLocalId && dossier.localPeople.includes(anchorLocalId), 'Missing accepted canonical dossier identity anchor');
    const canonicalMembership = { protectedLocalPeople: dossier.localPeople, anchorLocalId, anchorVersion: index.memberVersions.get(anchorLocalId),
      fingerprint: peopleDigest({ members: dossier.localPeople, anchorLocalId, anchorVersion: index.memberVersions.get(anchorLocalId) }) };
    cases.push({ id: peopleDigest({ scope, canonicalId, localPeople }), canonicalPersonId: canonicalId,
      dossierVersion: dossier.version, canonicalMembership, localPeople, memberVersions: Object.fromEntries(localPeople.map(id => [id, index.memberVersions.get(id)])), candidateDossiers,
      retrieval: { queries, overflow, missingBlockingName: keys.length === 0 },
      proposal: { canonicalPersonId: canonicalId, unresolvedIdentity: Boolean(overflow || candidates.size || keys.length === 0),
        reason: 'Retain the accepted canonical assignment. Cross-record equivalence requires primary evidence; bounded retrieval is not proof of a different identity.' } });
    metrics.targetLocalPeople += localPeople.length; metrics.candidateDossiers += candidateDossiers.length;
    metrics.maxDossiersInCase = Math.max(metrics.maxDossiersInCase, candidateDossiers.length);
    if (overflow) metrics.overflowCases += 1;
  }
  const value = { schemaVersion: 1, kind: 'chapter-identity-dossier-review', scope, inputs,
    limits, metrics, cases, grantsNewMerges: false, publicFactsQualified: false };
  return { ...value, fingerprint: peopleDigest(value) };
}

// The only authority granted here is a reviewed, retained assignment. New merges
// still require the existing independently reviewed resolution application.
export function validateRetainedDossierReview(index, plan, report, sourceUnits, actualReviewerAgentId, authorAgentIds, currentInputs, nameKeysForPerson) {
  requireValue(peopleDigest(currentInputs) === peopleDigest(plan.inputs), 'Current chapter source/editorial/date inputs changed');
  return validateDossierIdentityEvidence(index, plan, report, sourceUnits, actualReviewerAgentId, authorAgentIds, nameKeysForPerson);
}

// This checks the preserved independent report, current source persons, quotes,
// complete coverage and accepted membership. A publication caller must ALSO
// verify the original full primary-context/person dependencies and fresh chapter
// gates before reusing it after unrelated envelope metadata changed.
export function validateDossierIdentityEvidence(index, plan, report, sourceUnits, actualReviewerAgentId, authorAgentIds, nameKeysForPerson) {
  requireValue(typeof nameKeysForPerson === 'function', 'Current normal source name-key validation is required');
  const { fingerprint, ...contract } = plan;
  requireValue(peopleDigest(contract) === fingerprint, 'Dossier plan was changed after sealing');
  requireValue(Array.isArray(authorAgentIds) && authorAgentIds.length > 0, 'Author provenance is required');
  requireValue(hasOnlyKeys(report, ['schemaVersion', 'planFingerprint', 'reviewer', 'reviews']) && hasOnlyKeys(report.reviewer, ['agentId', 'name']), 'Unexpected review envelope fields');
  requireValue(report?.schemaVersion === 1 && report.planFingerprint === fingerprint, 'Stale or wrong dossier review');
  requireValue(typeof actualReviewerAgentId === 'string' && actualReviewerAgentId &&
    report.reviewer?.agentId === actualReviewerAgentId && typeof report.reviewer.name === 'string' && report.reviewer.name.trim() && !authorAgentIds.includes(actualReviewerAgentId), 'Actual independent reviewer identity is required');
  requireValue(Array.isArray(report.reviews) && report.reviews.length === plan.cases.length &&
    new Set(report.reviews.map(row => row.caseId)).size === plan.cases.length, 'Missing or duplicate person review');
  const currentMembers = [...(index.chapters.get(`${plan.scope.book}:${plan.scope.chapter}`) ?? new Map()).values()].flat().sort(compare);
  const plannedMembers = plan.cases.flatMap(item => item.localPeople).sort(compare);
  requireValue(peopleDigest(currentMembers) === peopleDigest(plannedMembers), 'Chapter person coverage changed');
  const cases = new Map(plan.cases.map(item => [item.id, item])), retained = [], ambiguity = [], nameEvidence = new Map();
  const witnessErrors = [];
  for (const row of report.reviews) {
    requireValue(hasOnlyKeys(row, ['caseId', 'verdict', 'canonicalPersonId', 'membershipReviewed', 'membershipFingerprint', 'ambiguityReviewed', 'unresolvedIdentity', 'reason', 'sourceWitnesses']), 'Unexpected person review fields');
    const item = cases.get(row.caseId);
    requireValue(item && row.verdict === 'approve', 'A held or unknown person case cannot complete a chapter');
    const currentCanonical = index.localPersonMap.get(item.localPeople[0]);
    requireValue(row.canonicalPersonId === item.canonicalPersonId &&
      index.canonicalByKnownId.get(item.canonicalPersonId) === currentCanonical &&
      item.localPeople.every(id => {
        const person = index.localPeople.get(id);
        return person && index.localPersonMap.get(id) === currentCanonical && index.memberVersions.get(id) === item.memberVersions[id] &&
          peopleDigest(memberContract(person, nameKeysForPerson(person))) === item.memberVersions[id];
      }),
      'Retained assignment or source-person evidence changed; a certificate cannot authorize a merge or split');
    requireValue(row.membershipReviewed === true && row.membershipFingerprint === item.canonicalMembership.fingerprint &&
      item.canonicalMembership.protectedLocalPeople.every(id => index.localPersonMap.get(id) === currentCanonical),
      'Complete accepted canonical membership must be independently reviewed and preserved');
    const anchor = index.localPeople.get(item.canonicalMembership.anchorLocalId);
    requireValue(anchor && index.memberVersions.get(anchor.localId) === item.canonicalMembership.anchorVersion &&
      peopleDigest(memberContract(anchor, nameKeysForPerson(anchor))) === item.canonicalMembership.anchorVersion,
      'Current canonical identity anchor evidence is missing or changed');
    requireValue(typeof row.unresolvedIdentity === 'boolean' && row.ambiguityReviewed === true &&
      typeof row.reason === 'string' && row.reason.trim().length >= 10, 'An explicit, source-based identity and ambiguity review is required');
    if (item.proposal.unresolvedIdentity) requireValue(row.unresolvedIdentity, 'Candidate or overflow ambiguity cannot become unreviewed identity certainty');
    if (!row.unresolvedIdentity) requireValue(!item.retrieval.overflow && !item.retrieval.missingBlockingName,
      'A capped or missing-name search cannot establish cross-record identity certainty');
    if (!Array.isArray(row.sourceWitnesses) || !row.sourceWitnesses.length) {
      witnessErrors.push(`${item.id}: Primary Chinese witnesses are required`);
      continue;
    }
    const errorCount = witnessErrors.length;
    const caseMembers = new Set(item.localPeople), witnessedMembers = new Set(), witnessedCandidates = new Set();
    for (const witness of row.sourceWitnesses) {
      try {
        requireWitness(hasOnlyKeys(witness, ['localId', 'book', 'chapter', 'unitId', 'quote']), 'Unexpected witness fields');
        const person = index.localPeople.get(witness.localId);
        requireWitness(person && (caseMembers.has(witness.localId) || witness.localId === item.canonicalMembership.anchorLocalId || item.candidateDossiers.some(dossier =>
          index.localPersonMap.get(witness.localId) === index.canonicalByKnownId.get(dossier.id))), 'Witness person is outside this case');
        const paired = reviewedParallelIdentityWitnesses(person, sourceUnits, row.sourceWitnesses);
        if (paired.includes(witness)) {
          requireWitness(row.unresolvedIdentity, 'A parallel speaker witness does not establish cross-chapter identity');
        } else {
          assertDossierPrimaryWitness(witness, person, sourceUnits, nameKeysForPerson, nameEvidence, index.localPeople, index.localPersonMap);
        }
      } catch (error) {
        if (!(error instanceof DossierWitnessError)) throw error;
        witnessErrors.push(`${item.id}: ${error.message}`);
        continue;
      }
      witnessedMembers.add(witness.localId); witnessedCandidates.add(index.localPersonMap.get(witness.localId));
    }
    if (witnessErrors.length !== errorCount) continue;
    if (!witnessedMembers.has(item.canonicalMembership.anchorLocalId)) {
      witnessErrors.push(`${item.id}: The accepted canonical dossier requires a primary identity-anchor witness`);
    }
    if (!item.localPeople.every(id => witnessedMembers.has(id))) {
      witnessErrors.push(`${item.id}: A chapter-local person lacks independent primary identity coverage`);
    }
    if (!row.unresolvedIdentity && !item.candidateDossiers.every(candidate => witnessedCandidates.has(index.canonicalByKnownId.get(candidate.id)))) {
      witnessErrors.push(`${item.id}: Claimed certainty requires primary evidence for every bounded candidate dossier`);
    }
    if (witnessErrors.length !== errorCount) continue;
    retained.push({ caseId: item.id, canonicalPersonId: currentCanonical, reviewedCanonicalPersonId: item.canonicalPersonId, localPeople: item.localPeople,
      dossierVersion: item.dossierVersion, canonicalMembership: item.canonicalMembership, unresolvedIdentity: row.unresolvedIdentity, reason: row.reason, sourceWitnesses: row.sourceWitnesses });
    if (row.unresolvedIdentity) ambiguity.push({ caseId: item.id, canonicalPersonId: item.canonicalPersonId,
      candidateDossiers: item.candidateDossiers, retrieval: item.retrieval });
  }
  requireWitness(witnessErrors.length === 0, `Invalid primary Chinese identity evidence:\n${witnessErrors.join('\n')}`);
  return { schemaVersion: 1, kind: 'reviewed-chapter-identity-dossiers', scope: plan.scope, inputs: plan.inputs,
    planFingerprint: fingerprint, reviewer: report.reviewer, reportFingerprint: peopleDigest(report), retained, ambiguity,
    grantsNewMerges: false, grantsNewSeparations: false, chronologyApproval: false, sourceEditorialApproval: false, publicationApproval: false };
}

// 兄子 individuates an unnamed elder brother as the named nephew's father.
// Native extraction permits this intermediary with an explicit mentionException;
// it must not acquire an invented literal name or a fabricated direct mention.
function inferredElderBrotherFatherWitness(person,sourceId,quote,text,sourcePeople,nameKeysForPerson,nameEvidence){
  const names=person.claims.filter(c=>c.predicate==='name');
  if(typeof person.mentionException!=='string'||!person.mentionException.trim()||
    (person.mentions??[]).length||!names.length||!names.every(c=>c.certainty==='strongly-inferred'&&c.value.kind==='descriptive-kinship')||
    typeof quote!=='string'||!quote.includes('兄子')||!(sourcePeople instanceof Map))return false;
  const relations=person.claims.filter(c=>c.subject===person.localId&&c.predicate==='family-relationship'&&
    c.certainty==='strongly-inferred'&&c.evidence.includes(sourceId));
  return relations.some(s=>s.value.relation==='sibling-of'&&s.value.kinshipTerm?.zh==='兄'&&
    s.value.subjectRole==='elder-brother'&&s.value.subjectRelativeAge==='elder'&&
    ['younger-brother','younger-sibling'].includes(s.value.objectRole)&&
    relations.some(p=>p.value.relation==='parent-of'&&p.value.kinshipTerm?.zh==='父'&&
      p.value.subjectRole==='father'&&p.value.objectRole==='son'&&
      typeof s.value.personId==='string'&&typeof p.value.personId==='string'&&
      s.value.personId!==p.value.personId&&s.value.personId!==person.localId&&p.value.personId!==person.localId&&
      [s.value.personId,p.value.personId].every((id,index)=>{
        const relative=sourcePeople.get(id);if(!relative||relative.localId!==id)return false;
        if(!nameEvidence.has(id))nameEvidence.set(id,primaryWitnessNameEvidence(relative,nameKeysForPerson));
        return [...(nameEvidence.get(id).get(sourceId)??[])].some(name=>name&&
          (index===0?normalizeKey('zh:'+text).slice(3).includes(name):normalizeKey('zh:'+quote).slice(3).includes(normalizeKey('zh:兄子').slice(3)+name)));
      })));
}

function sourceNameOccurs(person,sourceId,text,nameKeysForPerson,nameEvidence){
  if(!person)return false;
  if(!nameEvidence.has(person.localId))nameEvidence.set(person.localId,primaryWitnessNameEvidence(person,nameKeysForPerson));
  return [...(nameEvidence.get(person.localId).get(sourceId)??[])].some(name=>name&&normalizeKey('zh:'+text).slice(3).includes(name));
}

// Current native Chinese name evidence for a relative in exactly this unit.
function sourceUnitNames(person,sourceId,nameKeysForPerson,nameEvidence){
  if(!person)return [];
  if(!nameEvidence.has(person.localId))nameEvidence.set(person.localId,primaryWitnessNameEvidence(person,nameKeysForPerson));
  return [...(nameEvidence.get(person.localId).get(sourceId)??[])].filter(Boolean);
}

// Check the occurrence in the full source so a cropped 母弟 inside 異母弟
// cannot establish a shared mother.
function quotedSharedMother(quote, text) {
  const markers = [...quote.matchAll(/母弟/gu)].map(match => match.index);
  if (!markers.length) return false;
  let occurrence = text.indexOf(quote);
  if (occurrence < 0) return false;
  while (occurrence >= 0) {
    if (!markers.some(offset => !/[異异非]/u.test(text[occurrence + offset - 1] ?? ''))) return false;
    occurrence = text.indexOf(quote, occurrence + 1);
  }
  return true;
}

function inferredMotherWitness(person,sourceId,quote,text,sourcePeople,nameKeysForPerson,nameEvidence){
  const names=person.claims.filter(c=>c.predicate==='name');
  if(typeof person.mentionException!=='string'||!person.mentionException.trim()||(person.mentions??[]).length||
    !names.length||!names.every(c=>c.certainty==='strongly-inferred'&&c.value.kind==='descriptive-kinship')||!(sourcePeople instanceof Map))return false;
  const parents=person.claims.filter(c=>c.subject===person.localId&&c.predicate==='family-relationship'&&c.certainty==='strongly-inferred'&&c.evidence.includes(sourceId)&&
    c.value.relation==='parent-of'&&c.value.kinshipTerm?.zh==='母'&&c.value.subjectRole==='mother'&&c.value.objectRole==='son'&&c.value.line==='maternal'&&c.value.personId!==person.localId);
  const relations=p=>(p?.claims??[]).filter(c=>c.subject===p.localId&&c.predicate==='family-relationship'&&c.evidence.includes(sourceId));
  // 母弟 identifies two brothers as sharing the otherwise unnamed mother.
  if(quotedSharedMother(quote,text))for(const a of parents)for(const b of parents){
    if(a.value.personId===b.value.personId)continue;
    const child=sourcePeople.get(a.value.personId),other=sourcePeople.get(b.value.personId);
    if(other&&sourceNameOccurs(child,sourceId,text,nameKeysForPerson,nameEvidence)&&relations(child).some(c=>
      c.certainty==='explicit'&&c.value.relation==='sibling-of'&&c.value.personId===other.localId&&c.value.kinshipTerm?.zh==='母弟'&&
      c.value.subjectRole==='younger-brother'&&c.value.objectRole==='elder-brother'&&c.value.line==='maternal'&&c.value.sharedParentage==='full'))return true;
  }
  // A biography opening of the form X母弟Y attests X's unnamed mother.
  // The source has more than one reading for Y's relationship to X. Bind
  // the mother alone; the existing edge connects the two named endpoints.
  const maternalOpening = /^(?<child>[\p{Script=Han}]{1,6})母弟(?<relative>[\p{Script=Han}]{2,6})(?=[，。；])/u.exec(text);
  const scopePrefix = person.localId.split(':').slice(0, 2).join(':') + ':';
  if (maternalOpening && quote === text && sourceId.startsWith(scopePrefix)) {
    const { child: childName, relative: relativeName } = maternalOpening.groups;
    const normalized = name => normalizeKey('zh:' + name).slice(3);
    const matches = (relative, name) => sourceUnitNames(relative, sourceId, nameKeysForPerson, nameEvidence).includes(normalized(name));
    const scopedPeople = [...sourcePeople.values()].filter(relative => relative.localId.startsWith(scopePrefix));
    const children = scopedPeople.filter(relative => matches(relative, childName));
    const namedRelatives = scopedPeople.filter(relative => matches(relative, relativeName));
    if (children.length === 1 && namedRelatives.length === 1) {
      const [child] = children;
      const [relative] = namedRelatives;
      const sameMaternalTerm = (claim, certainty) => claim.certainty === certainty &&
        claim.value.kinshipTerm?.zh === '母弟' && claim.value.line === 'maternal' && claim.value.negated === undefined;
      const edges = relations(relative);
      if (new Set([child.localId, relative.localId, person.localId]).size === 3 &&
          names.every(claim => claim.subject === person.localId && claim.evidence.includes(sourceId)) &&
          parents.length === 1 && parents[0].value.personId === child.localId &&
          parents[0].value.parentage === 'biological' && parents[0].value.negated === undefined &&
          edges.some(claim => sameMaternalTerm(claim, 'explicit') && claim.value.relation === 'kin-of' &&
            claim.value.personId === child.localId && claim.value.intermediaryPersonIds?.length === 1 &&
            claim.value.intermediaryPersonIds[0] === person.localId) &&
          edges.some(claim => sameMaternalTerm(claim, 'strongly-inferred') &&
            claim.value.relation === 'sibling-of' && claim.value.personId === person.localId)) return true;
    }
  }
  // X舅Y names a maternal uncle and nephew; their supported sister/mother
  // intermediary stays unnamed. Both graph edges and the quoted nephew name
  // are required in this exact source unit.
  if(quote.includes('舅'))for(const parent of parents){
    const child=sourcePeople.get(parent.value.personId);if(!child)continue;
    if(!nameEvidence.has(child.localId))nameEvidence.set(child.localId,primaryWitnessNameEvidence(child,nameKeysForPerson));
    if(![...(nameEvidence.get(child.localId).get(sourceId)??[])].some(name=>name&&normalizeKey('zh:'+quote).slice(3).includes(name+normalizeKey('zh:舅').slice(3))))continue;
    for(const uncle of sourcePeople.values()){
      if(!uncle.localId.startsWith(person.localId.split(':').slice(0,2).join(':')+':')||uncle.localId===person.localId||uncle.localId===child.localId)continue;
      const edges=relations(uncle);
      if(edges.some(c=>c.certainty==='strongly-inferred'&&c.value.relation==='sibling-of'&&c.value.personId===person.localId&&c.value.kinshipTerm?.zh==='舅'&&c.value.subjectRole==='brother'&&c.value.objectRole==='sister'&&c.value.line==='maternal')&&
        edges.some(c=>c.certainty==='explicit'&&c.value.relation==='kin-of'&&c.value.personId===child.localId&&c.value.kinshipTerm?.zh==='舅'&&c.value.subjectRole==='maternal-uncle'&&c.value.objectRole==='nephew'&&c.value.line==='maternal')&&
        sourceNameOccurs(uncle,sourceId,text,nameKeysForPerson,nameEvidence))return true;
    }
  }
  return false;
}

// A paired widow and orphan passage can attest their unnamed husband/father.
// Require a bound subject in the nearby narrative and the full corroborating
// family graph. Neither the inferred person nor an English label is a mention.
function inferredWidowNephewWitness(person, sourceId, quote, text, sourcePeople, sourceUnits, nameKeysForPerson, nameEvidence) {
  const clause = /^事(寡嫂)[^，。；]*，養(孤子[\p{Script=Han}]+)(?=[，。；])/u.exec(text);
  if (!clause || !quote.startsWith(clause[0]) || !person.mentionException?.trim() ||
      person.mentions.length || !(sourcePeople instanceof Map)) return false;
  const names = person.claims.filter(claim => claim.predicate === 'name');
  if (!names.length || !names.every(claim => claim.subject === person.localId && claim.certainty === 'strongly-inferred' &&
      claim.value.kind === 'descriptive-kinship' && !claim.value.zh && claim.evidence.includes(sourceId))) return false;

  const unit = /^(.*:)s([0-9]+)$/u.exec(sourceId);
  if (!unit || !person.localId.startsWith(unit[1])) return false;
  const nearbySpeech = Array.from({ length: 4 }, (_, index) => {
    const ordinal = Number(unit[2]) - index - 1;
    return unit[1] + 's' + String(ordinal).padStart(unit[2].length, '0');
  }).map(id => ({ id, label: /^([\p{Script=Han}]{1,8})曰[：:]/u.exec(sourceUnits.get(id) ?? '')?.[1] }))
    .find(row => row.label);
  if (!nearbySpeech) return false;
  const [widowPhrase, orphanPhrase] = clause.slice(1);
  const key = value => normalizeKey('zh:' + value).slice(3);
  const sourceNames = (relative, id) => sourceUnitNames(relative, id, nameKeysForPerson, nameEvidence);
  const relative = id => typeof id === 'string' && id.startsWith(unit[1]) ? sourcePeople.get(id) : undefined;
  const edges = row => row.claims.filter(claim => claim.subject === row.localId && claim.predicate === 'family-relationship' &&
    claim.evidence.includes(sourceId) && !claim.value.negated);
  const supports = (row, certainty, relation, term, id, extra) => edges(row).some(claim =>
    claim.certainty === certainty && claim.value.relation === relation && claim.value.kinshipTerm?.zh === term &&
    claim.value.personId === id && extra(claim.value));
  const throughFather = value => value.intermediaryPersonIds?.length === 1 && value.intermediaryPersonIds[0] === person.localId;

  const subjects = edges(person).filter(claim => claim.certainty === 'strongly-inferred' && claim.value.relation === 'sibling-of' &&
    claim.value.kinshipTerm?.zh === '兄' && claim.value.subjectRelativeAge === 'elder')
    .map(claim => relative(claim.value.personId)).filter(row => row && sourceNames(row, nearbySpeech.id).includes(key(nearbySpeech.label)));
  const widows = [...sourcePeople.values()].filter(row => row.localId.startsWith(unit[1]) &&
    sourceNames(row, sourceId).includes(key(widowPhrase)) &&
    supports(row, 'explicit', 'spouse-of', '寡嫂', person.localId,
      value => value.unionCategory === 'marriage' && value.relationshipState === 'widowed'));
  const sons = [...sourcePeople.values()].filter(row => row.localId.startsWith(unit[1]) &&
    sourceNames(row, sourceId).some(name => name === key(orphanPhrase) || key('孤子') + name === key(orphanPhrase)) &&
    supports(row, 'strongly-inferred', 'child-of', '孤子', person.localId,
      value => value.parentage === 'biological' && value.subjectRole === 'son' && value.objectRole === 'father'));

  if (subjects.length !== 1 || widows.length !== 1 || sons.length !== 1) return false;
  const [subject, widow, son] = [subjects[0], widows[0], sons[0]];
  return new Set([person.localId, subject.localId, widow.localId, son.localId]).size === 4 &&
    supports(widow, 'explicit', 'kin-of', '寡嫂', subject.localId, throughFather) &&
    supports(subject, 'explicit', 'kin-of', '孤子', son.localId, throughFather) &&
    supports(son, 'strongly-inferred', 'child-of', '孤子', widow.localId,
      value => value.parentage === 'biological' && value.subjectRole === 'son' && value.objectRole === 'mother');
}

// In a possessive wife-brother clause the unnamed wife is distinct from
// the named brother. Bind both the nearby subject and the same-unit family edges.
export function inferredWifeFromElderBrotherWitness(person, sourceId, quote, text, sourcePeople, sourceUnits, nameKeysForPerson, nameEvidence) {
  const clause = /^令其妻兄([\p{Script=Han}]{2,4})奏之。$/u.exec(text);
  const unit = /^(.*:)s([0-9]+)$/u.exec(sourceId);
  if (!clause || quote !== text || !unit || !person.localId.startsWith(unit[1]) ||
      !person.mentionException?.trim() || person.mentions.length || !(sourcePeople instanceof Map)) return false;

  const labels = person.claims.filter(claim => claim.predicate === 'name');
  if (labels.length !== 1 || labels[0].subject !== person.localId ||
      labels[0].certainty !== 'explicit' || labels[0].value.kind !== 'descriptive-kinship' ||
      !labels[0].evidence.includes(sourceId)) return false;

  const previous = unit[1] + 's' + String(Number(unit[2]) - 1).padStart(unit[2].length, '0');
  const precedingText = sourceUnits.get(previous);
  if (!precedingText) return false;
  const key = text => normalizeKey('zh:' + text).slice(3);
  const precedingSubject = key(precedingText).replace(/^又/u, '');
  const relatives = [...sourcePeople.values()].filter(relative =>
    relative.localId !== person.localId && relative.localId.startsWith(unit[1]));
  const hasEdge = (relative, relation, term, target, matches) => relative.claims.some(claim =>
    claim.subject === relative.localId && claim.predicate === 'family-relationship' &&
    claim.certainty === 'explicit' && claim.evidence.includes(sourceId) && !claim.value.negated &&
    claim.value.relation === relation && claim.value.personId === target &&
    claim.value.kinshipTerm?.zh === term && matches(claim.value));

  const spouses = relatives.filter(relative => {
    const name = relative.preferredNameSuggestion.zh;
    return name && key(labels[0].value.zh ?? '') === key(name + '妻') &&
      sourceUnitNames(relative, previous, nameKeysForPerson, nameEvidence)
        .some(name => precedingSubject.startsWith(name)) &&
      hasEdge(relative, 'spouse-of', '妻', person.localId,
        value => value.unionCategory === 'marriage' && value.relationshipState === 'active');
  });
  if (spouses.length !== 1) return false;
  const [spouse] = spouses;
  const brothers = relatives.filter(relative => relative.localId !== spouse.localId &&
    sourceUnitNames(relative, sourceId, nameKeysForPerson, nameEvidence).includes(key(clause[1])) &&
    hasEdge(relative, 'sibling-of', '妻兄', person.localId,
      value => value.subjectRole === 'elder-brother' && value.objectRole === 'younger-sister' &&
        value.subjectRelativeAge === 'elder') &&
    hasEdge(relative, 'kin-of', '妻兄', spouse.localId,
      value => value.subjectRole === 'brother-in-law' && value.objectRole === 'sister\'s-husband'));
  return brothers.length === 1;
}

function acceptedAliasWitness(person,sourceId,quote,sourcePeople,acceptedCanonical,nameKeysForPerson,nameEvidence){
  if(typeof person.mentionException!=='string'||!person.mentionException.trim()||(person.mentions??[]).length||
    !(sourcePeople instanceof Map)||!(acceptedCanonical instanceof Map)||!acceptedCanonical.get(person.localId))return false;
  return person.claims.some(c=>c.subject===person.localId&&c.predicate==='same-person'&&['explicit','strongly-inferred'].includes(c.certainty)&&c.evidence.includes(sourceId)&&
    c.value.personId!==person.localId&&acceptedCanonical.get(c.value.personId)===acceptedCanonical.get(person.localId)&&
    sourceNameOccurs(sourcePeople.get(c.value.personId),sourceId,quote,nameKeysForPerson,nameEvidence));
}

// A biography can identify its subject in a heading and then describe his
// childhood fatherlessness while naming his living mother in the next unit.
function inferredOrphanFatherWitness(person, sourceId, quote, text, sourceUnits, sourcePeople, nameKeysForPerson, nameEvidence) {
  const clause = /^幼孤[^，。；]*，為母([\p{Script=Han}]{1,4}氏)教誨(?=[，。；])/u.exec(text);
  const unit = /^(.*:)s([0-9]+)$/u.exec(sourceId);
  if (!clause || !quote.startsWith(clause[0]) || !unit || !person.mentionException?.trim() ||
      person.mentions.length || !(sourcePeople instanceof Map) || !person.localId.startsWith(unit[1])) return false;
  const names = person.claims.filter(claim => claim.predicate === 'name');
  if (!names.length || !names.every(claim => claim.subject === person.localId && claim.certainty === 'strongly-inferred' &&
      claim.value.kind === 'descriptive-kinship' && [undefined, '父'].includes(claim.value.zh) && claim.evidence.includes(sourceId))) return false;
  const headingId = `${unit[1]}s${String(Number(unit[2]) - 1).padStart(unit[2].length, '0')}`;
  const headingName = /^([\p{Script=Han}]{2,7})，字[\p{Script=Han}]{1,6}。$/u.exec(sourceUnits.get(headingId) ?? '')?.[1];
  if (!headingName) return false;
  const key = value => normalizeKey('zh:' + value).slice(3);
  const edges = row => row.claims.filter(claim => claim.subject === row.localId &&
    claim.predicate === 'family-relationship' && claim.evidence.includes(sourceId) && !claim.value.negated);
  const parents = edges(person).filter(claim => claim.certainty === 'strongly-inferred' &&
    claim.value.relation === 'parent-of' && claim.value.parentage === 'biological' && claim.value.kinshipTerm?.zh === '父');
  if (parents.length !== 1) return false;
  const child = sourcePeople.get(parents[0].value.personId);
  if (!child || child.localId === person.localId || !child.localId.startsWith(unit[1]) ||
      !sourceUnitNames(child, headingId, nameKeysForPerson, nameEvidence).includes(key(headingName))) return false;
  return [...sourcePeople.values()].filter(row => row.localId.startsWith(unit[1]) &&
    row.localId !== child.localId && row.localId !== person.localId &&
    sourceUnitNames(row, sourceId, nameKeysForPerson, nameEvidence).includes(key(clause[1])) &&
    edges(row).some(claim => claim.certainty === 'explicit' && claim.value.relation === 'parent-of' &&
      claim.value.personId === child.localId && claim.value.parentage === 'biological' && claim.value.kinshipTerm?.zh === '母') &&
    edges(row).some(claim => claim.certainty === 'strongly-inferred' && claim.value.relation === 'spouse-of' &&
      claim.value.personId === person.localId && claim.value.kinshipTerm?.zh === '夫' &&
      claim.value.unionCategory === 'marriage' && claim.value.relationshipState === 'widowed')).length === 1;
}

// The child's biography, explicitly orphaned age and a named paternal uncle
// can support the one inferred father without supplying a name or life year.
function inferredOrphanWithPaternalUncleWitness(person, sourceId, quote, text, sourceUnits, sourcePeople) {
  const orphan = /^(?<given>\p{Script=Han}{1,2})年(?<age>[一二三四五六七八九])歲而孤，伯父[\p{Script=Han}]{2,22}(?=[，。；：])/u.exec(text);
  const unit = /^(.*:)s([0-9]+)$/u.exec(sourceId);
  if (!orphan || !quote.startsWith(orphan[0]) || !unit || !person.localId.startsWith(unit[1]) ||
      !person.mentionException?.trim() || person.mentions.length || !(sourcePeople instanceof Map)) return false;
  const previousUnit = offset => `${unit[1]}s${String(Number(unit[2]) - offset).padStart(unit[2].length, '0')}`;
  if (!sourceUnits.get(previousUnit(1))?.startsWith('祖')) return false;
  const headingId = previousUnit(2);
  const heading = /^(?<person>\p{Script=Han}{2,7})，字\p{Script=Han}{1,6}(?=[，。])/u.exec(sourceUnits.get(headingId) ?? '');
  if (!heading || heading.groups.person === orphan.groups.given || !heading.groups.person.endsWith(orphan.groups.given)) return false;
  const names = person.claims.filter(c => c.predicate === 'name');
  if (!names.length || !names.every(c => c.subject === person.localId && c.certainty === 'strongly-inferred' &&
      c.value.kind === 'descriptive-kinship' && [undefined, '父'].includes(c.value.zh) && c.evidence.includes(sourceId))) return false;
  const children = person.claims.filter(c => c.subject === person.localId && c.predicate === 'family-relationship' &&
    c.certainty === 'strongly-inferred' && c.evidence.includes(sourceId) && c.value.relation === 'parent-of' &&
    c.value.parentage === 'biological' && c.value.kinshipTerm?.zh === '父' && !c.value.negated);
  const child = children.length === 1 ? sourcePeople.get(children[0].value.personId) : null;
  if (!child || child.localId === person.localId || !child.localId.startsWith(unit[1])) return false;
  const exact = (c, predicate, evidence) => c.subject === child.localId && c.predicate === predicate &&
    c.certainty === 'explicit' && c.evidence.includes(evidence);
  return child.claims.some(c => exact(c, 'name', headingId) && ['personal', 'personal-name'].includes(c.value.kind) &&
    normalizeKey('zh:' + c.value.zh) === normalizeKey('zh:' + heading.groups.person)) &&
    child.claims.some(c => exact(c, 'name', headingId) && ['given', 'given-name'].includes(c.value.kind) && c.value.zh === orphan.groups.given) &&
    child.claims.some(c => exact(c, 'age', sourceId) && c.value.event === 'orphaned' &&
      c.value.age === '一二三四五六七八九'.indexOf(orphan.groups.age) + 1);
}

function primaryWitnessNameEvidence(person,nameKeysForPerson){
        const evidence = new Map(), claims = new Map(person.claims.filter(claim => claim.predicate === 'name').map(claim => [claim.id, claim.evidence]));
        for (const key of nameKeysForPerson(person)) if (key.language === 'zh') for (const claimId of key.sources) {
          for (const unit of claims.get(claimId) ?? []) { if (!evidence.has(unit)) evidence.set(unit, new Set()); evidence.get(unit).add(normalizeKey(key.key).slice(3)); }
        }
        // A canonical name may supply an omitted surname (王衍長女), while the
        // actual source uses 衍長女 or 長女. Fresh native extraction validation
        // has already verified these person-linked Chinese spans and positions.
        // Accept that precise evidence; never an arbitrary Han substring.
        const prefix = person.localId.split(':').slice(0, 2).join(':');
        for (const mention of person.mentions ?? []) for (const span of mention.spans.zh) {
          const unit = `${prefix}:${mention.unit.id}`;
          if (!evidence.has(unit)) evidence.set(unit, new Set());
          evidence.get(unit).add(normalizeKey('zh:' + span.exact).slice(3));
        }
        return evidence;
}

function luChronicleReignWitness(person, sourceId, quote, text) {
  if (!person.localId.startsWith('houhanshu:122:') || !sourceId.startsWith('houhanshu:122:')) return false;
  const title = /^魯([莊哀襄文桓成隱昭閔定僖])公$/u.exec(person.preferredNameSuggestion?.zh);
  if (!title) return false;
  const reign = title[1];
  const shortTitle = reign + '公';
  const unitId = sourceId.split(':')[2];
  const sameUnit = claim => claim.subject === person.localId && claim.certainty === 'explicit' && claim.evidence.includes(sourceId);
  const englishTitles = new Set(person.claims.filter(claim => sameUnit(claim) && claim.predicate === 'name' &&
    claim.value.kind === 'title' && claim.value.zh === shortTitle && /^Duke [A-Z][a-z]+$/u.test(claim.value.en))
    .map(claim => claim.value.en));
  if (!person.mentions.some(mention => mention.person === person.localId && mention.unit.id === unitId &&
    mention.kind === 'title-reference' && mention.spans.en.some(span => englishTitles.has(span.exact)))) return false;

  const yearLabel = new RegExp(`^${reign}(?:元|[一二三四五六七八九]|[二三四]?十[一二三四五六七八九]?)年$`, 'u');
  return person.claims.some(claim => {
    if (!sameUnit(claim) || claim.predicate !== 'attestation' || claim.value.westernYear?.era !== 'BC' ||
        claim.value.westernYear.precision !== 'year') return false;
    const label = claim.value.sourceDate?.text;
    if (!yearLabel.test(label)) return false;
    if (quote.includes('左傳' + label) || quote.includes('春秋經' + label)) return true;
    // The gazetteer can continue a chronicle citation after a gloss. Require
    // the complete unit for a continuation, together with the exact date row.
    const continuation = new RegExp(`(?:左傳|春秋經)[\\s\\S]*[。；](?:又)?${label}`, 'u');
    return quote === text && continuation.test(quote);
  });
}

export function collectiveFatherPrimaryWitness(person, sourceId, quote, sourceUnits, sourcePeople, nameKeysForPerson, nameEvidence) {
  return collectiveNamedSonsFatherWitness(person, sourceId, quote, sourceUnits, sourcePeople,
    (relative, id, name) => sourceUnitNames(relative, id, nameKeysForPerson, nameEvidence)
      .includes(normalizeKey('zh:' + name).slice(3)));
}

export function assertDossierPrimaryWitness(witness, person, sourceUnits, nameKeysForPerson, nameEvidence = new Map(),sourcePeople=null,acceptedCanonical=null) {
  requireWitness(hasOnlyKeys(witness, ['localId', 'book', 'chapter', 'unitId', 'quote']), 'Unexpected witness fields');
  requireWitness(person && person.localId === witness.localId, `Missing current primary witness person ${witness.localId}`);
  const sourceId = `${witness.book}:${witness.chapter}:${witness.unitId}`, quote = witness.quote, text = sourceUnits.get(sourceId);
      if (!nameEvidence.has(witness.localId))nameEvidence.set(witness.localId,primaryWitnessNameEvidence(person,nameKeysForPerson));
      requireWitness(typeof text === 'string' && typeof quote === 'string' && /\p{Script=Han}/u.test(quote) && text.includes(quote) &&
        ([...(nameEvidence.get(witness.localId).get(sourceId) ?? [])].some(name => name && normalizeKey('zh:' + quote).slice(3).includes(name))||
          inferredElderBrotherFatherWitness(person,sourceId,quote,text,sourcePeople,nameKeysForPerson,nameEvidence)||
          inferredWidowNephewWitness(person,sourceId,quote,text,sourcePeople,sourceUnits,nameKeysForPerson,nameEvidence)||
          inferredOrphanFatherWitness(person,sourceId,quote,text,sourceUnits,sourcePeople,nameKeysForPerson,nameEvidence)||
          inferredOrphanWithPaternalUncleWitness(person,sourceId,quote,text,sourceUnits,sourcePeople)||
          collectiveFatherPrimaryWitness(person, sourceId, quote, sourceUnits, sourcePeople, nameKeysForPerson, nameEvidence)||
          inferredFatherFromGrandfatherWitness(person, sourceId, quote, sourceUnits, sourcePeople,
            (relative, id, name) => sourceUnitNames(relative, id, nameKeysForPerson, nameEvidence).includes(normalizeKey('zh:' + name).slice(3)))||
          inferredPaternalWitness(person,sourceId,quote,text,sourcePeople,(relative,quote)=>sourceNameOccurs(relative,sourceId,quote,nameKeysForPerson,nameEvidence))||
          inferredMotherWitness(person,sourceId,quote,text,sourcePeople,nameKeysForPerson,nameEvidence)||
          maternalEdictWitness(person,sourceId,quote,text,sourcePeople)||
          luChronicleReignWitness(person,sourceId,quote,text)||
          inferredKinshipWitness(person, sourceId, quote, sourceUnits, sourcePeople,
            (relative, id) => sourceUnitNames(relative, id, nameKeysForPerson, nameEvidence), value => normalizeKey('zh:'+value).slice(3))||
          inferredIntermediaryWitness(person,sourceId,quote,text,sourcePeople,(relative,unit=sourceId)=>sourceUnitNames(relative,unit,nameKeysForPerson,nameEvidence),value=>normalizeKey('zh:'+value).slice(3),sourceUnits)||
          bereavedParentsWitness(person,sourceId,quote,sourceUnits,sourcePeople,(relative,id)=>sourceUnitNames(relative,id,nameKeysForPerson,nameEvidence),value=>normalizeKey('zh:'+value).slice(3))||
          inferredSpouseWitness(person,sourceId,quote,text,sourcePeople,relative=>sourceUnitNames(relative,sourceId,nameKeysForPerson,nameEvidence),value=>normalizeKey('zh:'+value).slice(3))||
          collectiveEmpressWitness(person, sourceId, quote, text, sourcePeople)||
          inferredWifeFromElderBrotherWitness(person,sourceId,quote,text,sourcePeople,sourceUnits,nameKeysForPerson,nameEvidence)||
          acceptedAliasWitness(person,sourceId,quote,sourcePeople,acceptedCanonical,nameKeysForPerson,nameEvidence)), `Witness does not support this person in the current primary source: ${witness.localId} ${sourceId} quote=${JSON.stringify(quote)}`);
}
