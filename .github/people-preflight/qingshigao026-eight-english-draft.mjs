import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {contentUnits,sha256} from '../../scripts/lib/people-content.mjs';
import {applyTranslationRepairs} from '../../scripts/lib/people-translation-repairs.mjs';
import {buildCompactInput} from '../../scripts/lib/people-compact.mjs';
import {buildPeopleExtractionPacket} from '../../scripts/build-people-extraction-packet.mjs';
import {loadProperNounMatcher} from '../../scripts/lib/people-candidates.mjs';
import {validateCompactPeopleExtraction} from '../../scripts/validate-people-extraction.mjs';
import {prepareEnglishDateTransition} from '../../scripts/prepare-people-english-date-transition.mjs';
import {prepareChapterEditorialHistory} from '../../scripts/lib/people-chapter-editorial-preparation.mjs';
import * as editorial from '../../scripts/lib/people-editorial-decisions.mjs';
import {peopleForExtraction} from '../../scripts/lib/people-validated-chapter.mjs';
import {semanticIdentitySourceFingerprint} from '../../scripts/lib/people-identity-semantic-source.mjs';
import {memberContract} from '../../scripts/lib/people-identity-dossiers.mjs';
import {localNameKeys} from '../../scripts/lib/people-resolution.mjs';
import {peopleDigest} from '../../scripts/lib/people-identity-seal.mjs';

assert(process.env.GITHUB_ACTIONS==='true'&&process.env.RUNNER_ENVIRONMENT==='github-hosted');
const out=process.argv[2];
assert(path.isAbsolute(out));
const scope='qingshigao/026',book='qingshigao',chapter='026';
const q='research/people/checkpoints/qingshigao026-retained-owner-continuation-20261202';
const evidence=q+'/english-coverage-evidence',raw=file=>fs.readFileSync(file),read=file=>JSON.parse(raw(file));
const capture=read(q+'/english-owner-capture.json');
assert.equal(capture.actualRunId,'run-7b2a234f-57a8-4551-a773-434ab1630a1a');
assert.equal(capture.outputCommit,'ab3289bfd2dd63646bf2482231dc5d59a3df7eb8');
assert.equal(capture.evidenceCommit,'39c1319ded079d5991071dfce6e54af5a8d5a9cf');
assert.equal(capture.counts.fieldsReviewed,821);
assert.equal(capture.counts.repairProposed,8);
assert.equal(sha256(raw(capture.indexPath)),capture.indexSha256);
assert.equal(sha256(raw(capture.repairsPath)),capture.repairsSha256);
const capturedRepairs=read(capture.repairsPath);
assert.equal(capturedRepairs.ownerAgentId,capture.actor);
assert.equal(capturedRepairs.repairs.length,8);
assert.equal(sha256(raw(evidence+'/manifest.json')),capture.manifestSha256);
const oldCoverage=read(evidence+'/manifest.json'),beforeSource=read('data/'+scope+'.json');
const beforeExtraction=read(evidence+'/editorial-bound-extraction.json');
const beforeReportBytes=raw(evidence+'/reference-and-extraction-bound-date-report.json');
const oldDate=read(evidence+'/native-chronology-replay.json');
assert.equal(sha256(beforeReportBytes),oldDate.correctedDateReport.sha256);
assert.equal(sha256(raw(evidence+'/editorial-bound-extraction.json')),oldDate.correctedExtraction.sha256);
const priorEditorial=read(q+'/reviewer-return/editorial-decision.json');
assert.equal(editorial.editorialReviews(priorEditorial).length,2);

const oldUnits=new Map(contentUnits(beforeSource).map(unit=>[unit.id,unit]));
const repairs=capturedRepairs.repairs.map((r,i)=>{
  const {id,kind,blockIndex,collection,itemIndex,zh}=oldUnits.get(r.unitId);
  assert.equal(r.book,book);assert.equal(r.chapter,chapter);
  assert(zh.includes(r.sourceQuote),'Missing exact owner Chinese quote '+r.unitId);
  assert(typeof r.reason==='string'&&r.reason.length>=20&&r.reason.length<=500);
  assert(['literal','idiomatic'].includes(r.field));
  return{book,chapter,unitId:id,unit:{id,kind,blockIndex,collection,itemIndex},id:'qingshigao:026:r'+String(i+8).padStart(4,'0'),
    field:r.field,before:r.exactBefore,after:r.exactAfter,reason:r.reason,confidence:'high',status:'proposed'};
});
const applied=applyTranslationRepairs(beforeSource,repairs);
assert.deepEqual([...applied.changedUnits].sort(),['s0050','s0051','s0052','s0064']);
const matcher=loadProperNounMatcher();
const packetBefore=buildPeopleExtractionPacket(book,chapter,{chapterData:beforeSource,properNounMatcher:matcher});
const packetAfter=buildPeopleExtractionPacket(book,chapter,{chapterData:applied.chapter,properNounMatcher:matcher});
const options={strictAliasDispositions:true};
const oldExpanded=validateCompactPeopleExtraction(beforeExtraction,packetBefore,options).normalized;
editorial.validateAppliedEditorialDecisions(priorEditorial,oldExpanded);
const candidate={...beforeExtraction,input:buildCompactInput(packetAfter),
 translationRepairs:[...beforeExtraction.translationRepairs,...repairs.map(r=>[r.unit.id,r.field,r.before,r.after,r.reason,r.confidence,'applied'])]};
assert.equal(candidate.translationRepairs.length,15);
const newExpanded=validateCompactPeopleExtraction(candidate,packetAfter,options).normalized;
const prevPeople=peopleForExtraction(oldExpanded),nextPeople=peopleForExtraction(newExpanded);
assert.equal(nextPeople.size,16);
assert.deepEqual([...nextPeople.keys()],[...prevPeople.keys()]);
for(const [id,before] of prevPeople){
 const after=nextPeople.get(id);
 assert.equal(semanticIdentitySourceFingerprint(after,packetAfter),semanticIdentitySourceFingerprint(before,packetBefore),id+' semantic source');
 assert.equal(peopleDigest(memberContract(after,localNameKeys(after))),peopleDigest(memberContract(before,localNameKeys(before))),id+' member contract');
}
const transition=prepareEnglishDateTransition({book,chapter,beforeSource,beforeExtraction,beforeReportBytes,
  source:applied.chapter,candidate,repairs});
const prepared=prepareChapterEditorialHistory({extraction:newExpanded,canonical:priorEditorial,current:priorEditorial,native:editorial});
assert.deepEqual(prepared.pendingRepairIds,repairs.map(r=>r.id));

fs.mkdirSync(out);
function write(file,data){
 const bytes=Buffer.from(JSON.stringify(data,null,2)+'\n');
 fs.writeFileSync(path.join(out,file),bytes,{flag:'wx'});
 return{file,sha256:sha256(bytes),bytes:bytes.length};
}
const pins={source:write('source.json',applied.chapter),extraction:write('extraction-draft.json',candidate),
 editorial:write('native-editorial-review-seed.json',prepared.document),dateTransition:write('native-date-transition.json',transition)};
const units=new Map(contentUnits(applied.chapter).map(unit=>[unit.id,unit]));
const pages=oldCoverage.pages.map(p=>{
 const bytes=raw(evidence+'/'+p.file);
 assert.equal(sha256(bytes),p.sha256);
 const old=JSON.parse(bytes);
 const rows=old.units.map(r=>{
   const u=units.get(r.id);assert.equal(u.zh,r.zh);
   for(const field of ['idiomatic','literal']){
     if(!r.requiredFields.includes(field))assert.equal(r[field],field==='idiomatic'?u.en:u.literal,'A prior approved field changed');
   }
   return{...r,idiomatic:u.en,literal:u.literal};
 });
 const info=write(p.file,{scope,sourceSha256:pins.source.sha256,page:old.page,units:rows});
 assert(info.bytes<=14500);
 return{...p,...info};
});
assert.equal(pages.reduce((n,p)=>n+p.fieldsToReview,0),821);
const manifest={kind:'qingshigao026-final-english-review-preflight',scope,owner:capture.actor,ownerRun:capture.actualRunId,
 ownerOutputCommit:capture.outputCommit,ownerRepairsSha256:capture.repairsSha256,sourceUnits:414,requiredFields:821,
 priorEnglishApprovalsPreserved:7,pendingRepairIds:prepared.pendingRepairIds,chronology:{itemIds:transition.checkItemIds,personIds:transition.checkPersonIds},
 unchangedSemanticIdentityPeople:16,canonicalMembershipRebindRequired:true,pins,pages,grantsApproval:false,canonicalWrites:0};
write('manifest.json',manifest);
console.log(JSON.stringify({scope,repairs:repairs.length,sourceUnits:414,requiredFields:821,chronology:manifest.chronology,unchangedSemanticIdentityPeople:16}));
