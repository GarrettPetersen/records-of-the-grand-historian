import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { buildDateAuditPacket,validateNewDateAuditReport } from '../../scripts/lib/people-date-audit.mjs';
import { chapterIdentityInputs } from '../../scripts/lib/people-chapter-identity.mjs';
import { reconcile } from './retained-reconcile.mjs';

const scope={book:'songshu',chapter:'004'};
const evidence=path.resolve('data/people/generated/songshu004-retained-recovery');
fs.mkdirSync(evidence);
const sourcePacketSha256='1e409f8707eec9854b5f579fb38d859b7d5083ffc57933e222cb496d5574c1ae';
const transportSha256='f26a1f6a004a656e4132394bca28e42e46b8a6e86fae8285a1db4949639a8672';
const reportSha256='53585e0fd118d2706c7967559f292b099b9f7fe864e1b36dd65dd5990d0b244c';
const author='bc-ffd56550-baf7-4075-a207-d8169a680054';
const reviewer='bc-4cd17482-e936-451d-b36a-df99d6c7f01b';
const runId='run-7ea8cf08-e89b-4f66-a3ea-c055184985a6';
const repo=process.env.GITHUB_REPOSITORY;
const base='research/people/checkpoints/campaign-audited-transport-20261124/songshu-004/';
const sha=bytes=>createHash('sha256').update(bytes).digest('hex');
function contents(filename,revision,digest){
  const bytes=execFileSync('gh',['api','-H','Accept: application/vnd.github.raw+json',
    'repos/'+repo+'/contents/'+base+filename+'?ref='+revision],{maxBuffer:10*1024*1024});
  assert.equal(sha(bytes),digest);
  return bytes;
}
const prepRevision='20ca96bfd47f37bb9174189eded0ad311eb63bdf';
const prep=JSON.parse(contents('preparation-receipt.json',prepRevision,'edf988051c96087893b442fc7fb40ef241829ccb8e7217830eedb723bbe8d6cb'));
assert.deepEqual(chapterIdentityInputs(scope.book,scope.chapter),prep.inputs);
assert.equal(prep.sourcePacketSha256,sourcePacketSha256);
assert.equal(prep.transportSha256,transportSha256);
const packet=path.join(process.env.RUNNER_TEMP,'songshu004-original-packet.json');
const packetBytes=fs.readFileSync(packet);
assert.equal(sha(packetBytes),sourcePacketSha256);
assert.deepEqual(JSON.parse(packetBytes).authorAgentIds,[author]);
const transport=path.join(evidence,'transport.json');
const transportBytes=contents('transport-packet.json',prepRevision,transportSha256);
fs.writeFileSync(transport,transportBytes,{flag:'wx'});
const report=path.join(evidence,'report.json');
const reportBytes=contents('independent-identity-report.json','7ac99498a0ee75cbb9f6a6eae9ff02db8ab63791',reportSha256);
const result=JSON.parse(reportBytes);
assert.equal(result.reviewer.agentId,reviewer);
assert.equal(result.planFingerprint,prep.planFingerprint);
assert.deepEqual(new Set(result.reviews.map(row=>row.caseId)),new Set(JSON.parse(transportBytes).reviewCases.map(row=>row.caseId)));
fs.writeFileSync(report,reportBytes,{flag:'wx'});
const job=path.join(evidence,'capture.json');
fs.writeFileSync(job,JSON.stringify({schemaVersion:1,kind:'captured-independent-identity-review',phase:'report-recorded', scope,
  agentId:reviewer,runId,sourcePacketSha256,transportSha256,reportSha256,authorAgentIds:[author]},null,2)+'\n',{flag:'wx'});
const history=path.join(evidence,'history.json');
fs.writeFileSync(history,JSON.stringify([{packet,transport,report,job,transportPolicy:prep.transportPolicy}],null,2)+'\n',{flag:'wx'});
validateNewDateAuditReport(JSON.parse(fs.readFileSync('data/people/date-audits/songshu/004.json')),buildDateAuditPacket(scope.book,scope.chapter));
reconcile(scope,evidence,history,30);
