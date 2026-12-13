import fs from 'node:fs';
import assert from 'node:assert/strict';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { loadValidatedPeopleChapter } from '../../scripts/lib/people-validated-chapter.mjs';
import { loadProperNounMatcher } from '../../scripts/lib/people-candidates.mjs';
import { chapterIdentityInputs } from '../../scripts/lib/people-chapter-identity.mjs';
import { identityCompositionSourcePlans, identityOrdinalReplayMembers, reconcileIdentityProofComposition } from '../../scripts/lib/people-identity-proof-composition.mjs';

const digest = bytes => 'sha256:' + createHash('sha256').update(bytes).digest('hex');
const git = (...args) => execFileSync('git',args,{maxBuffer:16*1024*1024});
const inputBytes = fs.readFileSync('.github/people-preflight/bei-original-ordinal-replay-inputs.json');
const input = JSON.parse(inputBytes);
assert.equal(git('rev-parse','HEAD').toString().trim(),process.env.GITHUB_SHA);
assert.equal(git('rev-parse','HEAD^').toString().trim(),input.candidate);
assert.equal(git('rev-parse',input.candidate+'^').toString().trim(),input.master);
assert.equal(git('diff','--name-only',input.candidate,'HEAD','--','data','scripts').length,0);
assert.equal(input.publicationApproval,false);
assert.equal(input.cases.length,10);

const matcher=loadProperNounMatcher(), cache=new Map();
const load=scope=>{
 if (!cache.has(scope)) {
  cache.set(scope,loadValidatedPeopleChapter(...scope.split(':'),{properNounMatcher:matcher,strictAliasDispositions:false}));
 }
 return cache.get(scope);
};
const results=[];
for (const frame of input.cases) {
 try {
  const {scope,plan,accepted,combinedOrdinalReplay,newDossierAdapters,oldOrdinalReplay}=frame;
  assert.equal(accepted.plan,plan.fingerprint);
  assert.equal(accepted.registryRevision,input.candidate);
  assert.equal(accepted.sourceParent,input.master);
  assert.equal(scope,plan.scope.book+'/'+plan.scope.chapter);
  assert.deepEqual(chapterIdentityInputs(plan.scope.book,plan.scope.chapter),plan.inputs);
  const publishedBytes=git('show',input.master+':data/people/identity-reviews/'+scope+'.json');
  assert.equal(digest(publishedBytes),frame.publishedProofSha256);
  const published=JSON.parse(publishedBytes);
  assert.deepEqual(published.ordinalReplays.find(r=>r.caseId===oldOrdinalReplay.caseId),oldOrdinalReplay);
  const original=published.components.find(c=>c.id===oldOrdinalReplay.componentId);
  assert.equal(original.sourcePlanFingerprint,frame.originalSourcePlan);
  assert.equal(original.receipt.reportSha256,frame.rawOriginalReviewSha256);
  assert(newDossierAdapters.every(n=>oldOrdinalReplay.adapters.every(o=>o.localId!==n.localId)));
  assert.deepEqual(combinedOrdinalReplay,{...oldOrdinalReplay,adapters:[...oldOrdinalReplay.adapters,...newDossierAdapters]});
  const sourcePlans=identityCompositionSourcePlans(published,plan);
  const view={localPersonMap:new Map(Object.entries(accepted.localPersonMap)),canonicalByKnownId:new Map(Object.entries(accepted.canonicalByKnownId))};
  const memberIds=identityOrdinalReplayMembers(plan,[combinedOrdinalReplay]);
  const ids=[...memberIds,...published.components.flatMap(c=>c.receipt.sourcePeople.map(r=>r.localId))];
  const needed=new Set([scope.replace('/',':'),...ids.map(id=>id.split(':').slice(0,2).join(':'))]);
  const sources=new Map([...needed].map(scope=>[scope,load(scope)]));
  // Certify this adapter alone so an unrelated stale companion case is not credited.
  const result=reconcileIdentityProofComposition(view,sources,plan,sourcePlans,published.components,[combinedOrdinalReplay]);
  const selected=result.eligible.get(combinedOrdinalReplay.caseId);
  assert.equal(selected?.componentId,original.id);
  assert.equal(selected.sourceReview.reportSha256,original.receipt.reportSha256);
  const allAdapters=published.ordinalReplays.map(r=>r.caseId===combinedOrdinalReplay.caseId?combinedOrdinalReplay:r);
  results.push({scope,passed:true,planFingerprint:plan.fingerprint,caseId:combinedOrdinalReplay.caseId,sourcePlan:original.sourcePlanFingerprint,
    componentId:original.id,rawOriginalReviewSha256:original.receipt.reportSha256,selectedOriginalReview:selected.sourceReview,
    mergedOrdinalReplay:combinedOrdinalReplay,allOriginalAdaptersPreserved:allAdapters,memberCount:memberIds.size});
 } catch(error) {
  results.push({scope:frame.scope,passed:false,error:error.message});
 }
}
const receipt={candidate:input.candidate,master:input.master,hostedCommit:process.env.GITHUB_SHA,inputSha256:digest(inputBytes),referenceArtifact:input.referenceArtifact,
 checkedOriginalReviewComponents:results.length,loadedScopes:cache.size,results,publicationApproval:false};
fs.writeFileSync(path.join(process.env.RUNNER_TEMP,'original-to-candidate-bei-ordinal-replay.json'),JSON.stringify(receipt,null,2)+'\n',{flag:'wx'});
console.log(JSON.stringify({passed:results.filter(r=>r.passed).length,checked:results.length,loadedScopes:cache.size}));
