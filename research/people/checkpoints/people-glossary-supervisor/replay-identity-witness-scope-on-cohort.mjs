import {readFileSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {loadProperNounMatcher} from './scripts/lib/people-candidates.mjs';
import {reconcileIdentityProofComposition} from './scripts/lib/people-identity-proof-composition.mjs';
import {pinnedIdentityChapterContext} from './scripts/lib/people-pinned-identity-source.mjs';
import {isDeepStrictEqual} from 'node:util';
const root='data/people/generated/chapter-owners/coordinator-six-retained-identity-20261207';
const get=relative=>JSON.parse(readFileSync(join(root,relative),'utf8'));
const boundary=get('verified-native-reuse-boundary.json');
const context=pinnedIdentityChapterContext(process.cwd(),boundary.sourceParent);
const properNounMatcher=loadProperNounMatcher();
const cache=new Map();
function load(scope){
 if(!cache.has(scope)){
  const [book,chapter]=scope.split(':');
  cache.set(scope,context.load(book,chapter,{properNounMatcher,strictAliasDispositions:false}));
 }
 return cache.get(scope);
}
const rows=[];
for(const {scope} of boundary.scopes){
 const stem=scope.replace('/','-');
 const baseline=get(`native-reuse-${stem}.json`);
 const activePlan=get(`verified-evidence/${stem}/plan.json`);
 const view=get(`verified-evidence/${stem}/accepted-scope-view.json`);
 if(!isDeepStrictEqual(activePlan,baseline.plan)||activePlan.fingerprint!==view.plan||baseline.sourceParent!==boundary.sourceParent){
  throw Error(`Scope contract changed: ${scope}`);
 }
 const dependencies=new Set([scope.replace('/',':')]);
 for(const component of baseline.components) for(const {localId} of component.receipt.sourcePeople) dependencies.add(localId.split(':').slice(0,2).join(':'));
 for(const item of activePlan.cases) for(const localId of [...item.localPeople,item.canonicalMembership.anchorLocalId]) dependencies.add(localId.split(':').slice(0,2).join(':'));
 const sourceChapters=new Map([...dependencies].map(s=>[s,load(s)]));
 const accepted={localPersonMap:new Map(Object.entries(view.localPersonMap)),canonicalByKnownId:new Map(Object.entries(view.canonicalByKnownId))};
 try{
  const result=reconcileIdentityProofComposition(accepted,sourceChapters,activePlan,baseline.sourcePlans,baseline.components);
  const invalidWitnesses=result.invalidated.filter(r=>r.reason.startsWith('Invalid primary Chinese identity evidence:'));
  rows.push({scope,planned:activePlan.cases.length,previouslyReusable:baseline.summary.nativeReusable,newlyValidatedReusable:result.eligible.size,
            preservedHolds:result.held.length,witnessRejected:invalidWitnesses.length,remaining:result.remainingCaseIds.length,
            invalidated:result.invalidated,stillNeedsReview:result.remainingCaseIds,nativeReconciliationCompleted:true});
 }catch(error){rows.push({scope,nativeReconciliationCompleted:false,error:error.message});}
}
const result={master:boundary.sourceParent,rows,reviewRunsOpened:0,nativePublicationGranted:false};
writeFileSync(join(process.env.TMPDIR,'six-retained-case-local-native-reconciliation.json'),JSON.stringify(result,null,2)+'\n');
console.log(JSON.stringify(rows.map(({invalidated,stillNeedsReview,...row})=>row),null,2));
