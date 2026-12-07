import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {registerHooks} from 'node:module';
const runtime='925a6add9d068566d50138c38889404c3ee354f2';
const scriptsRoot=path.resolve('scripts')+'/';
const loaded=new Set();
registerHooks({load(url,context,nextLoad){
 if(url.startsWith('file:')){
   const file=fileURLToPath(url);
   if(file.startsWith(scriptsRoot)&&file.endsWith('.mjs')){
     const relative=path.relative(process.cwd(),file);
     const source=execFileSync('git',['show',runtime+':'+relative]);
     loaded.add(relative);
     return {format:'module',source,shortCircuit:true};
   }
 }
 return nextLoad(url,context);
}});
const lib=pathToFileURL(path.resolve('scripts/lib')+'/');
const {chapterOperation,prepareChapterOwner,ownerDirectory,digest}=await import(new URL('people-chapter-owner.mjs',lib));
const {buildDateAuditPacket,validateNewDateAuditReport}=await import(new URL('people-date-audit.mjs',lib));
const master='d58a7a6610ce337577ee73b234c407c84efeeb18',book='liangshu',chapter='008',scope=book+'/'+chapter;
const sourcePath='data/'+scope+'.json',extractionPath='data/people/extractions/'+scope+'.json',reportPath='data/people/date-audits/'+scope+'.json';
const bytes=file=>execFileSync('git',['show',master+':'+file]);
const source=bytes(sourcePath),extraction=bytes(extractionPath),rawReport=bytes(reportPath),report=JSON.parse(rawReport);
const root=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'people-date-draft-replay-')));
try {
 for(const [file,data] of [[sourcePath,source],[extractionPath,extraction]]) {
   const target=path.join(root,file);fs.mkdirSync(path.dirname(target),{recursive:true});fs.writeFileSync(target,data);
 }
 const dataDir=path.join(root,'data');
 const packet=buildDateAuditPacket(book,chapter,{dataDir,peopleDir:path.join(dataDir,'people')});
 validateNewDateAuditReport(report,packet);
 const job=prepareChapterOwner(root,{book,chapter,lane:'cursor-sdk',worker:'offline-date-replay',ledger:{schemaVersion:1,claims:{}}});
 const directory=ownerDirectory(root,job.id),draftPath=path.join(directory,'date-report.json'),jobPath=path.join(directory,'job.json');
 const target='date-report',read=()=>JSON.parse(fs.readFileSync(draftPath));
 let revision=0,appendCalls=0;
 const firstRows=report.itemChecks.slice(0,32);
 const run=(operation,params)=>revision=chapterOperation(root,job.id,'reviewer',operation,{revision,target,...params}).revision;
 assert.throws(()=>chapterOperation(root,job.id,'owner','append',{revision,target,pointer:'/itemChecks',expectedLength:0,records:firstRows}),/Role cannot/);
 assert.throws(()=>run('patch',{pointer:'/itemChecks',add:true,after:[]}),/active independent review/);
 Object.assign(job,{status:'reviewing',reviewAgentId:'offline-independent-replay'});
 fs.writeFileSync(jobPath,JSON.stringify(job));
 for(const [field,value] of Object.entries(report)) run('patch',{pointer:'/'+field,add:true,after:Array.isArray(value)?[]:value});
 run('append',{pointer:'/itemChecks',expectedLength:0,records:firstRows});appendCalls++;
 assert.deepEqual(read().itemChecks,firstRows);
 assert.throws(()=>validateNewDateAuditReport(read(),packet));
 assert.throws(()=>chapterOperation(root,job.id,'reviewer','append',{revision:revision-1,target,pointer:'/itemChecks',expectedLength:32,records:firstRows}),/revision/i);
 assert.throws(()=>chapterOperation(root,job.id,'reviewer','append',{revision,target,pointer:'/itemChecks',expectedLength:0,records:firstRows}),/length changed/);
 assert.deepEqual(read().itemChecks,firstRows);
 for(const [field,rows] of Object.entries(report).filter(([,value])=>Array.isArray(value))) {
   for(let offset=field==='itemChecks'?32:0;offset<rows.length;offset+=32) {
      run('append',{pointer:'/'+field,expectedLength:offset,records:rows.slice(offset,offset+32)});appendCalls++;
   }
 }
 assert.deepEqual(read(),report);
 validateNewDateAuditReport(read(),packet);
 const falsified=read();falsified.itemChecks[0].evidence[0].quote='this quote is absent from the pinned Chinese source';
 assert.throws(()=>validateNewDateAuditReport(falsified,packet),/Quotation .* not in its Chinese source unit/i);
 assert.equal(fs.existsSync(path.join(root,reportPath)),false);
 assert.deepEqual(fs.readFileSync(path.join(root,sourcePath)),source);
 assert.deepEqual(fs.readFileSync(path.join(root,extractionPath)),extraction);
 const result={scope,master,runtime,exactModuleCount:loaded.size,reportSha256:digest(rawReport),sourceSha256:digest(source),extractionSha256:digest(extraction),nativeReportBytes:rawReport.length,checks:{items:report.itemChecks.length,people:report.personChecks.length,sourceUnits:report.reviewedUnits.length,references:report.references.length},appendCalls,revision,confirmed:{reviewerOnly:true,activeReviewRequired:true,partialRowsSurviveMissingFinalMessage:true,partialReportRejectedByNativeValidator:true,staleRevisionRejected:true,staleLengthRejected:true,exactReportReproduced:true,nativeQuoteValidationPreserved:true,canonicalWrites:0},limits:['Offline host chapter operations replaying a published report; the reviewer was simulated.','Provider MCP transport, real inference, and allowance savings were not tested.']};
 const transcript=JSON.stringify(result,null,2)+'\n';
 fs.writeFileSync(path.join(os.tmpdir(),'people-date-draft-incremental-replay-20261207.json'),transcript);
 console.log(transcript);
} finally {fs.rmSync(root,{recursive:true,force:true});}
