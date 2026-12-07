import {Agent} from '@cursor/sdk';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {readFileSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
import {loadDotenv} from './scripts/load-dotenv.mjs';
const tmp=process.env.TMPDIR;
const plan=JSON.parse(readFileSync(join(tmp,'second-registry-35-chapter-replay-plan.json')));
const author=JSON.parse(readFileSync(join(tmp,'second-registry-extraction-independence-audit.json')));
const repo='repos/GarrettPetersen/records-of-the-grand-historian';
const run=promisify(execFile);
const sha=b=>'sha256:'+createHash('sha256').update(b).digest('hex');
loadDotenv(process.cwd());
const apiKey=process.env.CURSOR_API_KEY;
if(!apiKey||author.reviewerDistinctFromBothLists!==35||plan.assignments.length!==35)throw Error('Expected a verified extraction-author roster and Cursor authentication');
const parse=output=>JSON.parse(output);
const gh=async(...args)=>(await run('gh',args,{encoding:'utf8',timeout:23000,maxBuffer:2*1024*1024})).stdout;
async function fileRevision(report){
 const data=parse(await gh('api','--method','GET',`${repo}/commits`,'-f',`sha=${report.revision}`,'-f',`path=${report.path}`,'-f','per_page=1','--jq','[.[].sha]'));
 if(data.length!==1)throw Error('Original report has no unambiguous Git writer commit');
 return {...report,writerCommit:data[0]};
}
async function bind(scope){
 const files=await Promise.all(scope.independentReports.map(fileRevision));
 const agency=[...new Set(files.map(r=>r.declaredAgentId))];
 if(agency.length!==1)throw Error('Chapter requires a multi-author reviewer handoff');
 const [agentId]=agency;
 const options={runtime:'cloud',apiKey,agentId};
 const provider=await Agent.listRuns(agentId,{runtime:'cloud',apiKey,limit:10});
 const evidence=[];
 for(const {status,id:runId} of provider.items){
  if(status!=='finished')continue;
  const detail=await Agent.getRun(runId,options);
  const result=typeof detail.result==='string'?detail.result:JSON.stringify(detail.result??null);
  const git=JSON.stringify(detail.git??null);
  const corpus=`${result}\n${git}`;
  const complete=new Set(files.filter(f=>corpus.includes(f.writerCommit)).map(f=>f.path));
  const abbreviated=[];
  const notYet=()=>files.filter(f=>!complete.has(f.path));
  if(notYet().length&&detail.supports('conversation')){
   let traceText='';
   try {traceText=JSON.stringify(await detail.conversation());}
   catch {traceText='';}
   const all=corpus+'\n'+traceText;
   const tokens=[...all.matchAll(/\b[0-9a-f]{7,40}\b/gi)].map(m=>m[0]);
   for(const file of notYet()){
    if(all.includes(file.writerCommit)){complete.add(file.path);continue;}
    const prefix=tokens.filter(value=>file.writerCommit.startsWith(value)).sort((a,b)=>b.length-a.length)[0];
    if(!prefix||!(all.includes(file.path)||all.includes(file.path.split('/').at(-1)))||
        !new RegExp('(?:commit|pushed|committed|\\[[^\\]]{0,120})[^\\n]{0,90}'+prefix,'i').test(all))continue;
    const full=(await gh('api',`${repo}/commits/${prefix}`,'--jq','.sha')).trim();
    if(full===file.writerCommit){complete.add(file.path);abbreviated.push({path:file.path,abbreviation:prefix,gitSha:full,traceDigest:sha(all)});}
   }
  }
  if(complete.size){
   const output=await Agent.getUsage(agentId,{runtime:'cloud',apiKey,runId});
   const usage=output?.runs?.length===1&&output.runs[0].runId===runId?output.runs[0]:null;
   evidence.push({runId,status,agentId,matchedPaths:[...complete],abbreviated,providerReceiptDigest:sha(corpus),tokens:usage?.usage?.totalTokens??null,chargesCents:usage?.cost?.chargedCents??null});
  }
 }
 const bound=new Set(evidence.flatMap(row=>row.matchedPaths));
 return{scope:`${scope.book}/${scope.chapter}`,caseCount:scope.caseCount,priorHolds:scope.existingHoldCaseIds.length,declaredReviewer:agentId,
  historicalMutationEvidence:files,providerRunEvidence:evidence,providerListTruncated:Boolean(provider.nextCursor),providerReturnedRuns:provider.items.length,
  exactReportPathsBound:bound.size,matcheableReportPaths:files.length,allReportPathsBound:files.every(f=>bound.has(f.path)),missing:files.filter(f=>!bound.has(f.path)).map(f=>f.path)};
}
const results=[];
const file=join(tmp,'second-registry-provider-authorship-census.json');
for(let offset=0;offset<plan.assignments.length;offset+=5){
 const group=plan.assignments.slice(offset,offset+5);
 const outcomes=await Promise.allSettled(group.map(bind));
 for(const [i,outcome] of outcomes.entries())results.push(outcome.status==='fulfilled'?outcome.value:{scope:group[i].book+'/'+group[i].chapter,error:String(outcome.reason?.message??outcome.reason).slice(0,250)});
 const receipt={registry:plan.historicalSourceRevision,master:plan.currentMaster,scanned:results.length,scopes:results,nativeReuseGranted:false,newModelRuns:0};
 writeFileSync(file+'.tmp',JSON.stringify(receipt,null,2)+'\n');
 const {renameSync}=await import('node:fs'); renameSync(file+'.tmp',file);
 console.log(JSON.stringify({scanned:results.length,bound:results.filter(r=>r.allReportPathsBound).length,unresolved:results.slice(-5).filter(r=>!r.allReportPathsBound).map(r=>({scope:r.scope,error:r.error,missing:r.missing?.length}))}));
}
