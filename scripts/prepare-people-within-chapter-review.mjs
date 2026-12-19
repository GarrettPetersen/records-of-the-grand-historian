import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { contentUnits, REPO_ROOT, sha256 } from './lib/people-content.mjs';
import { hasDateBearingChronology } from './lib/people-date-values.mjs';
import { identityArtifactHash } from './lib/people-identity-artifacts.mjs';
import { peopleDigest } from './lib/people-identity-seal.mjs';

const {values:{book,chapter,revision,'identity-plan':identityPlanFile}}=parseArgs({options:{
  book:{type:'string'}, chapter:{type:'string'}, revision:{type:'string'}, 'identity-plan':{type:'string'},
}});
if (!/^[a-z0-9_-]+$/u.test(book??'') || !/^\d{3}$/u.test(chapter??'') ||
    !/^[a-f0-9]{40}$/u.test(revision??'')) {
  throw new Error('Supply --book BOOK --chapter NNN --revision FULL_COMMIT_SHA [--identity-plan PLAN_JSON]');
}
const read=relative=>execFileSync('git',['show',revision+':'+relative],{
  cwd:REPO_ROOT,maxBuffer:16*1024*1024,timeout:15000,
});
const scope=book+'/'+chapter+'.json';
const sourceBytes=read('data/'+scope);
const extractionBytes=read('data/people/extractions/'+scope);
const source=JSON.parse(sourceBytes);
const extraction=JSON.parse(extractionBytes);
if (extraction.book!==book || extraction.chapter!==chapter || ![1,2].includes(extraction.schemaVersion)) {
  throw new Error('Extraction scope or schema does not match the requested chapter');
}
const units=contentUnits(source);
const byId=new Map(units.map((unit,index)=>[unit.id,{unit,index}]));
if (byId.size!==units.length) throw new Error('Duplicate source unit IDs');
const compact=extraction.schemaVersion===2;
const local=id=>id.split(':').at(-1);
const people=compact ? extraction.people.map(row=>({
  id:row[0],zh:row[1][1],en:row[1][0],dateHints:row[4]?.a??[],
})) : extraction.people.map(row=>({
  id:local(row.localId),zh:row.preferredNameSuggestion?.zh,en:row.preferredNameSuggestion?.en,
  dateHints:row.identityHints?.activeDateHints??[],
}));
const canonicalByLocal = new Map();
let identityPlanFingerprint;
if (identityPlanFile !== undefined) {
  const { fingerprint, ...plan } = JSON.parse(readFileSync(identityPlanFile));
  if (plan.schemaVersion !== 1 || plan.kind !== 'chapter-identity-dossier-review' ||
      plan.scope?.book !== book || plan.scope?.chapter !== chapter || peopleDigest(plan) !== fingerprint ||
      plan.inputs?.source !== `sha256:${identityArtifactHash(sourceBytes)}` ||
      plan.inputs?.extraction !== `sha256:${identityArtifactHash(extractionBytes)}` ||
      !Array.isArray(plan.cases)) {
    throw new Error('Identity plan does not match the exact chapter source and extraction');
  }
  const extractionIds = new Set(people.map(person => person.id));
  for (const item of plan.cases) {
    if (typeof item.canonicalPersonId !== 'string' || !item.canonicalPersonId.trim() ||
        !Array.isArray(item.localPeople) || !item.localPeople.length) {
      throw new Error('Malformed identity plan membership');
    }
    for (const id of item.localPeople) {
      const localId = local(id);
      if (id !== `${book}:${chapter}:${localId}` ||
          !extractionIds.has(localId) || canonicalByLocal.has(localId)) {
        throw new Error(`Unknown or repeated identity plan member ${id}`);
      }
      canonicalByLocal.set(localId, item.canonicalPersonId);
    }
  }
  identityPlanFingerprint = fingerprint;
}
const mentions=compact ? extraction.surfaces.flatMap(row=>row[4].map(mention=>[row[0],mention[0]])) :
  extraction.mentions.map(row=>[local(row.person),local(row.unit.id)]);
const byPerson=Map.groupBy(mentions,entry=>entry[0]);
const chunks=extraction.run?.chunks??[];
const names=Map.groupBy(people.filter(person=>person.zh?.trim()),person=>person.zh.trim().normalize('NFC'));
const evidenceUnits=new Set();
const groups=[];
const claimOnlyPeople = new Map(people.filter(person => !byPerson.has(person.id)).map(person =>
  [person.id, {id:person.id, en:person.en, zh:person.zh, dateHints:person.dateHints, claims:[]}]));
const kinshipBuckets = new Map();
const peopleById = new Map(people.map(person => [person.id, person]));
const normalizedChinese = value => typeof value === 'string' ? value.normalize('NFC').trim() : '';
function recordKinshipLead(key, description, owner, claim, relatedPerson) {
  if (!identityPlanFingerprint || !claimOnlyPeople.has(owner)) return;
  if (claim.unitIds.some(id => !byId.has(id))) throw new Error('Unknown source unit for claim-only kinship lead');
  const bucket = kinshipBuckets.get(key) ?? { ...description, sources: [] };
  bucket.sources.push({ localId: owner, canonicalPersonId: canonicalByLocal.get(owner), unitIds: claim.unitIds,
    ...(claim.id ? { claimId: claim.id } : { nameIndex: claim.nameIndex }),
    ...(relatedPerson ? { relatedPerson, relatedCanonicalId: canonicalByLocal.get(relatedPerson) } : {}) });
  kinshipBuckets.set(key, bucket);
}
if (claimOnlyPeople.size) {
  for (const [index, row] of extraction.claims.entries()) {
    const claim = compact
      ? {id:`claim-${index+1}`,subject:row[0],predicate:row[1],value:row[2],evidence:row[4]}
      : row;
    const subject = local(claim.subject);
    const relative = claim.predicate === 'family-relationship' && claim.value?.personId
      ? claim.value.personId.replace(`${book}:${chapter}:`,'')
      : null;
    const owners = [...new Set([subject, relative])].filter(id => claimOnlyPeople.has(id));
    if (!owners.length) continue;
    const witnesses = claim.evidence.map(id => {
      const unitId = local(id);
      if (!byId.has(unitId) || (id.includes(':') && id !== `${book}:${chapter}:${unitId}`)) {
        throw new Error(`Nonlocal or unknown source unit ${id} for claim-only person`);
      }
      evidenceUnits.add(unitId);
      return unitId;
    });
    const entry = {id:claim.id, subject, predicate:claim.predicate, unitIds:witnesses,
      ...(relative ? {relatedPerson:relative, relation:claim.value.relation} : {}),
      ...(hasDateBearingChronology(claim.value) ? {dateBearing:true} : {})};
    for (const id of owners) claimOnlyPeople.get(id).claims.push(entry);
    if (claim.predicate === 'name' && claim.value?.kind === 'descriptive-kinship') {
      const label = normalizedChinese(claim.value.zh);
      if ([...label].length >= 3) recordKinshipLead('label:' + label, { kind: 'shared-kinship-label', label }, subject, entry);
    }
    if (relative && claim.value?.relation === 'parent-of' && claim.value.parentage === 'biological' &&
        claim.value.subjectRole === 'father') {
      const childName = normalizedChinese(peopleById.get(relative)?.zh);
      if (childName) recordKinshipLead('father:' + childName, { kind: 'fathers-of-children-with-the-same-name', childName },
        subject, entry, relative);
    }
  }
}
for (const [name,records] of names) {
  if (records.length<2) continue;
  const members=records.map(({id,zh,en})=>{
    const person={id,zh,en};
    const mentionIds=[...new Set((byPerson.get(person.id)??[]).map(row=>row[1]))];
    for (const id of mentionIds) if (!byId.has(id)) throw new Error('Unknown source unit '+id);
    mentionIds.sort((a,b)=>byId.get(a).index-byId.get(b).index);
    const samples=[...new Set([...mentionIds.slice(0,2),...mentionIds.slice(-1)])];
    for (const id of samples) evidenceUnits.add(id);
    const recordedChunks=[...new Set(mentionIds.map(id=>{
      const {index}=byId.get(id);
      return chunks.find(chunk=>index>=chunk.startOrder&&index<chunk.endOrderExclusive)?.chunkId;
    }).filter(Boolean))];
    return {...person,mentionIds,samples,recordedChunks};
  });
  if (!identityPlanFingerprint) {
    groups.push({name,members});
    continue;
  }
  const membership = members.map(({id}) => {
    if (!canonicalByLocal.has(id)) throw new Error(`Identity plan omits shortlisted member ${id}`);
    return {localId:id,canonicalPersonId:canonicalByLocal.get(id)};
  });
  const needsMembershipReview = new Set(membership.map(member => member.canonicalPersonId)).size > 1;
  groups.push({name,members,membership,needsMembershipReview});
}
if (identityPlanFingerprint && compact && claimOnlyPeople.size) {
  for (const person of extraction.people) {
    const owner = person[0];
    if (!claimOnlyPeople.has(owner)) continue;
    for (const [index, [name, , evidence]] of (person[5] ?? []).entries()) {
      if (name.kind !== 'descriptive-kinship') continue;
      const label = normalizedChinese(name.zh);
      if ([...label].length < 3) continue;
      const unitIds = evidence.map(id => {
        if (id.includes(':') && id !== `${book}:${chapter}:${local(id)}`) throw new Error('Nonlocal claim-only name evidence');
        return local(id);
      });
      recordKinshipLead('label:' + label, {kind: 'shared-kinship-label', label}, owner, {nameIndex: index + 1, unitIds});
    }
  }
}
const claimOnlyKinshipLeads = [...kinshipBuckets.values()].flatMap(bucket => {
  const members = [...new Set(bucket.sources.map(source => source.localId))];
  if (members.length < 2) return [];
  if (members.some(id => !canonicalByLocal.has(id))) throw new Error('Identity plan omits a claim-only kinship lead member');
  if (new Set(members.map(id => canonicalByLocal.get(id))).size < 2) return [];
  for (const source of bucket.sources) for (const unitId of source.unitIds) evidenceUnits.add(unitId);
  return [{ ...bucket, localPeople: members }];
});

console.log(JSON.stringify({
  schemaVersion:1,kind:'within-chapter-identity-triage',scope:{book,chapter},revision,
  sourceHash:peopleDigest(source),extractionHash:peopleDigest(extraction),sourceUnitCount:units.length,
  ...(identityPlanFingerprint ? {
    identityPlanFingerprint,
    groupsWithSeparateCanonicals:groups.filter(group => group.needsMembershipReview).length,
  } : {}),
  ...(claimOnlyKinshipLeads.length ? {
    claimOnlyKinshipLeads,
    claimOnlyKinshipInstruction:'Check the exact named child, paternal relationship and each source passage. Confirm that the labels and named children refer to the same people before proposing any membership change.',
  } : {}),
  ...(claimOnlyPeople.size ? {
    claimOnlyPeople:[...claimOnlyPeople.values()],
    claimOnlyInstruction:'Check whether each cited unit supports this specific person, kinship direction and any date. A generation gap or a nearby date does not establish an identified relative or their activity.',
  } : {}),
  groups,sources:units.filter(unit=>evidenceUnits.has(unit.id)).map(({id,zh,literal,en})=>({
    id,zh,literal,idiomatic:en,sourceHash:sha256(zh),
  })),
  instruction:'Use the exact source to check actual recurrence and genuine namesakes. Same spelling, title, or recorded chunk does not decide identity. Read the full chapter, preserve reviewed uncertainty, and route approved membership changes through native validation.',
},null,2));
