import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import { captureGrokBotTranscript, findGrokBotDispatch } from './capture-grokbot-transcript.mjs';

const agentId = '11111111-1111-4111-8111-111111111111';
const requestId = '22222222-2222-4222-8222-222222222222';
const otherRequest = '33333333-3333-4333-8333-333333333333';
const dispatchReceipt = 'grokbot-26-1780000000000';
const responseTimestamp = 1780000000050;
const raw = '```json\n{"verdict":"approved-method-only","evidence":"中文"}\n```';
const prompt = { seq: 1, timestampMs: responseTimestamp - 50, role: 'user', requestId,
  content: `Review the candidate.\n\nDispatch receipt: ${dispatchReceipt}` };
const response = { seq: 3, timestampMs: responseTimestamp, requestId,
  message: { type: 'text', content: raw } };

function encodedFilename(key) {
  const bits = [...Buffer.from(key)].map(byte => byte.toString(2).padStart(8, '0')).join('');
  const alphabet = 'abcdefghijklmnopqrstuvwxyz234567';
  return bits.match(/.{1,5}/gu).map(group => alphabet[parseInt(group.padEnd(5, '0'), 2)]).join('') + '.blob';
}

function fixture(t, entries) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'grokbot-transcript-test-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const transcript = 'sand.client.slice.account.test.transcript.replicas.' + agentId;
  fs.writeFileSync(path.join(directory, encodedFilename(transcript)),
    JSON.stringify({ value: { entries, persistedAt: responseTimestamp + 10 } }));
  fs.writeFileSync(path.join(directory, encodedFilename('sand.client.slice.account.test.last-roster')), 'unrelated');
  return directory;
}

test('captures exact UTF-8 return instead of the truncated roster preview', t => {
  const directory = fixture(t, [
    prompt, { ...response, seq: 2, timestampMs: responseTimestamp - 10, message: { type: 'text', content: '{' } },
    response, { ...response, seq: 4, timestampMs: responseTimestamp + 1, requestId: otherRequest },
  ]);
  const options = { agentId, responseTimestamp };
  const capture = captureGrokBotTranscript(directory, { ...options, requestId });
  assert.deepEqual(capture, captureGrokBotTranscript(directory, { ...options, dispatchReceipt }));
  assert.equal(capture.promptSequence, 1);
  assert.equal(capture.responseSequence, 3);
  assert.equal(capture.responseRaw, raw);
  assert.equal(capture.responseSha256, 'sha256:' + createHash('sha256').update(raw).digest('hex'));
});

test('acknowledges a dispatch only when the exact user prompt is in the assigned transcript', t => {
  const unrelatedPrompt = { ...prompt, content: 'Other work.', requestId: otherRequest };
  const agentResponse = { ...response, message: { type: 'text', content: prompt.content } };
  const absent = fixture(t, [unrelatedPrompt, agentResponse]);
  assert.equal(findGrokBotDispatch(absent, { agentId, dispatchReceipt }), null);

  const present = fixture(t, [unrelatedPrompt, { ...prompt, seq: 2 }]);
  assert.equal(findGrokBotDispatch(present, { agentId: otherRequest, dispatchReceipt }), null);
  assert.deepEqual(findGrokBotDispatch(present, { agentId, dispatchReceipt }), {
    requestId, promptTimestamp: prompt.timestampMs, persistedAt: responseTimestamp + 10,
  });
});

test('refuses an intermediate entry or changed terminal activity timestamp', t => {
  const directory = fixture(t, [prompt, response, {
    ...response, seq: 4, timestampMs: responseTimestamp + 1, isStreaming: true,
  }]);
  assert.throws(() => captureGrokBotTranscript(directory, { agentId, requestId, responseTimestamp }),
    /No complete text matches/u);
  assert.throws(() => captureGrokBotTranscript(directory, { agentId, requestId, responseTimestamp: responseTimestamp + 1 }),
    /No complete text matches/u);
});

test('fails closed on missing or duplicate dispatch prompts', t => {
  const directory = fixture(t, [prompt, response, { ...prompt, seq: 4, requestId: otherRequest }]);
  assert.throws(() => captureGrokBotTranscript(directory, { agentId, dispatchReceipt, responseTimestamp }),
    /prompt is missing or ambiguous/u);
  assert.throws(() => findGrokBotDispatch(directory, { agentId, dispatchReceipt }),
    /prompt is missing or ambiguous/u);
  assert.throws(() => captureGrokBotTranscript(directory, { agentId, dispatchReceipt: 'grokbot-26-123', responseTimestamp }),
    /prompt is missing or ambiguous/u);
});
