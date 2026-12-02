import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {sha256} from '../../scripts/lib/people-content.mjs';
import {peopleDigest} from '../../scripts/lib/people-identity-seal.mjs';
import {loadProperNounMatcher} from '../../scripts/lib/people-candidates.mjs';
import {pinnedIdentityChapterContext} from '../../scripts/lib/people-pinned-identity-source.mjs';
import {readIdentityDossierStore} from '../../scripts/lib/people-identity-dossier-store.mjs';
import {planChapterIdentityReview,IDENTITY_REVIEW_LIMITS} from '../../scripts/lib/people-identity-dossiers.mjs';
import {identityArtifactHash} from '../../scripts/lib/people-identity-artifacts.mjs';
import {captureIdentityProofComponent,reconcileIdentityProofComposition,validateIdentityProofComposition} from '../../scripts/lib/people-identity-proof-composition.mjs';
import {assertIdentityUncertaintyPreserved} from '../../scripts/lib/people-identity-uncertainty.mjs';

const [prepared,registry,out]=process.argv.slice(2);
const root='research/people/checkpoints/qingshigao026-retained-owner-continuation-20261202/focused-three-case-review';
const raw=(dir,file)=>fs.readFileSync(path.join(dir,file));
const read=(dir,file)=>JSON.parse(raw(dir,file));
const dispatch=read(root,'provider-dispatch.json');
const capture=read(root,'provider-return-receipt.json');
const returned=raw(root,'provider-result.json');
assert.equal(sha256(returned),capture.rawResultSha256);
assert.equal(dispatch.phase,'sent');
assert.equal(capture.status,'finished');
assert.equal(capture.providerAgentId,dispatch.agentId);
assert.equal(capture.providerRunId,dispatch.runId);
assert.equal(capture.starterSha256,dispatch.starterSha256);
assert.equal(capture.promptSha256,dispatch.promptSha256);
assert.equal(capture.conditionalRevision,dispatch.conditionalRevision);
const rawResult=JSON.parse(returned);
assert.equal(capture.exactFinalResponseSha256,'sha256:62b21a5a005247b5a97316a4a131d3418e9ccaf1ec5e47f3469971e9cf24bbd6');
assert.equal(capture.exactFinalResponseSha256,sha256(Buffer.from(rawResult.response)));
const fenced=/^```json\r?\n([\s\S]*?)\r?\n```[\t \r\n]*$/u.exec(rawResult.response);
const response=JSON.parse(fenced ? fenced[1] : rawResult.response);
assert.equal(response.starterSha256,dispatch.starterSha256);
assert.equal(response.conditionalRevision,dispatch.conditionalRevision);
assert.deepEqual(response.evidenceRequests,[]);
assert.deepEqual(response.reports.map(row=>row.scope),dispatch.plans.map(row=>row.scope));
assert.equal(sha256(raw(root,'reviewer-starter.json')),'sha256:'+dispatch.starterSha256);

const prep=read(prepared,'receipt.json');
const matcher=loadProperNounMatcher();
const context=pinnedIdentityChapterContext(process.cwd(),dispatch.conditionalRevision);
const store=await readIdentityDossierStore(registry,new Map());
const sources=new Map();
const needed=localId=>{
 const [b,c]=localId.split(':');
 const key=b+':'+c;
 if(!sources.has(key))sources.set(key,context.load(b,c,{properNounMatcher:matcher,strictAliasDispositions:false}));
};
const summary=[];
try{
 assert.equal(store.provenance.revision,dispatch.conditionalRevision);
 for(const picked of prep.scopes){
  const [book,chapter]=picked.scope.split('/');
  const scope={book,chapter},folder=picked.scope.replace('/','-');
  const dir=path.join(prepared,folder);
  const packetBytes=raw(dir,'source-review-packet.json'),packet=JSON.parse(packetBytes);
  const preparation=read(dir,'preparation-receipt.json');
  const plan=packet.plan;
  const binding=dispatch.plans.find(row=>row.scope===picked.scope);
  assert.equal(binding.sourcePacketSha256,identityArtifactHash(packetBytes));
  assert.equal(binding.sourcePacketSha256,picked.sourcePacketSha256);
  assert.equal(binding.planFingerprint,plan.fingerprint);
  assert.equal(packet.registryProvenance.identityInputs,store.provenance.identityInputs);
  assert.deepEqual(planChapterIdentityReview(store,scope,context.inputs(book,chapter),IDENTITY_REVIEW_LIMITS),plan);
  assert(!packet.authorAgentIds.includes(dispatch.agentId),'Independent reviewer authored current source');
  const report=response.reports.find(row=>row.scope===picked.scope).report;
  assert.equal(report.reviewer.agentId,dispatch.agentId);
  assert.deepEqual(report.reviews.map(row=>row.caseId).sort(),[...binding.caseIds].sort());
  assert(report.reviews.every(row=>row.verdict==='approve'&&row.unresolvedIdentity===true),'A returned hold or certainty change blocks this candidate');
  const reportBytes=Buffer.from(JSON.stringify(report,null,2)+'\n');
  assert.equal(picked.transport.length,1,'Focused packet transport unexpectedly split');
  const [transport]=picked.transport;
  const transportBytes=raw(dir,transport.file);
  assert.equal(transport.sha256,identityArtifactHash(transportBytes));
  assert.equal(transport.bytes,transportBytes.length);
  const parsedTransport=JSON.parse(transportBytes);
  const partition=parsedTransport.kind==='bounded-dossier-source-review-part';
  const job={schemaVersion:1,kind:partition?'captured-independent-identity-review-part':'captured-independent-identity-review',
   scope,phase:'report-recorded',agentId:dispatch.agentId,runId:dispatch.runId,authorAgentIds:packet.authorAgentIds,
   sourcePacketSha256:binding.sourcePacketSha256,transportSha256:transport.sha256,reportSha256:identityArtifactHash(reportBytes)};
  const aggregate=partition?{schemaVersion:1,kind:'captured-independent-identity-review-parts',scope,phase:'report-recorded',
   sourcePacketSha256:binding.sourcePacketSha256,authorAgentIds:packet.authorAgentIds,parts:[job]}:null;
  const {component}=captureIdentityProofComponent(packetBytes,reportBytes,transportBytes,job,preparation.transportPolicy,aggregate);
  const old=packet.retainedIdentityProof;
  assert.deepEqual(old.plan,plan);
  const components=[...old.components,component];
  needed(book+':'+chapter+':p001');
  for(const entry of components)for(const dependency of entry.receipt.sourcePeople)needed(dependency.localId);
  const view={localPersonMap:store.localPersonMap,canonicalByKnownId:store.canonicalByKnownId};
  const replay=reconcileIdentityProofComposition(view,sources,plan,old.sourcePlans,components);
  assert.deepEqual(replay.remainingCaseIds,[]);
  assert.deepEqual(replay.held,[]);
  const proof={schemaVersion:1,kind:'chapter-identity-review-composition',scope,plan,sourcePlans:old.sourcePlans,components,selections:replay.selections};
  const certificate=validateIdentityProofComposition(view,sources,scope,proof,context.inputs(book,chapter));
  assertIdentityUncertaintyPreserved(contextOriginalProof(book,chapter),proof);
  assert.equal(certificate.retained.length,plan.cases.length);
  assert.equal(picked.retained+report.reviews.length,certificate.retained.length);
  const bytes=Buffer.from(JSON.stringify(proof,null,2)+'\n');
  fs.writeFileSync(path.join(out,folder+'-identity-review.json'),bytes,{flag:'wx'});
  fs.writeFileSync(path.join(out,folder+'-independent-review-report.json'),reportBytes,{flag:'wx'});
  summary.push({scope:picked.scope,reviewer:dispatch.agentId,run:dispatch.runId,newCases:binding.caseIds,retained:picked.retained,
   exactProviderReturn:capture.rawResultSha256,transport:job.transportSha256,authorAgentIds:job.authorAgentIds,plan:plan.fingerprint,
   total:certificate.retained.length,proofSha256:sha256(bytes),reportSha256:sha256(reportBytes),component:component.id});
 }
}finally{store.close();}
function contextOriginalProof(book,chapter){
 // These two historical published files are unchanged in the conditional candidate.
 return read('data/people/identity-reviews',book+'/'+chapter+'.json');
}
const receipt={schemaVersion:1,kind:'focused-three-case-native-approval',conditionalRevision:dispatch.conditionalRevision,
 providerAgentId:dispatch.agentId,providerRunId:dispatch.runId,starterSha256:dispatch.starterSha256,
 completeScopes:summary,productionAcceptedRegistryRevalidationRequired:true,canonicalWrites:0,published:false};
fs.writeFileSync(path.join(out,'receipt.json'),JSON.stringify(receipt,null,2)+'\n',{flag:'wx'});
console.log(JSON.stringify(receipt));
