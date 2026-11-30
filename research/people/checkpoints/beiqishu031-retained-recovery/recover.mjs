import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { buildDateAuditPacket,validateNewDateAuditReport } from './scripts/lib/people-date-audit.mjs';

const scope={book:'beiqishu',chapter:'031'}, base=process.env.SOURCE;
const generated=path.resolve('data/people/generated'), evidence=path.join(generated,'beiqishu031-retained-recovery');
fs.mkdirSync(evidence);
const repo=process.env.GITHUB_REPOSITORY;
const src='research/people/checkpoints/campaign-nov24-current-master-transport/beiqishu-031/';
const prepRevision='c135b3e39633b55c3a0031e9c27aac6359d39a64';
const reviewRevision='fb0a03f57b902871984fbfae6d03dbd20aeaf899';
const reviewer='bc-8c9fa00c-26be-4522-99d4-ff42a958e0e4';
const author='bc-24b2891e-ee5c-4f17-9bb7-609db39747b8';
const owner='bc-bb21451a-7280-4821-83b7-a61b1bae197a';
const originalRun='run-b8e85c9d-c419-418b-b225-120ec4133101';
const repairRun='run-5979cc86-22d2-4188-ad78-edb3d3862caa';
const hash=buf=>createHash('sha256').update(buf).digest('hex');
const dump=(file,data)=>fs.writeFileSync(file,JSON.stringify(data,null,2)+'\n',{flag:'wx'});
const originalPacketSha='92793d2d202cb0b78d2c9f56a09746a0e541a1752cfefeb033551d37ffb1f69f';
const oldArchive=path.join(process.env.RUNNER_TEMP,'beiqishu031-archived-preparation.zip');
const gh=(...args)=>execFileSync('gh',['api',...args],{maxBuffer:20*1024*1024});
const object=(file,rev)=>gh('-H','Accept: application/vnd.github.raw+json','repos/'+repo+'/contents/'+src+file+'?ref='+rev);
const priorPreparation=JSON.parse(object('preparation-receipt.json',prepRevision));
assert.equal(priorPreparation.sourcePacketSha256,originalPacketSha);
assert.equal(priorPreparation.planFingerprint,'sha256:7b39a44472188d8a4438cb76df973af70c8b79dbbe4881b114b1a96df5c8fe46');
assert.equal(priorPreparation.reviewParts.length,3);
const available=execFileSync('unzip',['-Z1',oldArchive],{encoding:'utf8'}).trim().split('\n')
  .filter(file=>file.endsWith('/source-review-packet.json'));
let originalPacket;
for(const entry of available){
  const bytes=execFileSync('unzip',['-p',oldArchive,entry],{maxBuffer:20*1024*1024});
  if(hash(bytes)!==originalPacketSha)continue;
  assert(!originalPacket,'Multiple identical pinned chapter packets in archive');
  originalPacket=bytes;
}
assert(originalPacket,'Original packet not recovered from the verified archive');
const packet=path.join(evidence,'original-source-review-packet.json');
assert.deepEqual(JSON.parse(originalPacket).authorAgentIds,[author]);
fs.writeFileSync(packet,originalPacket,{flag:'wx'});
const expected=[
 '622ad26ca381becda06a6313d46c2ef3c164c0ade1f9a22c51edc60f66aa2795',
 '32076338feddcddae67b8098664103f92390e25a79d87d6bd32bf271af0063eb',
 '47f760f502cc572791e3475987525d1420cc15f05a8f687abd88ed645e0f48e5',
];
const records=priorPreparation.reviewParts.map((part,i)=>{
 const suffix=String(i+1).padStart(3,'0');
 const transport=path.join(evidence,part.file),report=path.join(evidence,'report-part-'+suffix+'.json');
 const transportBytes=object(part.file,prepRevision);
 assert.equal(hash(transportBytes),part.sha256);
 fs.writeFileSync(transport,transportBytes,{flag:'wx'});
 const filename='independent-identity-report-part-'+suffix+'.json';
 const reportBytes=object(filename,reviewRevision);
 assert.equal(hash(reportBytes),expected[i]);
 if(i===0)assert.equal(hash(object(filename,'9cfaaa560d967b88d19f8876d4bfb125ba79478a')),expected[0]);
 const doc=JSON.parse(reportBytes);
 assert.equal(doc.reviewer.agentId,reviewer);
 assert.deepEqual(new Set(doc.reviews.map(row=>row.caseId)),new Set(part.caseIds));
 fs.writeFileSync(report,reportBytes,{flag:'wx'});
 const job={schemaVersion:1,kind:'captured-independent-identity-review-part',phase:'report-recorded',scope,
  agentId:reviewer,runId:i===0?originalRun:repairRun,sourcePacketSha256:originalPacketSha,
  reportSha256:expected[i],transportSha256:part.sha256,authorAgentIds:[author,owner]};
 const jobPath=path.join(evidence,'capture-part-'+suffix+'.json');
 dump(jobPath,job);
 return {packet,transport,report,job:jobPath,jobData:job};
});
const aggregate=path.join(evidence,'capture-aggregate.json');
dump(aggregate,{schemaVersion:1,kind:'captured-independent-identity-review-parts',phase:'report-recorded',scope,
  agentId:reviewer,runId:originalRun,sourcePacketSha256:originalPacketSha,authorAgentIds:[author,owner],parts:records.map(row=>row.jobData)});
const history=path.join(evidence,'capture-history.json');
dump(history,records.map(({jobData,...row})=>({...row,aggregateJob:aggregate,transportPolicy:priorPreparation.transportPolicy})));
for (const [file,oid] of [
 ['data/beiqishu/031.json','ed701b49e0eada81ffa2fd1ca2e9c002462b05b2'],
 ['data/people/extractions/beiqishu/031.json','418688af563b4b1fb1dc60d7cd5e3800767c4e5a'],
 ['data/people/date-audits/beiqishu/031.json','626447abf8c62d89869268af2c22ed1bad731448'],
 ['data/people/editorial-decisions/beiqishu/031.json','27cf63af4e3291c36ca3820baa53ddfea8af0b6d']
])assert.equal(execFileSync('git',['rev-parse','HEAD:'+file],{encoding:'utf8'}).trim(),oid);
validateNewDateAuditReport(JSON.parse(fs.readFileSync('data/people/date-audits/beiqishu/031.json')),buildDateAuditPacket(scope.book,scope.chapter));
const registry=path.join(generated,'identity-dossiers',base),current=path.join(evidence,'current'),reconciled=path.join(evidence,'reconciled');
function native(file,...args){execFileSync(process.execPath,[file,...args],{stdio:'inherit'});}
native('scripts/prepare-people-chapter-identity.mjs','--book',scope.book,'--chapter',scope.chapter,'--source-revision',base,'--registry',registry,'--out',current);
native('scripts/reconcile-people-identity-reviews-worker.mjs','--current-plan',path.join(current,'plan.json'),'--source-revision',base,
 '--history',history,'--registry',registry,'--out',reconciled);
const receipt=JSON.parse(fs.readFileSync(path.join(reconciled,'reconciliation-receipt.json')));
const output=path.join(process.env.RUNNER_TEMP,'beiqishu031-native');
fs.mkdirSync(output,{recursive:true});
fs.copyFileSync(path.join(reconciled,'reconciliation-receipt.json'),path.join(output,'reconciliation-receipt.json'));
fs.copyFileSync(path.join(reconciled,'composition.json'),path.join(output,'composition.json'));
if(receipt.allCasesCovered){
 assert.equal(receipt.reviewedCases,52);
 const accepted=path.join(evidence,'031.json');
 native('scripts/record-people-chapter-identity-worker.mjs','--composition',path.join(reconciled,'composition.json'),
   '--source-revision',base,'--registry',registry,'--out',accepted);
 fs.copyFileSync(accepted,path.join(output,'031.json'));
}
