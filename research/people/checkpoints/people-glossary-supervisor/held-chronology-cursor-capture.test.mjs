import test from 'node:test';
import assert from 'node:assert/strict';
import { captureCursorChronologyReview, prepareCursorChronologyCapture } from './held-chronology-cursor-capture.mjs';

function fixture() {
  const preflight = { kind: 'held-chronology-review-preflight', scope: { book: 'songshu', chapter: '096' } };
  const { pending, prompt } = prepareCursorChronologyCapture({ preflight, reviewText: 'Review s0079 on this frozen candidate.' });
  const admission = { ...pending, agentId: 'retained-reviewer', runId: 'new-exact-run' };
  const response = {
    challenge: pending.challenge, verdict: 'approved', reaffirmUnchangedSupportedChecks: true,
    summary: 'Judgment belongs to the sealed input.', reviewedUnitIds: ['s0079'],
    retiredItemIds: [], retiredPersonIds: [], itemChecks: [], personChecks: [],
  };
  const run = {
    id: admission.runId, agentId: admission.agentId, status: 'finished',
    conversation: async () => [{ turn: { userMessage: { text: prompt } } }],
    get result() { return JSON.stringify(response); },
  };
  const args = { preflight, prompt, admission, getRun: async () => run };
  return { args, run, response };
}
test('Capture uses provider prompt and adds only host-owned transport fields', async () => {
  const { args, response } = fixture();
  const result = await captureCursorChronologyReview(args);
  const native = JSON.parse(result.reviewBytes);
  assert.equal(native.preflightSha256, args.admission.preflightSha256);
  assert.equal(native.summary, response.summary);
  assert.equal(native.challenge, undefined);
  assert.equal(result.grantsApproval, false);
});
for (const [label, mutate, message] of [
  ['changed preflight', f => { f.args.preflight.scope.chapter = '097'; }, /preflight changed/u],
  ['changed sent prompt', f => { f.args.prompt += '\nnew text'; }, /Prompt bytes/u],
  ['wrong reviewer', f => { f.run.agentId = 'other'; }, /another reviewer/u],
  ['wrong run', f => { f.run.id = 'other'; }, /another run/u],
  ['still active', f => { f.run.status = 'running'; }, /No completed/u],
  ['no exact provider prompt', f => { f.run.conversation = async () => []; }, /does not occur once/u],
  ['stale challenge', f => { f.response.challenge = '0000000000'; }, /challenge mismatch/u],
  ['model-stamped provenance', f => { f.response.preflightSha256 = f.args.admission.preflightSha256; }, /Unexpected review fields/u],
]) test('Reject ' + label, async () => {
  const f = fixture();
  mutate(f);
  await assert.rejects(captureCursorChronologyReview(f.args), message);
});
