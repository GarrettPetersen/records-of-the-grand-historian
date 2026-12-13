import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {pathToFileURL} from 'node:url';
const load=f=>import(pathToFileURL(path.resolve(f)));
const {pinnedIdentityChapterContext}=await load('scripts/lib/people-pinned-identity-source.mjs');
const {reconcileIdentityProofComposition,validateIdentityProofComposition,identityCompositionSourcePlans}=await load('scripts/lib/people-identity-proof-composition.mjs');
const {chapterIdentityEvidenceScopes}=await load('scripts/lib/people-chapter-identity.mjs');
const {loadProperNounMatcher}=await load('scripts/lib/people-candidates.mjs');
const {sha256}=await load('scripts/lib/people-content.mjs');
const [input,out]=process.argv.slice(2),read=f=>fs.readFileSync(path.join(input,f));
const pins=JSON.parse(read('pins.json'));
const git=(...args)=>execFileSync('git',args,{maxBuffer:32*1024*1024});
assert.equal(git('rev-parse','HEAD^').toString().trim(),pins.candidate);
assert.equal(git('rev-parse','HEAD^^').toString().trim(),pins.base);
const ctx=pinnedIdentityChapterContext(process.cwd(),pins.candidate), matcher=loadProperNounMatcher();
const results=[];
for(const {scope,checksum} of pins.scopes){
 const slug=scope.replace('/','-'), bytes=read(slug+'.json');
 assert.equal(sha256(bytes),checksum);
 const {plan,view:sealed,proposed,admittedPriorAdapters,priorProofSha256}=JSON.parse(bytes), [book,chapter]=scope.split('/');
 assert.deepEqual(plan.scope,{book,chapter});assert.deepEqual(plan.inputs,ctx.inputs(book,chapter));
 assert.equal(sealed.plan,plan.fingerprint);assert.equal(sealed.registryRevision,pins.candidate);
 const priorBytes=scope==='hanshu/098'?read('original-hanshu-098.json'):git('show',pins.base+':data/people/identity-reviews/'+scope+'.json');
 assert.equal(sha256(priorBytes),priorProofSha256);
 const before=JSON.parse(priorBytes);
 const changed=new Set(proposed.map(row=>row.caseId));
 const admitted=new Set(admittedPriorAdapters);
 const retained=(before.ordinalReplays??[]).filter(row=>admitted.has(row.caseId));
 assert.equal(retained.length,admitted.size);
 assert(retained.every(row=>!changed.has(row.caseId)));
 const adapters=[...retained,...proposed];
 try {
 const sourcePlans=identityCompositionSourcePlans(before,plan);
 const draft={...before,plan,sourcePlans,ordinalReplays:adapters};
 const scopes=chapterIdentityEvidenceScopes(draft);
 const sources=new Map(scopes.map(({book,chapter})=>[book+':'+chapter,ctx.load(book,chapter,{properNounMatcher:matcher,strictAliasDispositions:false})]));
 const view={localPersonMap:new Map(Object.entries(sealed.localPersonMap)),canonicalByKnownId:new Map(Object.entries(sealed.canonicalByKnownId))};
 const replay=reconcileIdentityProofComposition(view,sources,plan,sourcePlans,draft.components,adapters);
 const bundle={...draft,selections:replay.selections};
 const complete=!replay.remainingCaseIds.length&&!replay.held.length;
 if(complete)validateIdentityProofComposition(view,sources,plan.scope,bundle,plan.inputs);
 const output=JSON.stringify(bundle,null,2)+'\n';
 fs.writeFileSync(out+'/'+slug+'-composition.json',output,{flag:'wx'});
 results.push({scope,complete,retained:replay.eligible.size,remaining:replay.remainingCaseIds,held:replay.held,
   invalidated:replay.invalidated,proofSha256:sha256(output),sourceScopes:scopes.length,proposedAdapters:proposed.length,retainedAdapters:retained.length});
 console.log(JSON.stringify({scope,complete,retained:replay.eligible.size,remaining:replay.remainingCaseIds.length}));
 } catch (error) {
   results.push({scope,complete:false,proofError:error.message});
   console.error(JSON.stringify({scope,complete:false,proofError:error.message}));
 }
}
fs.writeFileSync(out+'/receipt.json',JSON.stringify({revision:process.env.GITHUB_SHA,sourceCandidate:pins.candidate,predecessor:pins.base,results,publicationApproval:false},null,2)+'\n',{flag:'wx'});
