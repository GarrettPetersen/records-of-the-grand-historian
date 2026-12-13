import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {execFileSync} from 'node:child_process';

const [inputs,out]=process.argv.slice(2);
const load=f=>import(pathToFileURL(path.resolve(f)));
const {pinnedIdentityChapterContext}=await load('scripts/lib/people-pinned-identity-source.mjs');
const {reconcileIdentityProofComposition,validateIdentityProofComposition}=await load('scripts/lib/people-identity-proof-composition.mjs');
const {chapterIdentityEvidenceScopes}=await load('scripts/lib/people-chapter-identity.mjs');
const {loadProperNounMatcher}=await load('scripts/lib/people-candidates.mjs');
const {sha256}=await load('scripts/lib/people-content.mjs');
const read=file=>JSON.parse(fs.readFileSync(path.join(inputs,file)));
const pins=read('closure.json');
assert.equal(process.env.SOURCE_PARENT,pins.candidate);
const commit=execFileSync('git',['rev-parse','HEAD^'],{encoding:'utf8'}).trim();
assert.equal(commit,pins.candidate);
const context=pinnedIdentityChapterContext(process.cwd(),commit), matcher=loadProperNounMatcher();
const cache=new Map(), receipts=[];
for(const scope of pins.scopes){
 const [book,chapter]=scope.split('/'),slug=scope.replace('/','-');
 const bundle=read(slug+'.json'), sealed=read(slug+'-view.json');
 assert.equal(sealed.plan,bundle.plan.fingerprint);
 assert.equal(sealed.registryRevision,pins.candidate);
 assert.deepEqual(bundle.scope,{book,chapter});
 const view={localPersonMap:new Map(Object.entries(sealed.localPersonMap)),
  canonicalByKnownId:new Map(Object.entries(sealed.canonicalByKnownId))};
 const sources=new Map();
 for(const {book:sourceBook,chapter:sourceChapter} of chapterIdentityEvidenceScopes(bundle)){
  const key=sourceBook+':'+sourceChapter;
  if(!cache.has(key))cache.set(key,context.load(sourceBook,sourceChapter,{properNounMatcher:matcher,strictAliasDispositions:false}));
  sources.set(key,cache.get(key));
 }
 const result=reconcileIdentityProofComposition(view,sources,bundle.plan,bundle.sourcePlans,bundle.components,bundle.ordinalReplays);
 assert.deepEqual(result.held,[],scope);
 assert.deepEqual(result.remainingCaseIds,[],scope);
 assert.equal(result.eligible.size,bundle.plan.cases.length,scope);
 const current={...bundle,selections:result.selections};
 validateIdentityProofComposition(view,sources,bundle.scope,current,bundle.plan.inputs);
 const report=JSON.stringify(current,null,2)+'\n';
 fs.writeFileSync(out+'/'+slug+'-native-composition.json',report,{flag:'wx'});
 receipts.push({scope,cases:result.eligible.size,digest:sha256(report),sourceScopes:sources.size});
}
assert.equal(cache.size,pins.sourceScopes.length);
for(const row of receipts){
 const bytes=fs.readFileSync(out+'/'+row.scope.replace('/','-')+'-native-composition.json');
 assert.equal(sha256(bytes),row.digest);
 fs.writeFileSync('data/people/identity-reviews/'+row.scope+'.json',bytes);
}
fs.writeFileSync(out+'/companion-recomposition-receipt.json',JSON.stringify({sourceRevision:pins.candidate,
 master:pins.sourceParent,sourceScopes:cache.size,receipts,publicationApproval:false},null,2)+'\n',{flag:'wx'});
console.log(JSON.stringify({scopes:receipts.length,cases:receipts.reduce((n,row)=>n+row.cases,0),sourceScopes:cache.size}));
