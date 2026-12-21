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
 const sourcePlans=identityCompositionSourcePlans(old,plan), ordinalReplays=[...carried.values()];
 const bundle={...old,plan,sourcePlans,ordinalReplays,selections:[]};
 const sources=loadCurrentIdentityEvidence(bundle,own,matcher,cache);
 const reconciled=reconcileIdentityProofComposition(identityView,sources,plan,sourcePlans,old.components,ordinalReplays);
 assert.deepEqual(reconciled.remainingCaseIds,[],'Published proof has a native unresolved dependency');
 assert.deepEqual(reconciled.held,[],'Published proof retains a material hold');
 bundle.selections=reconciled.selections;
 const receipt=validateChapterIdentityBundle(identityView,sources,{book,chapter},bundle,inputs);
 return {bundle,receipt};
}
