import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import {pathToFileURL} from 'node:url';
const load=name=>import(pathToFileURL(path.resolve('scripts',name)));
const {buildChapterIdentityReviewPacket}=await load('prepare-people-chapter-identity.mjs');
const {readIdentityDossierStore}=await load('lib/people-identity-dossier-store.mjs');
const {loadProperNounMatcher}=await load('lib/people-candidates.mjs');
const {loadValidatedPeopleChapter}=await load('lib/people-validated-chapter.mjs');
const {loadCurrentIdentityEvidence}=await load('lib/people-identity-evidence.mjs');
const {readChapterIdentityBundle,chapterIdentityInputs}=await load('lib/people-chapter-identity.mjs');
const {reconcileIdentityProofComposition,validateIdentityProofComposition}=await load('lib/people-identity-proof-composition.mjs');
const [registry,folder,out]=process.argv.slice(2);
assert(registry&&folder&&out);
const read=(...parts)=>JSON.parse(fs.readFileSync(path.join(folder,...parts)));
const save=(name,v)=>fs.writeFileSync(path.join(out,name),JSON.stringify(v,null,2)+'\n',{flag:'wx'});
fs.mkdirSync(out,{mode:0o700});
const matcher=loadProperNounMatcher(),cache=new Map(),store=await readIdentityDossierStore(registry,new Map());
const view={localPersonMap:store.localPersonMap,canonicalByKnownId:store.canonicalByKnownId};
const diagnostics=[];
try {
 for(const chapter of ['204','207']){
  const book='yuanshi',scope=book+'/'+chapter,label='review-yuanshi-'+chapter;
  try{
   const scoped=read(label,'qualified-windows.json'),terminal=read(label,'terminal-receipt.json'),capture=read(label,'component.json');
   assert(terminal.captured&&terminal.providerStatus==='finished'&&terminal.holdCount===0&&!terminal.issue);
   assert.equal(capture.component.receipt.runId,terminal.runId);
   assert.equal(capture.component.receipt.actualReviewerAgentId,terminal.agentId);
   assert.deepEqual(capture.component.receipt.reviewedCaseIds,scoped.windows[0].cases);
   const {plan}=await buildChapterIdentityReviewPacket({book,chapter,registry,transportMaxBytes:512*1024});
   assert.equal(plan.fingerprint,scoped.plan);
   assert.equal(capture.sourcePlan.fingerprint,plan.fingerprint);
   const inherited=chapter==='207'?readChapterIdentityBundle(book,chapter):read('previous-yuan204-components.json');
   assert.deepEqual(inherited.plan.inputs,plan.inputs);
   const components=[...inherited.components,capture.component],sourcePlans=[...new Map([...inherited.sourcePlans,inherited.plan].filter(p=>p.fingerprint!==plan.fingerprint).map(p=>[p.fingerprint,p])).values()];
   const ordinals=inherited.ordinalReplays??[];
   const inputs=chapterIdentityInputs(book,chapter);
   assert.deepEqual(inputs,plan.inputs);
   const bundle={schemaVersion:1,kind:'chapter-identity-review-composition',scope:plan.scope,plan,components,sourcePlans,...(ordinals.length?{ordinalReplays:ordinals}:{}),selections:[]};
   const own=loadValidatedPeopleChapter(book,chapter,{properNounMatcher:matcher});
   const sources=loadCurrentIdentityEvidence(bundle,own,matcher,cache);
   const r=reconcileIdentityProofComposition(view,sources,plan,sourcePlans,components,ordinals);
   const newId=scoped.windows[0].cases[0];
   assert.equal(r.eligible.get(newId)?.componentId,capture.component.id);
   bundle.selections=r.selections;
   const summary={scope,passed:true,eligible:r.eligible.size,total:plan.cases.length,reboundCase:newId,retainedHolds:r.held,missing:r.remainingCaseIds,invalidated:r.invalidated,publicationApproval:false};
   if(chapter==='207'){
    assert.equal(r.held.length,0);
    assert.equal(r.remainingCaseIds.length,0);
    const proof=validateIdentityProofComposition(view,sources,plan.scope,bundle,inputs);
    assert.equal(proof.retained.length,84);
    save('yuanshi-207-reconciled.json',{...summary,bundle,proof});
   }else{
    assert.equal(plan.cases.find(x=>x.id===newId).canonicalPersonId,'per_52CVQH55RWV29X6ST7YZ');
    assert.equal(r.eligible.size,27);
    assert.equal(r.remainingCaseIds.length,12);
    save('yuanshi-204-partial-rebound.json',{...summary,previousTaipingHoldArchived:true,bundle});
   }
   diagnostics.push(summary);
  }catch(error){diagnostics.push({scope,passed:false,error:error.message,stack:error.stack});}
 }
}finally{store.close();}
save('dependency-verification-diagnostics.json',diagnostics);
console.log(JSON.stringify(diagnostics.map(({scope,passed,eligible,total,error})=>({scope,passed,eligible,total,error}))));
if(diagnostics.some(row=>!row.passed))process.exitCode=1;
