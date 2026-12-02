import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {sha256} from '../../scripts/lib/people-content.mjs';
import {buildDateAuditPacket,dateAuditReferencesCurrent,validateNewDateAuditReport} from '../../scripts/lib/people-date-audit.mjs';
import {validateCompactPeopleExtraction} from '../../scripts/validate-people-extraction.mjs';
import * as editorial from '../../scripts/lib/people-editorial-decisions.mjs';
import {bindChapterRepairReasonMetadata} from '../../scripts/lib/people-chapter-native-inputs.mjs';
import {pinnedIdentityChapterContext} from '../../scripts/lib/people-pinned-identity-source.mjs';
import {loadProperNounMatcher} from '../../scripts/lib/people-candidates.mjs';
import {identityArtifactHash} from '../../scripts/lib/people-identity-artifacts.mjs';
import {captureIdentityProofComponent,reconcileIdentityProofComposition} from '../../scripts/lib/people-identity-proof-composition.mjs';

assert(process.env.GITHUB_ACTIONS==='true' && process.env.RUNNER_ENVIRONMENT==='github-hosted');
const PASS_CANDIDATE='6a192c37f4b89256aa861310000bde6013590154';
const ACTUAL_RUN='run-4dfc69f4-83d6-403a-ade3-6c2a2a1574b5';
const ACTUAL_REVIEWER='bc-d87b091d-c936-494f-9db1-5efd7458ca08';
const OWNER='bc-5782b067-a4f3-49a7-936b-07d6064d1de5';
const q='research/people/checkpoints/qingshigao026-retained-owner-continuation-20261202';
const ret=q+'/reviewer-return', known=q+'/native-review-evidence';
const raw=loc=>fs.readFileSync(loc),json=loc=>JSON.parse(raw(loc));
const capture=json(q+'/independent-review-return-capture.json');
const indexBytes=raw(ret+'/review-index.json'),index=JSON.parse(indexBytes);
const manifestBytes=raw(known+'/manifest.json'),manifest=JSON.parse(manifestBytes);
assert.equal(capture.actualRunId,ACTUAL_RUN);
assert.equal(capture.actualReviewerAgentId,ACTUAL_REVIEWER);
assert.equal(capture.indexSha256,sha256(indexBytes));
assert.equal(capture.reportedHistoricalRunId,index.runId);
assert.equal(capture.exactCandidateCommit,PASS_CANDIDATE);
assert.equal(index.exactCandidateCommit,PASS_CANDIDATE);
assert.equal(manifest.exactCandidate,PASS_CANDIDATE);
assert.equal(index.inputEvidenceManifestSha256,sha256(manifestBytes));
assert.equal(index.reviewer.agentId,ACTUAL_REVIEWER);
const artifacts=Object.values(index.artifacts).flat();
assert.equal(artifacts.length,12);
for(const f of artifacts){
  assert.equal(f.path,path.posix.normalize(f.path));
  assert(!f.path.startsWith('/')&&!f.path.startsWith('../')&&!f.path.includes('/../'));
  const bytes=raw(ret+'/'+f.path);
  assert.equal(f.sha256,sha256(bytes),f.path+' hash');
  assert.equal(f.bytes,bytes.length,f.path+' byte length');
}

const context=pinnedIdentityChapterContext(process.cwd(),PASS_CANDIDATE);
const matcher=loadProperNounMatcher(), cached=new Map();
function source(book, chapter){
  const key=book+':'+chapter;
  if(!cached.has(key))cached.set(key,context.load(book,chapter,{properNounMatcher:matcher,strictAliasDispositions:false}));
  return cached.get(key);
}
const checks=[];
function check(label, work) {
  try{checks.push({label,ok:true,...work()});}
  catch(error){checks.push({label,ok:false,error:error.message,details:error.errors??null});}
}
check('editorial',()=>{
  const reviewed=json(ret+'/'+index.artifacts.editorialDecision.path);
  const original=json('data/people/editorial-decisions/qingshigao/026.json');
  const history=editorial.editorialReviews(original);
  assert.deepEqual(editorial.editorialReviews(reviewed).slice(0,history.length),history);
  editorial.validateEditorialDecisionDocument(reviewed);
  const own=source('qingshigao','026');
  const result=bindChapterRepairReasonMetadata(own.raw,reviewed,{priorRepairCount:6,canonicalReviewCount:history.length,
    actualReviewerAgentId:ACTUAL_REVIEWER,authorAgentIds:[OWNER,...manifest.records
      .filter(r=>r.folder==='qingshigao-026').flatMap(r=>json(known+'/'+r.folder+'/source-review-packet.json').authorAgentIds)],native:editorial});
  const normalized=validateCompactPeopleExtraction(result.candidate,own.packet,{strictAliasDispositions:true}).normalized;
  editorial.validateAppliedEditorialDecisions(reviewed,normalized);
  const nativeDate=buildDateAuditPacket('qingshigao','026'),boundDate=buildDateAuditPacket('qingshigao','026',{extraction:result.candidate});
  const backward={...boundDate,extractionHash:nativeDate.extractionHash};
  assert.deepEqual(backward,nativeDate);
  return{retainedRepairs:6,currentRepairs:result.candidate.translationRepairs.length,reasonFieldsBound:result.changes.length,
    nativeDatePayloadUnchanged:true,boundExtractionHash:boundDate.extractionHash};
});
check('chronology',()=>{
  const report=json(ret+'/'+index.artifacts.dateAuditReport.path),packet=json(known+'/native-date-packet.json');
  assert.equal(report.reviewer.agentId,ACTUAL_REVIEWER);
  assert.equal(report.status,'audited');
  assert.deepEqual(buildDateAuditPacket('qingshigao','026'),packet);
  validateNewDateAuditReport(report,packet);
  if(!dateAuditReferencesCurrent(report)){
    const refs=report.references.map(r=>{
      assert.equal(r.book,'qingshigao');assert.equal(r.chapter,'026');
      const unit=packet.units.find(row=>row.id===r.unit);
      assert(unit?.zh.includes(r.quote),'Reviewer reference quote must match the pinned source');
      return {unit:r.unit,quote:r.quote,reportedHash:r.sourceHash,expectedWholeUnitHash:sha256(unit.zh)};
    });
    const error=new Error('Returned reference pin differs from the exact cited source unit');
    error.errors=refs;
    throw error;
  }
  return{items:report.itemChecks.length,people:report.personChecks.length,units:report.reviewedUnits.length};
});
for(const record of manifest.records) {
  check('identity '+record.folder,()=>{
    const dir=known+'/'+record.folder;
    const packetBytes=raw(dir+'/source-review-packet.json'), packet=JSON.parse(packetBytes);
    const {scope,plan}=packet, receipt=json(dir+'/preparation-receipt.json');
    assert.equal(record.sourcePacketSha256,identityArtifactHash(packetBytes));
    assert.equal(plan.fingerprint,record.planFingerprint);
    assert.deepEqual(packet.reviewCaseIds,record.reviewCaseIds);
    assert(!packet.authorAgentIds.includes(ACTUAL_REVIEWER));

    const files=receipt.reviewParts?.map(spec=>({transport:spec.file,report:spec.file.replace('transport-','identity-report-')}))
      ?? [{transport:'transport-packet.json',report:'identity-report.json'}];
    const inputs=files.map(spec=>{
      const transportBytes=raw(dir+'/'+spec.transport);
      const reportPath='identity/'+record.folder+'/'+spec.report;
      assert(index.artifacts.identity.some(item=>item.path===reportPath));
      const rawReportBytes=raw(ret+'/'+reportPath);
      const envelope=JSON.parse(rawReportBytes);
      let report=envelope, reportBytes=rawReportBytes;
      if(receipt.reviewParts){
        const {transportPart,transportSha256,...native}=envelope;
        assert.equal(transportPart,spec.transport);
        assert.equal(transportSha256,sha256(transportBytes));
        report=native;
        reportBytes=Buffer.from(JSON.stringify(report,null,2)+'\n');
      }
      assert.equal(report.reviewer.agentId,ACTUAL_REVIEWER);
      const job={schemaVersion:1,scope,phase:'report-recorded',agentId:ACTUAL_REVIEWER,
        runId:ACTUAL_RUN,authorAgentIds:packet.authorAgentIds,sourcePacketSha256:receipt.sourcePacketSha256,
        reportSha256:identityArtifactHash(reportBytes),transportSha256:identityArtifactHash(transportBytes),
        kind:receipt.reviewParts?'captured-independent-identity-review-part':'captured-independent-identity-review'};
      return{job,reportBytes,transportBytes,report,rawReportSha256:sha256(rawReportBytes),nativeReportSha256:sha256(reportBytes)};
    });
    const aggregate=receipt.reviewParts?{schemaVersion:1,scope,phase:'report-recorded',
      kind:'captured-independent-identity-review-parts',authorAgentIds:packet.authorAgentIds,
      sourcePacketSha256:receipt.sourcePacketSha256,parts:inputs.map(i=>i.job)}:null;
    const components=inputs.map(i=>captureIdentityProofComponent(packetBytes,i.reportBytes,i.transportBytes,i.job,receipt.transportPolicy,aggregate).component);
    const sourceChapters=new Map([[scope.book+':'+scope.chapter,source(scope.book,scope.chapter)]]);
    for(const component of components)for(const person of component.receipt.sourcePeople){
      const [b,c]=person.localId.split(':');
      sourceChapters.set(b+':'+c,source(b,c));
    }
    const localPersonMap=new Map(),canonicalByKnownId=new Map();
    for(const c of plan.cases){
      canonicalByKnownId.set(c.canonicalPersonId,c.canonicalPersonId);
      for(const id of c.canonicalMembership.protectedLocalPeople){
        assert(!localPersonMap.has(id)||localPersonMap.get(id)===c.canonicalPersonId);
        localPersonMap.set(id,c.canonicalPersonId);
      }
    }
    const result=reconcileIdentityProofComposition({localPersonMap,canonicalByKnownId},sourceChapters,plan,[],components);
    assert.deepEqual(result.invalidated,[]);
    assert.deepEqual(result.held,[]);
    assert.deepEqual([...result.eligible.keys()].sort(),record.reviewCaseIds.slice().sort());
    return{cases:result.eligible.size,components:components.length,retainedUnreviewedInThisRun:result.remainingCaseIds.length,transportAdaptations:inputs.filter(i=>i.rawReportSha256!==i.nativeReportSha256).map(({rawReportSha256,nativeReportSha256})=>({rawReportSha256,nativeReportSha256}))};
  });
}
const report={scope:'qingshigao/026',exactCandidate:PASS_CANDIDATE,actualRunId:ACTUAL_RUN,indexSha256:capture.indexSha256,
  artifactHashesVerified:artifacts.length,checks,grantsApproval:false,canonicalWrites:0};
fs.writeFileSync(process.argv[2],JSON.stringify(report,null,2)+'\n',{flag:'wx'});
console.log(JSON.stringify(report,null,2));
if(checks.some(row=>!row.ok))process.exitCode=1;
