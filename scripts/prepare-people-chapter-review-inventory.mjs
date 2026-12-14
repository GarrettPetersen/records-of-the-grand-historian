#!/usr/bin/env node
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {parseArgs} from 'node:util';
import {digest,ownerDirectory} from './lib/people-chapter-owner.mjs';
import {writeJsonAtomic} from './lib/people-content.mjs';
import {peopleLookup} from './lib/people-lookup-client.mjs';
import {chapterIdentityCheckFields} from './lib/people-chapter-identity-draft.mjs';
import {inspectLocalDisk} from './check-local-disk.mjs';

const {values: options}=parseArgs({options:{job:{type:'string'},check:{type:'boolean'}}});
const root=process.cwd();
const guard=inspectLocalDisk(root);
assert.equal(guard.errors.length,0,guard.errors.join('; '));
const dir=ownerDirectory(root,options.job);
const read=file=>fs.readFileSync(path.join(dir,file+'.json'));
const initial=read('job'),sourceBytes=read('source'),extractionBytes=read('extraction');
const job=JSON.parse(initial),source=JSON.parse(sourceBytes),candidate=JSON.parse(extractionBytes);
const {book,chapter}=job;
assert(['ready-for-review','reviewing'].includes(job.status),'Prepare inventory only at an idle independent review boundary');
assert.equal(job.coveredUnits.length,job.unitIds.length,'Owner coverage is incomplete');
const validation=JSON.parse(read('native-validation'));
assert(validation.passed&&validation.sourceSha256===digest(sourceBytes)&&validation.extractionSha256===digest(extractionBytes),'Draft lacks current native validation');
for(const pin of job.nativeSeals)assert.equal(digest(fs.readFileSync(path.join(job.nativeRoot,pin.file))),pin.sha256,'Pinned runtime changed at '+pin.file);
const native=file=>import(pathToFileURL(path.join(job.nativeRoot,file)).href);
const {sha256}=await native('scripts/lib/people-content.mjs');
const {combinedDatePacket}=await native('scripts/lib/people-combined-curation-review.mjs');
const {buildPeopleExtractionPacket}=await native('scripts/build-people-extraction-packet.mjs');
const {validateCompactPeopleExtraction}=await native('scripts/validate-people-extraction.mjs');
const {loadProperNounMatcher}=await native('scripts/lib/people-candidates.mjs');
const scope=book+'/'+chapter;
const packet=buildPeopleExtractionPacket(book,chapter,{chapterData:source,properNounMatcher:loadProperNounMatcher()});
const expanded=validateCompactPeopleExtraction(candidate,packet,{strictAliasDispositions:true}).normalized;
const dates=combinedDatePacket(book,chapter,source,candidate);
const groupByUnit=new Map(packet.units.map(({id,zh,en,literal})=>[id,{source:{id,zh,en,literal},...Object.fromEntries(chapterIdentityCheckFields.map(field=>[field,[]]))}]));
const forUnit=id=>{const group=groupByUnit.get(id);assert(group,'Missing source unit '+id);return group;};
const mentionsByUnit=new Map();
const mentionsByCandidate=new Map();
const evidenceByPerson=new Map();
const append=(map,id,row)=>{if(!map.has(id))map.set(id,[]);map.get(id).push(row);};
const shortId=id=>id.split(':').at(-1);
for(const row of expanded.mentions){
 append(mentionsByUnit,row.unit.id,row);
 for(const ref of row.candidateRefs)append(mentionsByCandidate,ref,row);
 append(evidenceByPerson,shortId(row.person),row.unit.id);
 forUnit(row.unit.id).mentionChecks.push({id:row.id,personId:shortId(row.person),unit:row.unit.id,kind:row.kind,spans:row.spans,candidateRefs:row.candidateRefs});
}
for(const [id,{source:unit,unitChecks}] of groupByUnit)unitChecks.push({id,sourceHash:sha256(unit.zh),englishHash:sha256(unit.en),literalHash:sha256(unit.literal),mentions:(mentionsByUnit.get(id)??[]).map(row=>row.id)});
for(const [i,row] of candidate.people.entries()){
 const [id,names,,,,nameClaims,roles]=row;
 const ownClaims=candidate.claims.filter(c=>c[0]===id);
 const evidence=[...(evidenceByPerson.get(id)??[]),...nameClaims.flatMap(c=>c[2]),...roles.flatMap(c=>c[2]),...ownClaims.flatMap(c=>c[4])];
 const personGroup=forUnit(evidence[0]);
 personGroup.personChecks.push({id,names,routing:{
  localMember:[book,chapter,id].join(':'),
  evidenceUnits:[...new Set(evidence)].sort(),
 }});
 for(const [j,claim] of nameClaims.entries()){
  forUnit(claim[2][0]).nameClaimChecks.push({id:'name-'+id+'-'+(j+1),path:'/people/'+i+'/5/'+j,personId:id,claim});
 }
}
for(const [i,row] of candidate.claims.entries()){
 const [subject,predicate,value,certainty,evidence]=row;
 if(predicate==='family-relationship')forUnit(evidence[0]).familyRelationshipChecks.push({id:'claim-'+(i+1),subject,value,certainty});
}
const dispositions=new Map(expanded.candidateDispositions.map(row=>[row.candidate,row]));
for(const row of packet.preflight.candidates){
 const {id,unit,language,exact,occurrence,startCodePoint,endCodePoint}=row;
 const linked=mentionsByCandidate.get(id)??[];
 forUnit(unit).candidateChecks.push({id,unit,language,exact,occurrence,startCodePoint,endCodePoint,
  mentionIds:linked.map(m=>m.id),personalOwners:[...new Set(linked.map(m=>shortId(m.person)))],disposition:dispositions.get(id)??null});
}
const groups=[...groupByUnit.values()], pages=groups.map(unit=>[unit]);
const counts=Object.fromEntries(chapterIdentityCheckFields.map(field=>{
 const rows=groups.flatMap(unit=>unit[field]);
 assert.equal(new Set(rows.map(row=>row.id)).size,rows.length,field);
 return [field,rows.length];
}));
assert.equal(counts.unitChecks,packet.units.length);
assert.equal(counts.personChecks,candidate.people.length);
assert.equal(counts.nameClaimChecks,candidate.people.reduce((sum,row)=>sum+row[5].length,0));
assert.equal(counts.familyRelationshipChecks,candidate.claims.filter(row=>row[1]==='family-relationship').length);
assert.equal(counts.mentionChecks,expanded.mentions.length);
assert.equal(counts.candidateChecks,packet.preflight.candidates.length);

const lookup=await peopleLookup('/v1/manifest',{...process.env,PEOPLE_LOOKUP_URL:'https://24histories-people-lookup.garrett-m-petersen.workers.dev'});
assert.equal('snapshots/'+lookup.generation,job.lookupGeneration,'Chapter lookup must use the pinned dossier generation');
const index=groups.map((group,page)=>({unit:group.source.id,page,counts:Object.fromEntries(chapterIdentityCheckFields.map(field=>[field,group[field].length]))}));
const inventory={
 kind:'scope-limited-source-grouped-native-identity-inventory',scope,sourceHash:dates.sourceHash,extractionHash:dates.extractionHash,
 lookupGeneration:job.lookupGeneration,counts,index,pages,approvalGranted:false,
 recording:{
  coverage:'Record your bilingual review for each inspected unit as a reviewer unitChecks judgment. chapter_coverage is owner-only. Reading units does not record a judgment.',
  action:'chapter_identity_append',
  arguments:{revision:'current job revision',inventory:'this sealed artifact ID from chapter_manifest',field:chapterIdentityCheckFields,expectedLength:'current length of that draft array',judgments:'1–32 records with id, verdict (supported, incorrect, or research-blocked), source-specific reason, and verbatim Chinese evidence [{unit,quote}]'},
  lookup:'Use people_search and people_dossier against the pinned generation. Local checks and lookup hits do not grant final canonical certification. Use the exact native date, editorial and input-seal contracts, and call chapter_finish after recording results or concrete holds.'
 }
};
const bytes=Buffer.from(JSON.stringify(inventory,null,2)+'\n');
const inventorySha256=digest(bytes);
const id='current-review-inventory-'+inventorySha256.slice(7,23);
const target=path.join(dir,id+'.json');
const entry={id,file:path.relative(root,target),bytes:bytes.length,sha256:inventorySha256,use:'chapter-only-source-grouped-current-native-skeletons-not-approval'};
const currentReviewBytes=read('identity-review'),review=JSON.parse(currentReviewBytes);
const initialize=chapterIdentityCheckFields.filter(field=>!Object.hasOwn(review,field));
for(const field of chapterIdentityCheckFields){
 if(!Object.hasOwn(review,field))continue;
 assert(Array.isArray(review[field]),'Invalid existing review array '+field);
}
assert.deepEqual(read('job'),initial,'Job advanced during preflight');
assert.deepEqual(read('source'),sourceBytes,'Chapter source advanced during preflight');
assert.deepEqual(read('extraction'),extractionBytes,'Extraction advanced during preflight');
assert.deepEqual(read('identity-review'),currentReviewBytes,'Reviewer draft advanced during preflight');
if(!options.check){
 if(fs.existsSync(target))assert.deepEqual(fs.readFileSync(target),bytes,'Existing immutable inventory differs');
 else fs.writeFileSync(target,bytes,{flag:'wx',mode:0o600});
 if(initialize.length){
  for(const field of initialize)review[field]=[];
  writeJsonAtomic(path.join(dir,'identity-review.json'),review);
 }
 const item={id,kind:'native-identity-inventory-and-reviewer-recording-contract'};
 if(!job.artifacts.some(pin=>pin.id===id))job.artifacts.push(entry);
 job.reviewPacketArtifacts=[...(job.reviewPacketArtifacts??[]).filter(pin=>pin.kind!==item.kind),item];
 writeJsonAtomic(path.join(dir,'job.json'),job);
}
console.log(JSON.stringify({scope,id,lookupGeneration:job.lookupGeneration,inventorySha256,counts,initialize,check:!!options.check,approvalGranted:false}));
