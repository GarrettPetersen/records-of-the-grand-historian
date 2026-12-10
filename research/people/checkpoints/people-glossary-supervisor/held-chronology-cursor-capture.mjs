import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';

const digest = bytes => 'sha256:' + createHash('sha256').update(bytes).digest('hex');
const encode = value => JSON.stringify(value, null, 2) + '\n';
const modelFields = [
  'challenge', 'verdict', 'reaffirmUnchangedSupportedChecks', 'summary',
  'reviewedUnitIds', 'retiredItemIds', 'retiredPersonIds', 'itemChecks', 'personChecks',
];
const optionalFields = ['additionalReferences'];

export function prepareCursorChronologyCapture({ preflight, reviewText }) {
  assert.match(preflight.kind, /^[a-z-]+-review-preflight$/u);
  assert(typeof reviewText === 'string' && reviewText.trim(), 'Source review packet is required');
  const challenge = randomBytes(5).toString('hex');
  const prompt = [
    'Review the exact frozen source and decisions below. Return one JSON object with',
    modelFields.join(', ') + ', and additionalReferences if needed.',
    'Give specific source evidence and reasons. Account explicitly for the supplied unit and retirement scopes.',
    'Set reaffirmUnchangedSupportedChecks only if you independently ratify those carried judgments.',
    'Use an approved verdict only once the full supplied scope is supportable. Flag any remaining defects in the summary and check rows.',
    'No need to restate hashes, version, or kind. Include this exact challenge once: ' + challenge,
    '', reviewText,
  ].join('\n');
  return {
    prompt,
    pending: {
      challenge, promptSha256: digest(prompt), preflightSha256: digest(encode(preflight)),
    },
  };
}

export async function captureCursorChronologyReview({ preflight, prompt, admission, getRun, reviewerName, observedAt }) {
  assert.equal(digest(encode(preflight)), admission.preflightSha256, 'Native preflight changed after admission');
  assert.match(admission.challenge, /^[0-9a-f]{10}$/u, 'Invalid dispatch challenge');
  assert(prompt.includes('Include this exact challenge once: ' + admission.challenge), 'Prompt does not contain the admitted challenge');
  assert.equal(digest(prompt), admission.promptSha256, 'Prompt bytes changed after admission');
  const run = await getRun(admission.agentId, admission.runId);
  assert.equal(run.agentId, admission.agentId, 'Return belongs to another reviewer');
  assert.equal(run.id, admission.runId, 'Return belongs to another run');
  assert.equal(run.status, 'finished', 'No completed reviewer return');
  const turns = await run.conversation();
  assert.equal(turns.filter(row => row.turn?.userMessage?.text === prompt).length, 1,
    'Exact admitted prompt does not occur once in the provider run');

  const raw = run.result;
  assert(typeof raw === 'string' && raw.trim(), 'Missing exact provider return');
  const text = raw.trim().match(/^```(?:json)?\s*([\s\S]*?)\s*```$/u)?.[1] ?? raw;
  const response = JSON.parse(text);
  assert(response && typeof response === 'object' && !Array.isArray(response), 'Expected one review object');
  const keys = Object.keys(response);
  assert(modelFields.every(key => keys.includes(key)) &&
    keys.every(key => [...modelFields, ...optionalFields].includes(key)), 'Unexpected review fields');
  const { challenge, ...judgments } = response;
  assert.equal(challenge, admission.challenge, 'Return challenge mismatch');

  const reviewMode = preflight.kind.slice(0, -'-review-preflight'.length);
  const reviewBytes = encode({
    schemaVersion: 1, kind: reviewMode + '-independent-review',
    preflightSha256: admission.preflightSha256, ...judgments,
  });
  const capture = {
    kind: 'verified-' + reviewMode + '-review-capture',
    agentId: run.agentId, runId: run.id, reviewerName, recordedAt: observedAt, reviewSha256: digest(reviewBytes),
  };
  return { raw, rawSha256: digest(raw), reviewBytes, capture, grantsApproval: false };
}
