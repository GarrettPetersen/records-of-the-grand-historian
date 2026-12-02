import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import {peopleDigest} from '../../scripts/lib/people-identity-seal.mjs';

const archivePath='research/people/checkpoints/qingshigao026-retained-owner-continuation-20261202/legacy-proof-archive-locators.json';
const archived=JSON.parse(execFileSync('gh',['api','-H','Accept: application/vnd.github.raw+json',
  'repos/'+process.env.GITHUB_REPOSITORY+'/contents/'+archivePath+'?ref=3ebaa75c918cdb2e1d377f5eafda3097f4a57612']));
const archiveRaw=(row,file)=>execFileSync('gh',['api','-H','Accept: application/vnd.github.raw+json',
  'repos/'+process.env.GITHUB_REPOSITORY+'/contents/'+row.archiveDirectory+'/'+file+'?ref='+row.archiveCommit],
  {maxBuffer:4*1024*1024,timeout:30000});
const historicalRoot=process.argv[3];
assert(path.isAbsolute(historicalRoot));
const expectedResidual = new Map([
  ['hanshu/091',['sha256:45272733d84b901669b85937872166ed7f7ed82619e67e5d0a7aacab502b9948']],
  ['shiji/084',['sha256:2d46aa780c4249766feebddfaed026f46c0c5686050561c955acb7445006ba96',
    'sha256:96819d82e961ae0c67334c810e66e8fdcf3705c8c9be6523e9bad2d6606231cf']],
]);
const scopeNames=[...expectedResidual.keys()];


function admittedHistorical(book,chapter,old) {
  const scope={book,chapter};
  const key=book+'-'+chapter;
  const row=archived.rows.find(record=>record.scope===book+'/'+chapter);
  assert(row);
  assert.equal(old.kind,'chapter-identity-review');
  assert.equal(sha256(raw('data/people/identity-reviews/'+book+'/'+chapter+'.json')),row.originalNativeProofSha256);
  assert.equal(old.receipt.actualReviewerAgentId,row.originalReviewer);
  if (row.scope==='shiji/084') {
    const componentPath='research/people/checkpoints/people-glossary-supervisor/recovered-identity-review-components/shiji-084.json';
    const exact=archiveRaw({archiveDirectory:path.dirname(componentPath),
      archiveCommit:'75104880f266b06728fb6f8622af82b0fef5e9c4'},path.basename(componentPath));
    assert.equal(sha256(exact),'sha256:a4777da77036e810d1ec4914c134bfd31b114c1e14b855f588e5280a07061274');
    const {sourcePlan,component}=JSON.parse(exact);
    assert.equal(component.id,'sha256:86ebb64576ff2ee092cddd8f9498d6eb28362a7dc6a0c790a3b642d97febe2ef');
    assert.deepEqual(sourcePlan,old.plan);
    assert.equal(component.receipt.actualReviewerAgentId,row.originalReviewer);
    assert.equal(component.receipt.runId,row.actualRun);
    assert.equal(component.receipt.sourcePacketSha256,'23fea89f137e19e97a60447cb00b073ba5b7456ba993667b3f4bc74cfc67c5e9');
    assert.equal(sha256(Buffer.from(component.reportText)),row.exactReportArtifacts[0].sha256);
    assert.equal(peopleDigest(JSON.parse(component.reportText)),old.receipt.reportFingerprint);
    return {sourcePlan,components:[component]};
  }
  const original=raw(path.join(historicalRoot,key,'source-review-packet.json'));
  const packet=JSON.parse(original);
  const prep=JSON.parse(archiveRaw(row,'preparation-receipt.json'));
  assert.deepEqual(packet.plan,old.plan);
  assert.equal(identityArtifactHash(original),prep.sourcePacketSha256);
  const priorParts=old.receipt.reviewParts;
  if (priorParts) {
    assert.equal(priorParts.length,row.exactReportArtifacts.length);
    assert.equal(prep.reviewParts.length,priorParts.length);
    const aggregate={schemaVersion:1,kind:'captured-independent-identity-review-parts',scope,
      phase:'report-recorded',authorAgentIds:old.receipt.authorAgentIds,sourcePacketSha256:prep.sourcePacketSha256,
      parts:priorParts};
    const oldRows=new Map(old.report.reviews.map(review=>[review.caseId,review]));
    const components=priorParts.map(part=>{
      const reportEntry=row.exactReportArtifacts.find(entry=>entry.sha256==='sha256:'+part.reportSha256);
      const transportEntry=prep.reviewParts.find(entry=>entry.sha256===part.transportSha256);
      assert(reportEntry&&transportEntry);
      assert.equal(part.agentId,row.originalReviewer);
      assert.equal(part.runId,row.actualRun);
      assert.equal(part.packetSha256,prep.sourcePacketSha256);
      assert.deepEqual(part.caseIds,transportEntry.caseIds);
      const report=archiveRaw(row,reportEntry.file);
      const transport=archiveRaw(row,transportEntry.file);
      assert.equal(report.length,reportEntry.bytes);
      assert.equal(transport.length,transportEntry.bytes);
      assert.equal(peopleDigest(part.caseIds.map(id=>oldRows.get(id))),part.reviewsFingerprint);
      for(const review of JSON.parse(report).reviews)assert.deepEqual(review,oldRows.get(review.caseId));
      return captureIdentityProofComponent(original,report,transport,{
        schemaVersion:1,kind:'captured-independent-identity-review-part',scope,phase:'report-recorded',
        agentId:part.agentId,runId:part.runId,authorAgentIds:old.receipt.authorAgentIds,
        sourcePacketSha256:part.packetSha256,reportSha256:part.reportSha256,transportSha256:part.transportSha256,
      },prep.transportPolicy,aggregate).component;
    });
    return {sourcePlan:packet.plan,components};
  }
  assert.equal(row.exactReportArtifacts.length,1);
  const transport=archiveRaw(row,'transport-packet.json');
  assert.equal(identityArtifactHash(transport),prep.transportSha256);
  const [reportEntry]=row.exactReportArtifacts;
  const report=archiveRaw(row,reportEntry.file);
  assert.equal(sha256(report),reportEntry.sha256);
  assert.equal(report.length,reportEntry.bytes);
  assert.equal(peopleDigest(JSON.parse(report)),old.receipt.reportFingerprint);
  const {sourcePlan,component}=captureIdentityProofComponent(original,report,transport,{
    schemaVersion:1,kind:'captured-independent-identity-review',scope,phase:'report-recorded',
    agentId:row.originalReviewer,runId:row.actualRun,authorAgentIds:old.receipt.authorAgentIds,
    sourcePacketSha256:prep.sourcePacketSha256,reportSha256:identityArtifactHash(report),transportSha256:prep.transportSha256,
  },prep.transportPolicy);
  return {sourcePlan,components:[component]};
}

import {sha256} from '../../scripts/lib/people-content.mjs';
import {loadProperNounMatcher} from '../../scripts/lib/people-candidates.mjs';
import {pinnedIdentityChapterContext} from '../../scripts/lib/people-pinned-identity-source.mjs';
import {buildPeopleExtractionPacket} from '../../scripts/build-people-extraction-packet.mjs';
import {validateCompactPeopleExtraction} from '../../scripts/validate-people-extraction.mjs';
import {peopleForExtraction} from '../../scripts/lib/people-validated-chapter.mjs';
import {captureIdentityProofComponent,identityCompositionSourcePlans,reconcileIdentityProofComposition,validateIdentityProofComposition} from '../../scripts/lib/people-identity-proof-composition.mjs';
import {identityArtifactHash} from '../../scripts/lib/people-identity-artifacts.mjs';

assert(process.env.GITHUB_ACTIONS==='true'&&process.env.RUNNER_ENVIRONMENT==='github-hosted');
const out=process.argv[2];assert(path.isAbsolute(out));
const root='research/people/checkpoints/qingshigao026-retained-owner-continuation-20261202';
const raw=file=>fs.readFileSync(file), read=file=>JSON.parse(raw(file));
const draft=root+'/reviewed-native-draft',final=read(draft+'/receipt.json');
assert.equal(sha256(raw(draft+'/receipt.json')),'sha256:b22f0da040ecfab3f8de151ae64387cb3a6fa27909f0f3fc0ab7cd60840d262e');
assert.equal(final.requiresAcceptedMembershipReplay,true);
const auth=read(root+'/independent-review-return-capture.json');
assert.equal(auth.actualRunId,'run-4dfc69f4-83d6-403a-ade3-6c2a2a1574b5');
const rawIndex=raw(root+'/reviewer-return/review-index.json');
assert.equal(sha256(rawIndex),auth.indexSha256);
const index=JSON.parse(rawIndex);
const matcher=loadProperNounMatcher();
const context=pinnedIdentityChapterContext(process.cwd(),'6a192c37f4b89256aa861310000bde6013590154');
const qPacket=buildPeopleExtractionPacket('qingshigao','026',{chapterData:read(draft+'/source.json'),properNounMatcher:matcher});
const qExtraction=validateCompactPeopleExtraction(read(draft+'/extraction.json'),qPacket,{strictAliasDispositions:true}).normalized;
const common=new Map([['qingshigao:026',{packet:qPacket,extraction:qExtraction,localPeople:peopleForExtraction(qExtraction)}]]);
const readSource=(book,chapter)=>{
 const key=book+':'+chapter;
 if(!common.has(key))common.set(key,context.load(book,chapter,{properNounMatcher:matcher,strictAliasDispositions:false}));
 return common.get(key);
};
fs.mkdirSync(out);
const checks=[];
for(const [book,chapter] of scopeNames.map(scope=>scope.split('/'))){
 const scope={book,chapter},folder=book+'-'+chapter;
 const dir=root+'/native-review-evidence/'+folder, packetBytes=raw(dir+'/source-review-packet.json'),packet=JSON.parse(packetBytes);
 const plan=packet.plan;assert.equal(packet.reviewCaseIds.length,1);
 const transportBytes=raw(dir+'/transport-packet.json');
 const reportPath='identity/'+folder+'/identity-report.json';
 const returned=raw(root+'/reviewer-return/'+reportPath);
 assert.equal(sha256(returned),index.artifacts.identity.find(r=>r.path===reportPath).sha256);
 const prep=read(dir+'/preparation-receipt.json');
 const added=captureIdentityProofComponent(packetBytes,returned,transportBytes,{
  schemaVersion:1,kind:'captured-independent-identity-review',scope,phase:'report-recorded',
  agentId:auth.actualReviewerAgentId,runId:auth.actualRunId,authorAgentIds:packet.authorAgentIds,
  sourcePacketSha256:prep.sourcePacketSha256,reportSha256:identityArtifactHash(returned),transportSha256:identityArtifactHash(transportBytes)
 },prep.transportPolicy).component;
 const prior=read('data/people/identity-reviews/'+book+'/'+chapter+'.json');
 const historical=admittedHistorical(book,chapter,prior);
 const sourcePlans=[historical.sourcePlan];
 const components=[...historical.components,added];
 const sourceChapters=new Map([[book+':'+chapter,readSource(book,chapter)]]);
 for(const component of components)for(const person of component.receipt.sourcePeople){
  const [b,c]=person.localId.split(':');sourceChapters.set(b+':'+c,readSource(b,c));
 }
 const localPersonMap=new Map(),canonicalByKnownId=new Map();
 for(const item of plan.cases){
  canonicalByKnownId.set(item.canonicalPersonId,item.canonicalPersonId);
  for(const id of item.canonicalMembership.protectedLocalPeople){
   assert(!localPersonMap.has(id)||localPersonMap.get(id)===item.canonicalPersonId);
   localPersonMap.set(id,item.canonicalPersonId);
  }
 }
 const view={localPersonMap,canonicalByKnownId};
 const result=reconcileIdentityProofComposition(view,sourceChapters,plan,sourcePlans,components);
 const row={scope,historicalRunId:historical.components[0].receipt.runId,cases:plan.cases.length,eligible:result.eligible.size,
  remaining:result.remainingCaseIds,invalidated:result.invalidated,holds:result.held};
 assert.deepEqual([...result.remainingCaseIds].sort(),[...expectedResidual.get(book+'/'+chapter)].sort());
 assert.equal(result.held.length,0);
 const proof={schemaVersion:1,kind:'chapter-identity-review-composition',scope,plan,sourcePlans,components,selections:result.selections};
 const bytes=Buffer.from(JSON.stringify(proof,null,2)+'\n');
 fs.writeFileSync(path.join(out,folder+'-identity-review.json'),bytes,{flag:'wx'});
 row.retainedCompositionSha256=sha256(bytes);
 checks.push(row);
}
const receipt={kind:'qingshigao026-collateral-reuse-check',checks,acceptedRegistryReplayRequired:true,
 remainingLegacyPublishedScopes:[],
 grantsPublication:false,canonicalWrites:0};
fs.writeFileSync(path.join(out,'receipt.json'),JSON.stringify(receipt,null,2)+'\n',{flag:'wx'});
console.log(JSON.stringify(receipt));


const acceptedRegistry=process.argv[4];
assert(path.isAbsolute(acceptedRegistry));
const {buildChapterIdentityReviewPacket,writePreparedIdentityReviewArtifacts}=await import('../../scripts/prepare-people-chapter-identity.mjs');
const reviewDirectory=process.argv[5];
assert(path.isAbsolute(reviewDirectory));
fs.mkdirSync(reviewDirectory);
const reviewCases=[];
for(const [key,expected] of expectedResidual){
 const [book,chapter]=key.split('/');
 const folder=book+'-'+chapter;
 const prepared=await buildChapterIdentityReviewPacket({book,chapter,registry:acceptedRegistry,sourceRevision:process.env.GITHUB_SHA,
   retainedComposition:path.join(out,folder+'-identity-review.json')});
 console.log(JSON.stringify({scope:key,currentRemaining:prepared.packet?.reviewCaseIds??[],currentPlan:prepared.receipt.planFingerprint}));
 assert(prepared.packet,'Existing evidence covers this scope; do not commission a repeat review.');
 assert.deepEqual([...prepared.packet.reviewCaseIds].sort(),[...expected].sort());
 assert.equal(prepared.receipt.retainedHoldCases,0);
 const cases=prepared.plan.cases.filter(item=>expected.includes(item.id));
 assert(cases.every(item=>item.proposal.unresolvedIdentity),'Focused review must preserve bounded uncertainty');
 writePreparedIdentityReviewArtifacts(path.join(reviewDirectory,folder),prepared);
 const selected=prepared.reviewParts.length?prepared.reviewParts.flatMap(part=>part.reviewCases):prepared.transport.reviewCases;
 assert.deepEqual(selected.map(item=>item.caseId).sort(),[...expected].sort());
 reviewCases.push({scope:key,retained:prepared.receipt.reusedCases,caseIds:expected,planFingerprint:prepared.plan.fingerprint,
   sourcePacketSha256:prepared.receipt.sourcePacketSha256,sourceRevision:process.env.GITHUB_SHA,
   transport:prepared.receipt.reviewParts??[{file:'transport-packet.json',sha256:prepared.receipt.transportSha256,bytes:prepared.receipt.transportBytes}]});
}
const preparedReceipt={schemaVersion:1,kind:'focused-dossier-review-preparation',exactConditionalBase:'0214cec8b6793644e4fca09a1f29ad2eb311c139',
  exactQingshigaoNativeDraft:'daac784e8cbdba4050d4b45d1d1c2c58db75cf87',scopes:reviewCases,grantsApproval:false,grantsPublication:false};
fs.writeFileSync(path.join(reviewDirectory,'receipt.json'),JSON.stringify(preparedReceipt,null,2)+'\n',{flag:'wx'});
console.log(JSON.stringify(preparedReceipt));
