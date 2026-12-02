import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {sha256} from '../../scripts/lib/people-content.mjs';
import {loadProperNounMatcher} from '../../scripts/lib/people-candidates.mjs';
import {pinnedIdentityChapterContext} from '../../scripts/lib/people-pinned-identity-source.mjs';
import {buildDateAuditPacket,dateAuditReferencesCurrent,validateNewDateAuditReport} from '../../scripts/lib/people-date-audit.mjs';
import {bindChapterRepairReasonMetadata} from '../../scripts/lib/people-chapter-native-inputs.mjs';
import * as editorial from '../../scripts/lib/people-editorial-decisions.mjs';
import {validateCompactPeopleExtraction} from '../../scripts/validate-people-extraction.mjs';

assert(process.env.GITHUB_ACTIONS==='true'&&process.env.RUNNER_ENVIRONMENT==='github-hosted');
const out=process.argv[2],candidate='6a192c37f4b89256aa861310000bde6013590154';
assert(path.isAbsolute(out));
const scope='qingshigao/026', actor='bc-d87b091d-c936-494f-9db1-5efd7458ca08';
const q='research/people/checkpoints/qingshigao026-retained-owner-continuation-20261202';
const raw=file=>fs.readFileSync(file);
const read=file=>JSON.parse(raw(file));
const digest=file=>sha256(raw(file));
const closurePath=q+'/coverage-reference-capture.json';
assert.equal(digest(closurePath),'sha256:660e9cf3a6ff494dce5ce817e142ae4b308cc0a8152d7f6b5fe085aa4dd91116');
const closure=read(closurePath), reference=closure.reviewedReference;
assert.equal(closure.actor,actor);
assert.equal(closure.actualRunId,'run-5b15c8ed-71ea-4164-a425-6032eb392ae0');
assert.equal(closure.sourceCandidate,candidate);
assert.equal(reference.decision,'approve');
assert.equal(reference.unit,'s0001');
assert.equal(closure.remainingBilingualFields,821);

const ret=q+'/reviewer-return',index=read(ret+'/review-index.json');
const dateFile=ret+'/'+index.artifacts.dateAuditReport.path, editorialFile=ret+'/'+index.artifacts.editorialDecision.path;
assert.equal(digest(dateFile),index.artifacts.dateAuditReport.sha256);
assert.equal(digest(editorialFile),index.artifacts.editorialDecision.sha256);
const report=read(dateFile), reviewed=read(editorialFile), datePacket=buildDateAuditPacket('qingshigao','026');
assert.equal(report.reviewer.agentId,actor);
assert.deepEqual(datePacket,read(q+'/native-review-evidence/native-date-packet.json'));
validateNewDateAuditReport(report,datePacket);
const unit=datePacket.units.find(u=>u.id===reference.unit);
assert(unit.zh.includes(reference.quote));
assert.equal(sha256(unit.zh),reference.afterSourceHash);
assert.equal(report.references.length,1);
const beforeRef=report.references[0];
assert.equal(beforeRef.unit,reference.unit);
assert.equal(beforeRef.book,'qingshigao');
assert.equal(beforeRef.chapter,'026');
assert.equal(beforeRef.quote,reference.quote);
assert.equal(beforeRef.sourceHash,reference.beforeSourceHash);

const context=pinnedIdentityChapterContext(process.cwd(),candidate);
const matcher=loadProperNounMatcher();
const own=context.load('qingshigao','026',{properNounMatcher:matcher,strictAliasDispositions:true});
const history=editorial.editorialReviews(read('data/people/editorial-decisions/'+scope+'.json'));
const actual=editorial.editorialReviews(reviewed);
assert.deepEqual(actual.slice(0,history.length),history);
const authors=read(q+'/native-review-evidence/qingshigao-026/source-review-packet.json').authorAgentIds;
const reason=bindChapterRepairReasonMetadata(own.raw,reviewed,{priorRepairCount:6,canonicalReviewCount:history.length,
  actualReviewerAgentId:actor,authorAgentIds:authors,native:editorial});
assert.deepEqual(reason.changes.map(r=>r.repairId),['qingshigao:026:r0007']);
const normalized=validateCompactPeopleExtraction(reason.candidate,own.packet,{strictAliasDispositions:true}).normalized;
editorial.validateAppliedEditorialDecisions(reviewed,normalized);
const bound=buildDateAuditPacket('qingshigao','026',{extraction:reason.candidate});
assert.deepEqual({...bound,extractionHash:datePacket.extractionHash},datePacket);
const rebind={...report,extractionHash:bound.extractionHash,references:[{...beforeRef,sourceHash:reference.afterSourceHash}]};
validateNewDateAuditReport(rebind,bound);
assert(dateAuditReferencesCurrent(rebind));

const covered=new Map();
for(const review of actual)for(const decision of review.decisions){
  assert(['accept','revise'].includes(decision.decision));
  const proposal=review.proposals.find(p=>p.id===decision.repairId);
  assert(proposal);
  if(!covered.has(proposal.unit.id))covered.set(proposal.unit.id,new Set());
  covered.get(proposal.unit.id).add(proposal.field);
}
const fields=['literal','idiomatic'];
assert.equal(covered.size,5);
assert.equal([...covered.values()].filter(s=>s.has('literal')).length,3);
assert.equal([...covered.values()].filter(s=>s.has('idiomatic')).length,4);
const rows=datePacket.units.map((u,i)=>({position:i+1,id:u.id,zh:u.zh,literal:u.literal,idiomatic:u.en,
  requiredFields:fields.filter(field=>!covered.get(u.id)?.has(field))}));
assert.equal(rows.length,414);
assert.equal(rows.reduce((n,r)=>n+r.requiredFields.length,0),821);
for(const row of rows)assert(row.zh&&row.literal&&row.idiomatic);

fs.mkdirSync(out);
const write=(file,doc)=>{
 const bytes=Buffer.from(JSON.stringify(doc,null,2)+'\n');
 fs.writeFileSync(path.join(out,file),bytes,{flag:'wx'});
 return{file,sha256:sha256(bytes),bytes:bytes.length};
};
const pageRecords=[];
let page=[];
const makePage=rows=>({scope,exactCandidate:candidate,page:pageRecords.length+1,units:rows});
function sealPage(){
 if(!page.length)return;
 const data=makePage(page),file='source-page-'+String(data.page).padStart(2,'0')+'.json';
 const ref=write(file,data);
 assert(ref.bytes<=14000,'Source page exceeds the review retrieval bound');
 pageRecords.push({...ref,from:page[0].position,through:page.at(-1).position,
   unitCount:page.length,fieldsToReview:page.reduce((n,r)=>n+r.requiredFields.length,0)});
 page=[];
}
for(const row of rows){
 const next=[...page,row];
 if(page.length && Buffer.byteLength(JSON.stringify(makePage(next),null,2)+'\n')>14000)sealPage();
 page.push(row);
}
sealPage();
assert.equal(pageRecords.reduce((n,r)=>n+r.unitCount,0),414);
assert.equal(pageRecords.reduce((n,r)=>n+r.fieldsToReview,0),821);
const boundExtraction=write('editorial-bound-extraction.json',reason.candidate);
const pairedReport=write('reference-and-extraction-bound-date-report.json',rebind);
const nativeReceipt=write('native-chronology-replay.json',{scope,actor,actualReferenceRun:closure.actualRunId,
 authoritativeReviewerReturn:closure.priorActualRunId,
 originalReportSha256:digest(dateFile),correctedDateReport:pairedReport,correctedExtraction:boundExtraction,
 oldInternalReferenceHash:reference.beforeSourceHash,newInternalReferenceHash:reference.afterSourceHash,
 candidateDateExtractionHash:bound.extractionHash,items:44,people:16,sourceUnits:414,
 reviewerReasonChanges:reason.changes,rawDocumentsPreserved:true,dataQualified:false,published:false});
assert.equal(bound.extractionHash,'sha256:5f840f4cd100c37f58f39a2069ab880b12d20ffc3e95a595ec1ca739fd28af8a');
const manifest={scope,exactCandidate:candidate,kind:'source-ordered-english-review-evidence',unchangedChineseUnits:414,
 nativeDatePacketSha256:digest(q+'/native-review-evidence/native-date-packet.json'),approvedFields:{literal:3,idiomatic:4},
 reviewFields:{literal:411,idiomatic:410},pages:pageRecords,chronologyReceipt:nativeReceipt,
 remainingEnglishReviewRequired:true,grantsPublication:false};
write('manifest.json',manifest);
console.log(JSON.stringify({scope,pages:pageRecords.length,maxPageBytes:Math.max(...pageRecords.map(p=>p.bytes)),remainingEnglishFields:821,
  dateItems:44,datePeople:16,dataQualified:false,published:false}));
