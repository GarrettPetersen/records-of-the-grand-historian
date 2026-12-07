import {Agent} from '@cursor/sdk';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {readFileSync,writeFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {join} from 'node:path';
import {loadDotenv} from './scripts/load-dotenv.mjs';
const tmp=process.env.TMPDIR;
const prior=JSON.parse(readFileSync(join(tmp,'second-registry-provider-authorship-census.json')));
const repo='repos/GarrettPetersen/records-of-the-grand-historian';
const shell=promisify(execFile);
const sha=s=>'sha256:'+createHash('sha256').update(s).digest('hex');
const gh=async(...args)=>(await shell('gh',args,{encoding:'utf8',timeout:18000,maxBuffer:2*1024*1024})).stdout;
loadDotenv(process.cwd());
const apiKey=process.env.CURSOR_API_KEY;
if(!apiKey||prior.scanned!==35)throw Error('The completed initial provider census is required');
async function check(scope){
 const missing=scope.historicalMutationEvidence.filter(row=>scope.missing.includes(row.path));
 const agentId=scope.declaredReviewer;
 const list=await Agent.listRuns(agentId,{apiKey,runtime:'cloud',limit:10});
 const records=[];
 for(const {status,id:runId} of list.items){
  if(status!=='finished')continue;
  const run=await Agent.getRun(runId,{runtime:'cloud',apiKey,agentId});
  const result=typeof run.result==='string'?run.result:JSON.stringify(run.result??null);
  const git=JSON.stringify(run.git??null);
  let trace=[];
  if(run.supports('conversation')){try{trace=await run.conversation();}catch{trace=[];}}
  const whole=`${result}\n${git}\n${JSON.stringify(trace)}`;
  const hashes=[...whole.matchAll(/\b[0-9a-f]{7,40}\b/gi)].map(m=>m[0]);
  for(const commit of [...new Set(missing.map(p=>p.writerCommit))]){
   const paths=missing.filter(file=>file.writerCommit===commit);
   const exact=whole.includes(commit);
   const prefix=hashes.filter(value=>commit.startsWith(value)).sort((a,b)=>b.length-a.length)[0];
   const namedPaths=paths.filter(p=>whole.includes(p.path)||whole.includes(p.path.split('/').at(-1))).map(p=>p.path);
   const scopeMentioned=whole.includes(scope.scope)||whole.includes(scope.scope.replace('/','-'));
   let resolved=null,explicitCommitSignal=false,matchedPaths=[];
   if(prefix){
    resolved=JSON.parse(await gh('api',`${repo}/commits/${prefix}`,'--jq','{sha,files:[.files[].filename]}'));
    if(resolved.sha!==commit)throw Error('GitHub abbreviation resolved to a different commit');
    explicitCommitSignal=exact||new RegExp('(?:commit|committed|pushed|\\[[^\\]]{0,120})[^\\n]{0,110}'+prefix,'i').test(whole);
    if(explicitCommitSignal){
      const restrictedCommit=resolved.files.every(path=>path.includes('/'+scope.scope.replace('/','-')+'/'));
      matchedPaths=paths.filter(p=>resolved.files.includes(p.path)&&(exact||namedPaths.includes(p.path)||(scopeMentioned&&restrictedCommit))).map(p=>p.path);
    }
   }
   records.push({runId,agentId,commit,exact,prefix:prefix??null,scopeMentioned,explicitCommitSignal,namedPaths,matchedPaths,providerDigest:sha(whole)});
  }
 }
 const map=new Map();
 for(const row of records)for(const path of row.matchedPaths){if(!map.has(path))map.set(path,new Set());map.get(path).add(row.runId);}
 const unresolved=scope.missing.filter(path=>map.get(path)?.size!==1);
 return{scope:scope.scope,byProviderRun:records,missingOriginal:scope.missing,remaining:unresolved,fullyBound:unresolved.length===0};
}
const missing=prior.scopes.filter(r=>!r.allReportPathsBound);
const outcomes=[];
for(let i=0;i<missing.length;i+=3){
 const batch=missing.slice(i,i+3); const results=await Promise.allSettled(batch.map(check));
 for(const [j,value] of results.entries())outcomes.push(value.status==='fulfilled'?value.value:{scope:batch[j].scope,error:value.reason.message});
}
const outcome={secondRegistry:prior.registry,master:prior.master,scopes:outcomes,approvalGranted:false,newProviderRuns:0};
writeFileSync(join(tmp,'second-registry-unmatched-report-followup.json'),JSON.stringify(outcome,null,2)+'\n');
console.log(JSON.stringify(outcomes.map(({scope,fullyBound,remaining,error,byProviderRun})=>({scope,fullyBound,remaining:remaining?.length,error,observed:[...new Set(byProviderRun?.map(r=>[r.prefix,r.scopeMentioned,r.explicitCommitSignal].join('/'))??[])]})),null,2));
