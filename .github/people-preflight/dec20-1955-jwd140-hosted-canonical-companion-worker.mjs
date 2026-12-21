import fs from 'node:fs';
import {peopleDigest} from '../../scripts/lib/people-identity-seal.mjs';
import assert from 'node:assert/strict';
import {buildChapterIdentityReviewPacket} from '../../scripts/prepare-people-chapter-identity.mjs';
import {loadCurrentIdentityEvidence} from '../../scripts/lib/people-identity-evidence.mjs';
import {identityCompositionSourcePlans,reconcileIdentityProofComposition} from '../../scripts/lib/people-identity-proof-composition.mjs';
import {validateChapterIdentityBundle} from '../../scripts/lib/people-chapter-identity.mjs';

export async function rebindHostedCompanion({book,chapter,registry,old,own,matcher,cache,identityView,inputs,adapters}){
 assert(old.kind==='chapter-identity-review-composition'&&adapters.length>0);
 const {plan:fresh}=await buildChapterIdentityReviewPacket({book,chapter,registry,transportMaxBytes:512*1024});
 assert.deepEqual(fresh.inputs,inputs);
 assert.deepEqual(old.plan.inputs,inputs);
 const requested=new Set(adapters.map(row=>row.caseId));
 assert.equal(requested.size,adapters.length);
 const freshCases=new Map(fresh.cases.map(row=>[row.id,row]));
 const {fingerprint,...previousPlan}=old.plan;
 assert.equal(fingerprint,peopleDigest(previousPlan));
 assert.deepEqual(fresh.cases.map(row=>row.id).sort(),old.plan.cases.map(row=>row.id).sort());
 const cases=old.plan.cases.map(row=>requested.has(row.id)?freshCases.get(row.id):row);
 const body={...previousPlan,cases};
 const plan={...body,fingerprint:peopleDigest(body)};
 const carried=new Map((old.ordinalReplays??[]).map(row=>[row.caseId,row]));
 for(const row of adapters){
  assert.equal(carried.get(row.caseId)?.componentId,row.componentId);
  assert.equal(old.plan.cases.find(item=>item.id===row.caseId)?.dossierVersion,row.originalDossierVersion);
  assert.equal(plan.cases.find(item=>item.id===row.caseId)?.dossierVersion,row.projectedDossierVersion);
  carried.set(row.caseId,{caseId:row.caseId,componentId:row.componentId,adapters:row.adapters});
 }
 const sourcePlans=identityCompositionSourcePlans(old,plan);
 const components=[...old.components];
 if(book==='beiqishu'&&chapter==='050'){
  const capture=JSON.parse(fs.readFileSync('.github/people-preflight/dec20-1955-jwd140-hosted-canonical-approved-continuity.json'));
  const current=plan.cases.find(row=>row.id===capture.caseId);
  const captured=capture.plan.cases.find(row=>row.id===capture.caseId);
  assert.deepEqual(current,captured);
  assert.equal(capture.component.sourcePlanFingerprint,capture.plan.fingerprint);
  assert.deepEqual(capture.component.receipt.reviewedCaseIds,[capture.caseId]);
  if(capture.plan.fingerprint!==plan.fingerprint&&!sourcePlans.some(p=>p.fingerprint===capture.plan.fingerprint))sourcePlans.push(capture.plan);
  assert(carried.delete(capture.caseId));
  components.push(capture.component);
 }
 const ordinalReplays=[...carried.values()];
 const bundle={...old,plan,sourcePlans,components,ordinalReplays,selections:[]};
 const sources=loadCurrentIdentityEvidence(bundle,own,matcher,cache);
 const reconciled=reconcileIdentityProofComposition(identityView,sources,plan,sourcePlans,components,ordinalReplays);
 assert.deepEqual(reconciled.remainingCaseIds,[],'Published proof has a native unresolved dependency');
 assert.deepEqual(reconciled.held,[],'Published proof retains a material hold');
 bundle.selections=reconciled.selections;
 const receipt=validateChapterIdentityBundle(identityView,sources,{book,chapter},bundle,inputs);
 return {bundle,receipt};
}
