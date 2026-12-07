import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {execFileSync} from 'node:child_process';
import {registerHooks} from 'node:module';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {createHash} from 'node:crypto';
const repo='repos/GarrettPetersen/records-of-the-grand-historian';
const gh=(...args)=>JSON.parse(execFileSync('gh',['api',...args],{maxBuffer:12*1024*1024}));
const ref=branch=>gh(repo+'/git/ref/heads/'+branch).object.sha;
const runtime=ref('master'), queue=ref('codex/people-work-queue');
const remote=gh('-H','Accept: application/vnd.github.raw+json',repo+'/contents/people-work-queue.json?ref='+queue);
const git=(...args)=>execFileSync('git',args,{maxBuffer:8*1024*1024});
const get=file=>git('show',runtime+':'+file);
const tracked=new Set(git('ls-tree','-r','--name-only',runtime,'data').toString().trim().split('\n'));
const scripts=path.resolve('scripts')+'/';
registerHooks({load(url,context,nextLoad){
 if(url.startsWith('file:')){
   const file=fileURLToPath(url);
   if(file.startsWith(scripts)&&file.endsWith('.mjs'))return {format:'module',source:get(path.relative(process.cwd(),file)),shortCircuit:true};
 }
 return nextLoad(url,context);
}});
const modules=pathToFileURL(scripts);
const {buildDateAuditPacket,dateAuditReferencesCurrent,validateNewDateAuditReport}=await import(new URL('lib/people-date-audit.mjs',modules));
const {validateSharedDeathWitnesses}=await import(new URL('screen-people-shared-death-witnesses.mjs',modules));
const {completedDateClaimEvidence}=await import(new URL('lib/people-date-workflow.mjs',modules));
const sha=data=>'sha256:'+createHash('sha256').update(data).digest('hex');
const datePath=scope=>'data/people/date-audits/'+scope+'.json';
const cutoff='2026-10-01T00:00:00.000Z';
const active=Object.entries(remote.dateAudits).filter(([,r])=>r.status==='active');
const matching=active.filter(([scope])=>tracked.has(datePath(scope)));
const selected=matching.filter(([,claim])=>(claim.updatedAt??'9999')<cutoff);
const temp=fs.mkdtempSync(path.join(os.tmpdir(),'people-legacy-date-claims-'));
function materialize(file){
 const destination=path.join(temp,file);
 if(!fs.existsSync(destination)){
   fs.mkdirSync(path.dirname(destination),{recursive:true});
   fs.writeFileSync(destination,get(file));
 }
 return fs.readFileSync(destination);
}
const dataDir=path.join(temp,'data'),peopleDir=path.join(dataDir,'people'),results=[];
try {
 for(const [scope,claim] of selected){
  const [book,chapter]=scope.split('/');
  const reportBytes=materialize(datePath(scope)),report=JSON.parse(reportBytes);
  const extractionBytes=materialize('data/people/extractions/'+scope+'.json'),extraction=JSON.parse(extractionBytes);
  materialize('data/'+scope+'.json');
  const reportReferences=report.references??[];
  for(const reference of reportReferences.filter(r=>r.kind!=='external')){
    const file='data/'+reference.book+'/'+reference.chapter+'.json';
    if(tracked.has(file))materialize(file);
  }
  const record={scope,updatedAt:claim.updatedAt,reportStatus:report.status,reportReviewer:report.reviewer?.name,reportSha256:sha(reportBytes),sourceUnits:report.reviewedUnits?.length,people:extraction.people?.length,hasIdentity:tracked.has('data/people/identity-reviews/'+scope+'.json'),legacyOwnerStatus:remote.chapterOwners?.[scope]?.status??null,retainedJobs:Object.values(claim.jobs??{}).map(j=>j.status??'unknown'),hasGenerationId:Boolean(claim.generationId),executorLeaseCurrent:Boolean(claim.executorToken&&Date.parse(claim.executorExpiresAt)>Date.now())};
  try{
    if(report.status!=='audited')throw new Error('Master report status is '+report.status);
    const packet=buildDateAuditPacket(book,chapter,{dataDir,peopleDir,extraction});
    record.sourceClaimPinsMatch=packet.sourceHash===claim.sourceHash&&packet.extractionHash===claim.extractionHash;
    validateNewDateAuditReport(report,packet);
    if(!dateAuditReferencesCurrent(report,{dataDir}))throw new Error('Master report references no longer match');
    validateSharedDeathWitnesses(extraction,report);
    record.protectedChronologyPass=true;
  }catch(error){
    record.protectedChronologyPass=false;
    record.hold=error.message;
  }
  const localState=path.join(process.cwd(),'data/people/generated/date-workflow',scope,'state.json');
  if(fs.existsSync(localState)){
    const state=JSON.parse(fs.readFileSync(localState));
    const localProofDir=path.join(peopleDir,'generated/date-workflow',scope);
    fs.mkdirSync(localProofDir,{recursive:true});
    fs.writeFileSync(path.join(localProofDir,'state.json'),fs.readFileSync(localState));
    if(/^review-\d+\.json$/.test(state.review??'')){
      const localReview=path.join(path.dirname(localState),state.review);
      if(fs.existsSync(localReview))fs.writeFileSync(path.join(localProofDir,state.review),fs.readFileSync(localReview));
    }
  }
  record.normalCompletionReconciliation=completedDateClaimEvidence({book,chapter,claim},{dataDir,peopleDir});
  results.push(record);
 }
}finally{
 fs.rmSync(temp,{recursive:true,force:true});
}
const report={observedAt:new Date().toISOString(),runtime,queue,olderThan:cutoff,activeDateReservations:active.length,activeWithMasterReport:matching.length,oldWithMasterReport:selected.length,protectedChronologyPass:results.filter(r=>r.protectedChronologyPass).length,normalCompletionReconciliationReady:results.filter(r=>r.normalCompletionReconciliation.ready).length,scopeLimit:'Exact master protected chronology with existing local generation receipts. No hosted reservation, worker liveness, identity, or editorial approval was inferred.',results};
const out=path.join(os.tmpdir(),'people-legacy-date-claim-audit-20261207.json');
fs.writeFileSync(out,JSON.stringify(report,null,2)+'\n');
console.log(JSON.stringify({...report,results:results.map(r=>[r.scope,r.people,r.protectedChronologyPass,r.hold??null,r.sourceClaimPinsMatch??null,r.normalCompletionReconciliation.reason??null])}));
