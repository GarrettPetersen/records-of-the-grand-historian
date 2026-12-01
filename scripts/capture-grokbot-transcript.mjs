import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

const base32 = 'abcdefghijklmnopqrstuvwxyz234567';
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/u;
const digest = text => 'sha256:' + createHash('sha256').update(text).digest('hex');

function persistenceKey(filename) {
  const encoded = filename.slice(0, -'.blob'.length);
  const bytes = [];
  let pending = 0;
  let bits = 0;
  for (const char of encoded) {
    const value = base32.indexOf(char);
    if (value < 0) return '';
    pending = (pending << 5) | value;
    bits += 5;
    if (bits >= 8) {
      bits -= 8;
      bytes.push(pending >> bits);
      pending &= (1 << bits) - 1;
    }
  }
  return Buffer.from(bytes).toString('utf8');
}

function readDispatch(directory, { agentId, requestId, dispatchReceipt }) {
  if (!uuid.test(agentId ?? '')) throw new Error('A bare Grok Bot agent UUID is required');
  if (Boolean(requestId) === Boolean(dispatchReceipt) || (requestId && !uuid.test(requestId)) ||
      (dispatchReceipt && !/^grokbot-\d+-\d+$/u.test(dispatchReceipt))) {
    throw new Error('Supply exactly one request UUID or exact dispatch receipt token');
  }
  const files = fs.readdirSync(directory).filter(name =>
    name.endsWith('.blob') && persistenceKey(name).endsWith(`.transcript.replicas.${agentId}`));
  if (files.length === 0) return null;
  if (files.length !== 1) throw new Error(`Expected one cached agent transcript, found ${files.length}`);
  const transcript = JSON.parse(fs.readFileSync(path.join(directory, files[0]), 'utf8')).value;
  if (!Array.isArray(transcript?.entries) || !Number.isSafeInteger(transcript.persistedAt)) {
    throw new Error('Cached transcript is malformed');
  }
  const prompts = transcript.entries.filter(entry => entry.role === 'user' && typeof entry.content === 'string' &&
    (requestId ? entry.requestId === requestId :
      entry.content.split(/\r?\n/u).includes(`Dispatch receipt: ${dispatchReceipt}`)));
  if (prompts.length === 0) return null;
  if (prompts.length !== 1 || !uuid.test(prompts[0].requestId)) {
    throw new Error('The exact dispatch prompt is missing or ambiguous in the cached transcript');
  }
  const [prompt] = prompts;
  const entries = transcript.entries.filter(entry => entry.requestId === prompt.requestId);
  if (entries.some(entry => !Number.isSafeInteger(entry.seq) || !Number.isSafeInteger(entry.timestampMs)) ||
      new Set(entries.map(entry => entry.seq)).size !== entries.length) {
    throw new Error('Cached request has invalid or repeated sequence metadata');
  }
  if (prompt.timestampMs > transcript.persistedAt) throw new Error('Cached prompt is newer than its transcript');
  return { prompt, entries, persistedAt: transcript.persistedAt };
}

export function findGrokBotDispatch(directory, options) {
  const dispatch = readDispatch(directory, options);
  if (!dispatch) return null;
  return {
    requestId: dispatch.prompt.requestId,
    promptTimestamp: dispatch.prompt.timestampMs,
    persistedAt: dispatch.persistedAt,
  };
}

export function captureGrokBotTranscript(directory, { agentId, requestId, dispatchReceipt, responseTimestamp }) {
  if (!Number.isSafeInteger(responseTimestamp) || responseTimestamp <= 0) {
    throw new Error('Supply the observed terminal activity timestamp in milliseconds');
  }
  const dispatch = readDispatch(directory, { agentId, requestId, dispatchReceipt });
  if (!dispatch) throw new Error('The exact dispatch prompt is missing or ambiguous in the cached transcript');
  const { prompt, entries, persistedAt } = dispatch;
  const response = entries.reduce((latest, entry) => entry.seq > latest.seq ? entry : latest);
  const raw = response.message?.content;
  if (response.seq <= prompt.seq || response.timestampMs !== responseTimestamp ||
      response.timestampMs < prompt.timestampMs || response.timestampMs > persistedAt ||
      response.message?.type !== 'text' || typeof raw !== 'string' || !raw.trim() || response.isStreaming === true) {
    throw new Error('No complete text matches the observed terminal activity for this request');
  }
  return {
    agentId: `grokbot:${agentId}`, requestId: prompt.requestId,
    promptSequence: prompt.seq, responseSequence: response.seq, responseTimestamp,
    persistedAt, cachedPromptSha256: digest(prompt.content),
    responseSha256: digest(raw), responseRaw: raw,
  };
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  const { values } = parseArgs({ options: {
    'agent-id': { type: 'string' }, 'request-id': { type: 'string' },
    'dispatch-receipt': { type: 'string' }, 'response-timestamp': { type: 'string' },
    out: { type: 'string' },
  } });
  if (!values.out) throw new Error('Supply --out to preserve the capture without printing transcript text');
  const support = process.env.GROKBOT_APP_SUPPORT_DIR ??
    path.join(os.homedir(), 'Library', 'Application Support', 'Grok Bot');
  const capture = captureGrokBotTranscript(path.join(support, 'sand-client-persistence'), {
    agentId: values['agent-id'], requestId: values['request-id'], dispatchReceipt: values['dispatch-receipt'],
    responseTimestamp: Number(values['response-timestamp']),
  });
  fs.writeFileSync(values.out, JSON.stringify(capture, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
  const { responseRaw, ...metadata } = capture;
  console.log(JSON.stringify({ ...metadata, path: values.out, responseBytes: Buffer.byteLength(responseRaw) }));
}
