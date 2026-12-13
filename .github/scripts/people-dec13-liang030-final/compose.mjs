import fs from 'node:fs';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {pinnedIdentityChapterContext} from '../../../scripts/lib/people-pinned-identity-source.mjs';
import {reconcileIdentityProofComposition,validateIdentityProofComposition} from '../../../scripts/lib/people-identity-proof-composition.mjs';
const [infile,outfile]=process.argv.slice(2);
const {scope,candidate,runId,rawSha256,ownedCases,prior:original,sealed,captured,job,aggregate}=JSON.parse(fs.readFileSync(infile));
const head=execFileSync('git',['rev-parse','HEAD^'],{encoding:'utf8'}).trim();
assert.equal(candidate,head);
assert.equal(scope,'liangshu/030');
assert.equal(sealed.registryRevision,candidate);
const {plan,sourcePlans,ordinalReplays=[]}=original;
assert.equal(sealed.plan,plan.fingerprint);
assert.deepEqual(captured.component.receipt.reviewedCaseIds.slice().sort(),ownedCases.slice().sort());
assert.equal(captured.component.receipt.runId,runId);
const prior={bundle:original};
const components=[...original.components,captured.component];
const view={...sealed,localPersonMap:new Map(Object.entries(sealed.localPersonMap)),canonicalByKnownId:new Map(Object.entries(sealed.canonicalByKnownId))};
const context=pinnedIdentityChapterContext(process.cwd(),candidate);
const write=(_,value)=>fs.writeFileSync(outfile,JSON.stringify(value,null,2)+'\n',{flag:'wx'});

const cases=new Map(plan.cases.map(c=>[c.id,c]));
const sourceScopes=new Set([...components.flatMap(c=>c.receipt.sourcePeople.map(x=>x.localId)),...ordinalReplays.flatMap(x=>cases.get(x.caseId).canonicalMembership.protectedLocalPeople)].map(x=>x.split(':').slice(0,2).join(':')));
for(const component of components) for(const review of JSON.parse(component.reportText).reviews) {
  for(const witness of review.sourceWitnesses) sourceScopes.add(witness.book+':'+witness.chapter);
}
assert(sourceScopes.size<=320,'Hosted proof scope exceeded authorized bounded chapter set');
if(outfile==='--prefetch-list'){
 for(const scope of [...sourceScopes].sort()){
  assert.match(scope,/^[a-z0-9_-]+:[0-9]{3}$/u);
  const key=scope.replace(':','/');
  console.log('/data/'+key+'.json');
  console.log('/data/people/extractions/'+key+'.json');
 }
 process.exit(0);
}
const sources=new Map([...sourceScopes].map(s=>[s,context.load(...s.split(':'),{strictAliasDispositions:false})]));
const composed=reconcileIdentityProofComposition(view,sources,plan,sourcePlans,components,ordinalReplays);
const bundle={...prior.bundle,components,selections:composed.selections};
const proof=composed.remainingCaseIds.length||composed.held.length?null:validateIdentityProofComposition(view,sources,plan.scope,bundle,plan.inputs);
const summary={scope,plan:plan.fingerprint,runId:runId,rawSha256,retained:composed.eligible.size,remaining:composed.remainingCaseIds,held:composed.held,validated:!!proof};
write('native-composition.json',{summary,bundle,proof,captured,job,aggregate});
console.log(JSON.stringify({...summary,remaining:summary.remaining.length,held:summary.held.length}));
