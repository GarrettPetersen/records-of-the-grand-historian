import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {pinnedIdentityChapterContext} from './lib/people-pinned-identity-source.mjs';
import {reconcileIdentityProofComposition,validateIdentityProofComposition} from './lib/people-identity-proof-composition.mjs';

const [, , folder, scope, out]=process.argv;
const read=(folder,filename)=>JSON.parse(fs.readFileSync(path.join(folder,filename)));
const candidate=read('scripts','people-companion-ordinal-proof-candidates.json');
const continuity=read(folder,'continuity.json');
assert.equal(candidate.revision,continuity.revision);
assert.equal(candidate.sourceParent,continuity.sourceParent);
assert.equal(candidate.grantsReviewReuse,false);
const spec=candidate.rows.find(row=>row.scope===scope);
const branch=scope.replace('/','-');
const accepted=read(folder,branch+'/accepted-scope-view.json'), plan=read(folder,branch+'/plan.json');
assert.equal(plan.fingerprint,spec.plan);
assert.equal(accepted.registryRevision,candidate.revision);
assert.equal(accepted.plan,spec.plan);
const previous=pinnedIdentityChapterContext(process.cwd(),candidate.sourceParent);
const current=pinnedIdentityChapterContext(process.cwd(),candidate.revision);
const prior=previous.snapshot.json('data/people/identity-reviews/'+scope+'.json');
assert(Array.isArray(prior.components));
const {components}=prior;
const sourcePlans=[prior.plan,...prior.sourcePlans].filter((row,i,rows)=>row.fingerprint!==plan.fingerprint&&rows.findIndex(p=>p.fingerprint===row.fingerprint)===i);
const view={...accepted,localPersonMap:new Map(Object.entries(accepted.localPersonMap)),canonicalByKnownId:new Map(Object.entries(accepted.canonicalByKnownId))};
const needed=new Set(components.flatMap(c=>c.receipt.sourcePeople.map(p=>p.localId)));
for(const c of plan.cases)for(const id of c.canonicalMembership.protectedLocalPeople)needed.add(id);
const sources=new Map();
for(const key of new Set([...needed].map(id=>id.split(':').slice(0,2).join(':'))))sources.set(key,current.load(...key.split(':'),{strictAliasDispositions:false}));
const assess=rows=>reconcileIdentityProofComposition(view,sources,plan,sourcePlans,components,rows);
const baseline=assess([]);
const selectable=new Set(baseline.remainingCaseIds);
const allowed=[...spec.oldReplayControls,...spec.candidates].filter(row=>selectable.has(row.caseId));
const admitted=[],rejected=[];
assert.equal(new Set(allowed.map(row=>row.caseId)).size, allowed.length, 'Duplicate replay case');
function verifyBatch(batch) {
  if (!batch.length) return;
  try {
    const result=assess(batch);
    for (const row of batch) assert.equal(result.eligible.get(row.caseId)?.componentId,row.componentId);
    admitted.push(...batch);
  } catch (error) {
    if (batch.length === 1) {
      const [row]=batch;
      rejected.push({caseId:row.caseId,componentId:row.componentId,reason:error.message});
      return;
    }
    const middle=Math.floor(batch.length/2);
    verifyBatch(batch.slice(0,middle));
    verifyBatch(batch.slice(middle));
  }
}
verifyBatch(allowed);
const final=assess(admitted), validated=final.remainingCaseIds.length===0&&final.held.length===0;
if(validated){
 const bundle={...prior,plan,sourcePlans,components,ordinalReplays:admitted,selections:final.selections};
 validateIdentityProofComposition(view,sources,plan.scope,bundle,plan.inputs);
}
const receipt={scope,revision:candidate.revision,sourceParent:candidate.sourceParent,plan:plan.fingerprint,
 caseCount:plan.cases.length,retained:final.eligible.size,remaining:final.remainingCaseIds,held:final.held,
 validated,ordinalReplays:admitted,rejected,selections:final.selections,grantsPublication:false};
fs.writeFileSync(path.join(out,branch+'.json'),JSON.stringify(receipt,null,2)+'\n',{flag:'wx'});
console.log(JSON.stringify({scope,retained:receipt.retained,remaining:receipt.remaining.length,
 held:receipt.held.length,validated,admitted:admitted.length,rejected:rejected.length}));
