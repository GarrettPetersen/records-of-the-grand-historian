import {execFileSync} from 'node:child_process';
import {readFileSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
import {isDeepStrictEqual} from 'node:util';
import {Agent} from '@cursor/sdk';
import {contentUnits} from './scripts/lib/people-content.mjs';
import {loadDotenv} from './scripts/load-dotenv.mjs';

const ref='2e7469a6eca340ec4c7ec2d95f17041a44bf56ea';
const repo='repos/GarrettPetersen/records-of-the-grand-historian';
const host='data/people/generated/chapter-owners/coordinator-six-retained-identity-20261207';
const candidates=[
 ['liangshu/008','4e546d031f6784fbdd19d664648a080242df5676','bac42d006f231cb63828f88101c40ae58d3f783d'],
 ['liaoshi/101','fbd8c2fa2380bb79f30fed42a345f34e170189b2',null],
 ['xintangshu/012','a604e50c6a58f82e663f7200a4bd661399031228','2c05b7820262c69cb5e71dcae5f931281c97edda'],
 ['songshu/096','4d5d285f1fb2f2d24762bd63418ec52d5bba0642','87099533b640740d4d1dc24c3f5602f9efea02e4'],
];
const digest=value=>'sha256:'+createHash('sha256').update(value).digest('hex');
const need=(condition,explanation)=>{if(!condition) throw Error(explanation);};
const run=(cmd,args)=>execFileSync(cmd,args,{timeout:18000,maxBuffer:2*1024*1024,env:{...process.env,GIT_NO_LAZY_FETCH:'1'},stdio:['ignore','pipe','pipe']});
const read=file=>JSON.parse(readFileSync(file));
const ready=read(`${host}/ready-scope-and-preserved-holds.json`);
need(ready.sourceParent===ref,'Retained evidence uses a different master');
loadDotenv(process.cwd());
const apiKey=process.env.CURSOR_API_KEY;
need(apiKey,'Cursor key unavailable');
const sources=new Map();
function witnessExists({book,chapter,unitId,quote}){
 const scope=`${book}/${chapter}`;
 if(!sources.has(scope)){
  const source=JSON.parse(run('git',['show',`${ref}:data/${scope}.json`]));
  sources.set(scope,new Map(contentUnits(source).map(unit=>[unit.id,unit.zh])));
 }
 return typeof quote==='string'&&quote.length>0&&Boolean(sources.get(scope).get(unitId)?.includes(quote));
}
async function checkReviewedScope([scope,original,repair]){
 const path=`research/people/checkpoints/campaign-audited-transport-20261124/${scope.replace('/','-')}/independent-identity-report.json`;
 const commits=[original,...(repair?[repair]:[])];
 const captures=commits.map(commit=>{
   const raw=run('gh',['api','-H','Accept: application/vnd.github.raw+json',`${repo}/contents/${path}?ref=${commit}`]);
   const report=JSON.parse(raw);
   need(typeof report.reviewer?.agentId==='string'&&Array.isArray(report.reviews),`Historical report shape for ${scope}`);
   return {commit,path,sha256:digest(raw),report};
 });
 const [first,last]=[captures[0],captures.at(-1)];
 const actor=first.report.reviewer.agentId;
 need(captures.every(c=>c.report.reviewer.agentId===actor&&c.report.planFingerprint===first.report.planFingerprint),`Historical reviewer or native plan changed for ${scope}`);
 const plan=read(`${host}/verified-evidence/${scope.replace('/','-')}/plan.json`);
 const packet=read(`${host}/verified-evidence/${scope.replace('/','-')}/source-review-packet.json`);
 need(!packet.authorAgentIds.includes(actor),`Historical reviewer is a current extractor for ${scope}`);
 const current=new Map(plan.cases.map(row=>[row.id,row]));
 const originalCases=new Map(first.report.reviews.map(row=>[row.caseId,row]));
 need(originalCases.size===first.report.reviews.length,`Repeated original cases for ${scope}`);
 const finalCases=new Map(last.report.reviews.map(row=>[row.caseId,row]));
 need(finalCases.size===current.size&&finalCases.size===last.report.reviews.length&&[...finalCases.keys()].every(id=>current.has(id)&&originalCases.has(id)),`Historical/current coverage differs for ${scope}`);
 const rows=[...finalCases].map(([id,row])=>{
   const latest=current.get(id);
   const sameCanonical=latest.canonicalPersonId===row.canonicalPersonId;
   const sameMembership=latest.canonicalMembership.fingerprint===row.membershipFingerprint;
   const liveWitnesses=row.sourceWitnesses?.length>0&&row.sourceWitnesses.every(witnessExists);
   return {caseId:id,verdict:row.verdict,sameCanonical,sameMembership,liveWitnesses,unresolvedIdentity:row.unresolvedIdentity,revisedHistoricalRow:!isDeepStrictEqual(originalCases.get(id),row)};
 });
 const provider=await Agent.listRuns(actor,{runtime:'cloud',apiKey,limit:12});
 need(!provider.nextCursor&&provider.items.length>0,`Exact provider census incomplete for ${scope}`);
 const runs=[];
 for(const {id:runId,status} of provider.items){
   if(status!=='finished'){runs.push({runId,status}); continue;}
   const detail=await Agent.getRun(runId,{runtime:'cloud',agentId:actor,apiKey});
   const result=JSON.stringify(detail.result??null);
   const git=JSON.stringify(detail.git??null);
   const exactReportCommits=commits.filter(commit=>git.includes(commit)||result.includes(commit));
   if(!exactReportCommits.length){runs.push({runId,status,exactReportCommits});continue;}
   const usage=await Agent.getUsage(actor,{runtime:'cloud',apiKey,runId});
   const exact=usage?.runs?.length===1&&usage.runs[0].runId===runId?usage.runs[0]:null;
   runs.push({runId,status,exactReportCommits,resultDigest:digest(result),recordedTokens:exact?.usage?.totalTokens??null,directChargeCents:exact?.cost?.chargedCents??null});
 }
 return{scope,actor,currentPlan:plan.fingerprint,historicalPlan:first.report.planFingerprint,
  exactCaseMembershipAndWitnessLeads:rows.filter(r=>r.verdict==='approve'&&r.sameCanonical&&r.sameMembership&&r.liveWitnesses).length,
  holds:rows.filter(r=>r.verdict==='hold').length,changedRows:rows.filter(r=>r.revisedHistoricalRow).length,
  reportInputs:captures.map(({report,...capture})=>capture),providerRuns:runs,rows};
}
const records=[];
for(let start=0;start<candidates.length;start+=2){
 const rows=await Promise.all(candidates.slice(start,start+2).map(checkReviewedScope));
 records.push(...rows);
}
const audit={master:ref,hostedRegistry:ready.hostedRun,reuseFindings:records,nativeApprovalGranted:false,workerDispatched:false};
writeFileSync(join(process.env.TMPDIR,'retained-four-historical-review-reuse-audit.json'),JSON.stringify(audit,null,2)+'\n');
console.log(JSON.stringify(records.map(({scope,exactCaseMembershipAndWitnessLeads,holds,changedRows,providerRuns})=>({scope,exactCaseMembershipAndWitnessLeads,holds,changedRows,providerRuns})),null,2));
