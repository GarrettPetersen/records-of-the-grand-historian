import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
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
for(const [book,chapter] of [['chenshu','030'],['shiji','051']]){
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
 assert.equal(prior.kind,'chapter-identity-review-composition');
 const sourcePlans=identityCompositionSourcePlans(prior,plan);
 const components=[...prior.components,added];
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
 const row={scope,cases:plan.cases.length,eligible:result.eligible.size,
  remaining:result.remainingCaseIds,invalidated:result.invalidated,holds:result.held};
 if(result.remainingCaseIds.length===0){
  const proof={schemaVersion:1,kind:'chapter-identity-review-composition',scope,plan,sourcePlans,components,selections:result.selections};
  validateIdentityProofComposition(view,sourceChapters,scope,proof,plan.inputs);
  const bytes=Buffer.from(JSON.stringify(proof,null,2)+'\n');
  fs.writeFileSync(path.join(out,folder+'-identity-review.json'),bytes,{flag:'wx'});
  row.proofSha256=sha256(bytes);
 }
 checks.push(row);
}
const receipt={kind:'qingshigao026-collateral-reuse-check',checks,acceptedRegistryReplayRequired:true,
 remainingLegacyPublishedScopes:['hanshu/091','nanqishu/060','shiji/084','shiji/098','shiji/115'],
 grantsPublication:false,canonicalWrites:0};
fs.writeFileSync(path.join(out,'receipt.json'),JSON.stringify(receipt,null,2)+'\n',{flag:'wx'});
console.log(JSON.stringify(receipt));
if(checks.some(row=>row.remaining.length))process.exitCode=1;