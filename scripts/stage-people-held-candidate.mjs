import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { captureGrokBotTranscript } from './capture-grokbot-transcript.mjs';
import { chapterOperation, digest, ownerDirectory } from './lib/people-chapter-owner.mjs';

const proposedOperations = new Set(['repair', 'patch', 'replace', 'remove', 'append']);
const inputNames = [
  'job', 'source', 'extraction', 'editorial', 'date-report', 'identity-review', 'input-seal',
];
const json = data => JSON.stringify(data, null, 2) + '\n';
const read = file => JSON.parse(fs.readFileSync(file));

function readPinned(root, pin) {
  const file = fs.realpathSync(path.resolve(root, pin.file));
  assert(file.startsWith(root + path.sep), 'Pinned recovery input is outside the repository');
  const bytes = fs.readFileSync(file);
  assert.equal(bytes.length, pin.bytes, 'Pinned recovery input length changed');
  assert.equal(digest(bytes), pin.sha256, 'Pinned recovery input digest changed');
  return bytes;
}

function bindMethod(root, methodFile, captureFile, transcriptDirectory) {
  const methodBytes = fs.readFileSync(methodFile);
  const method = JSON.parse(methodBytes);
  const capture = read(captureFile);
  assert.equal(method.kind, 'substantive-held-chapter-method-review');
  assert.equal(method.status, 'prepared-for-independent-method-review');
  assert.equal(method.applied, false);
  assert.equal(method.chapterApprovalGranted, false);
  const { held, evidence, jobId } = method;
  assert.equal(path.resolve(root, held.job.file), path.join(ownerDirectory(root, jobId), 'job.json'));
  const job = JSON.parse(readPinned(root, held.job));
  assert.equal(job.status, 'held');
  assert.equal(job.id, jobId);
  assert.equal(job.revision, held.revision);
  assert.equal(job.reviewRounds, held.reviewRounds);
  assert(job.circuitBreaker, 'The original job has no substantive hold');
  assert.equal(digest(JSON.stringify(job.circuitBreaker)), held.breakerSha256, 'The original breaker changed');
  assert.equal(job.reviewAgentId, method.retainReviewerAgentId);
  assert.equal(job.ownerAgentId, method.retainOwnerAgentId);
  assert.notEqual(job.reviewAgentId, job.ownerAgentId);
  assert(!job.authors.includes(job.reviewAgentId), 'Held-job reviewer is also an author');
  assert(job.reviewAgentId.startsWith('grokbot:'), 'This transport requires a retained Grok Bot reviewer');
  const terminal = captureGrokBotTranscript(transcriptDirectory, {
    agentId: job.reviewAgentId.slice('grokbot:'.length), requestId: capture.requestId,
    responseTimestamp: capture.responseTimestampMs,
  });
  assert.equal(terminal.responseSha256, capture.responseSha256);
  assert.equal(terminal.responseRaw, capture.responseRaw);
  assert.equal(terminal.responseSequence, capture.responseSequence);
  assert.equal(terminal.promptSequence, capture.promptSequence);
  assert.equal(capture.heldJobSha256, held.job.sha256);
  const fenced = terminal.responseRaw.match(/^\s*```(?:json)?\s*(\{.*\})\s*```\s*$/su);
  const approval = JSON.parse(fenced?.[1] ?? terminal.responseRaw);
  assert.deepEqual(approval, capture.response);
  assert.equal(approval.kind, 'independent-held-chapter-method-review');
  assert.equal(approval.verdict, 'approved-method-only');
  assert.equal(approval.scope, `${job.book}/${job.chapter}`);
  assert.equal(approval.scope, method.scope);
  assert.equal(approval.reviewerAgentId, job.reviewAgentId);
  assert.equal(approval.heldRevision, job.revision);
  assert.equal(approval.historicReviewRounds, job.reviewRounds);
  assert.equal(approval.methodSha256, digest(methodBytes));
  assert.equal(approval.ownerPatchSha256, evidence.ownerPatch.sha256);
  assert.equal(approval.writesAuthorized, false);
  assert.equal(approval.chapterApprovalGranted, false);
  const patch = JSON.parse(readPinned(root, evidence.ownerPatch));
  assert.equal(patch.job, jobId);
  assert.equal(patch.baseRevision, job.revision);
  assert.equal(patch.scope, approval.scope);
  assert.deepEqual(patch.inputPins, evidence.inputs, 'Reviewed method and patch disagree on held input pins');
  const inputs = Object.fromEntries(inputNames.map(name => {
    const bytes = fs.readFileSync(path.join(ownerDirectory(root, jobId), name + '.json'));
    assert.equal(digest(bytes), evidence.inputs[name], `Held ${name} changed`);
    return [name, bytes];
  }));
  return { approval, inputs, job, patch, terminal };
}

export function stageHeldRepair({ root, methodFile, captureFile, transcriptDirectory, out }) {
  root = fs.realpathSync(root);
  const { approval, inputs, job, patch, terminal } = bindMethod(root, methodFile, captureFile, transcriptDirectory);
  const output = path.resolve(out);
  const parent = fs.realpathSync(path.dirname(output));
  assert.equal(parent, path.join(root, 'data/people/generated/chapter-owners'),
    'Use a separate candidate directory beside the held job');
  assert(!fs.existsSync(output), 'Recovery candidate directory already exists');
  assert(Array.isArray(patch.toolCalls) && patch.toolCalls.length > 0 && patch.toolCalls.length <= 64);
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'people-held-repair-'));
  let staged;
  try {
    const shadow = ownerDirectory(scratch, job.id);
    fs.mkdirSync(shadow, { recursive: true, mode: 0o700 });
    fs.writeFileSync(path.join(shadow, 'job.json'), json({ ...job, status: 'working' }));
    for (const name of ['source', 'extraction']) {
      fs.writeFileSync(path.join(shadow, name + '.json'), inputs[name]);
    }
    for (const [offset, call] of patch.toolCalls.entries()) {
      const operation = call.tool.replace(/^chapter_/u, '');
      assert(proposedOperations.has(operation), 'Unknown operation in the reviewed owner patch');
      assert.equal(call.args.revision, job.revision + offset, 'Nonconsecutive reviewed revision');
      assert(operation === 'repair' || call.args.target === 'extraction', 'Recovery cannot write review or gate artifacts');
      const result = chapterOperation(scratch, job.id, 'owner', operation, call.args);
      assert.equal(result.revision, call.args.revision + 1);
      assert.equal(result.approvalGranted, false);
    }
    const result = read(path.join(shadow, 'job.json'));
    assert.deepEqual(result.circuitBreaker, job.circuitBreaker);
    assert.deepEqual(result.reviewHistory, job.reviewHistory);
    assert.equal(result.reviewRounds, job.reviewRounds);
    assert.deepEqual(result.repairs.slice(0, job.repairs.length), job.repairs);
    for (const name of ['source', 'extraction']) {
      const data = read(path.join(shadow, name + '.json'));
      assert.equal(digest(JSON.stringify(data)), patch.candidateDigests[name], `Replayed ${name} has unexpected content`);
    }
    for (const [name, bytes] of Object.entries(inputs)) {
      const current = fs.readFileSync(path.join(ownerDirectory(root, job.id), name + '.json'));
      assert(current.equals(bytes), `Held ${name} changed during replay`);
    }

    staged = fs.mkdtempSync(path.join(parent, '.held-repair-stage-'));
    for (const name of ['source.json', 'extraction.json', 'operations.jsonl']) {
      fs.copyFileSync(path.join(shadow, name), path.join(staged, name), fs.constants.COPYFILE_EXCL);
    }
    const receipt = {
      kind: 'staged-substantive-held-repair', schemaVersion: 1, scope: approval.scope, jobId: job.id,
      baseRevision: job.revision, candidateRevision: result.revision, historicalReviewRounds: job.reviewRounds,
      methodSha256: approval.methodSha256, ownerPatchSha256: approval.ownerPatchSha256,
      methodResponseSha256: terminal.responseSha256, reviewerAgentId: job.reviewAgentId, ownerAgentId: job.ownerAgentId,
      heldInputs: Object.fromEntries(Object.entries(inputs).map(([name, bytes]) => [name, digest(bytes)])),
      candidateFiles: Object.fromEntries(['source.json', 'extraction.json', 'operations.jsonl']
        .map(name => [name, digest(fs.readFileSync(path.join(staged, name)))])),
      newEnglishRepairs: result.repairs.slice(job.repairs.length),
      needsOriginalOwnerReconciliation: true, needsIndependentContentReview: true,
      chapterApprovalGranted: false, originalJobChanged: false,
    };
    fs.writeFileSync(path.join(staged, 'recovery-receipt.json'), json(receipt), { flag: 'wx', mode: 0o600 });
    assert(!fs.existsSync(output), 'Recovery candidate directory appeared during replay');
    fs.renameSync(staged, output);
    return receipt;
  } finally {
    fs.rmSync(scratch, { recursive: true, force: true });
    if (staged && fs.existsSync(staged)) fs.rmSync(staged, { recursive: true, force: true });
  }
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  const { values } = parseArgs({ options: {
    method: { type: 'string' }, capture: { type: 'string' }, out: { type: 'string' },
  } });
  assert(values.method && values.capture && values.out, 'Use --method METHOD --capture CAPTURE --out NEW_DIRECTORY');
  const support = process.env.GROKBOT_APP_SUPPORT_DIR ??
    path.join(os.homedir(), 'Library', 'Application Support', 'Grok Bot');
  const receipt = stageHeldRepair({
    root: process.cwd(), methodFile: values.method, captureFile: values.capture, out: values.out,
    transcriptDirectory: path.join(support, 'sand-client-persistence'),
  });
  console.log(json({ path: values.out, ...receipt }));
}
