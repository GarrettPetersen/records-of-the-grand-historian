import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { validateEditorialSliceReturn } from './lib/people-editorial-slice-return.mjs';

const encode = data => Buffer.from(JSON.stringify(data));
const hash = bytes => `sha256:${createHash('sha256').update(bytes).digest('hex')}`;
const scope = 'mingshi/032';
const unitId = 's0008';
const zh = '僅存李謙之《議祿》。';
const proposalId = 'mingshi:032:r0004';
const pageBytes = encode({ scope, rows: [[unitId, zh, 'The old wording.', 'The literal wording.']] });
const binding = {
  scope, challenge: 'test-challenge', witnessSourceSha256: hash(pageBytes),
  sourceHash: hash('source'), extractionHash: hash('extraction'),
};
const decision = {
  id: proposalId, verdict: 'approve', reason: 'The text includes only the work titled Yilu.',
  witness: { unit: unitId, quote: '李謙之《議祿》' },
};
const unitJudgment = {
  id: unitId, verdict: 'revise', reason: 'The literal wording needs to retain the title.',
  witness: { unit: unitId, visibleUnit: true },
};
const supplemental = {
  unitId, field: 'literal', before: 'The literal wording.', after: 'Only Li Qian’s Yilu remains.',
  reason: 'This preserves the received title and its author.',
};
const resultBody = {
  reviewedBilingualUnits: [unitId], editorialDecisions: [decision, unitJudgment],
  supplementalEnglish: [supplemental], findings: [{ unitId, problem: 'The earlier title was missing.' }],
};

function input(response) {
  const rawBytes = encode(response);
  return {
    qualification: { ...binding, authors: ['owner'] },
    terminal: { providerStatus: 'finished', reviewerAgentId: 'reviewer', runId: 'run-test', rawSha256: hash(rawBytes) },
    pageBytes, rawBytes, proposals: [{ id: proposalId, unit: { id: unitId } }],
  };
}

test('accepts the exact nested and flat bindings and preserves separate proposal and unit judgments', () => {
  const nested = validateEditorialSliceReturn(input({ ...resultBody, binding }));
  const flat = validateEditorialSliceReturn(input({ ...resultBody, ...binding }));
  assert.deepEqual(nested.decisions, [decision]);
  assert.deepEqual(nested.unitJudgments, [unitJudgment]);
  assert.deepEqual(nested.supplementalEnglish, [supplemental]);
  assert.equal(nested.chapterApproval, false);
  assert.deepEqual({ ...nested, rawSha256: flat.rawSha256 }, flat);
});

test('rejects incorrect provenance, invented coverage, missing decisions and modified repairs', () => {
  assert.throws(() => validateEditorialSliceReturn(input({ ...resultBody, binding, scope: 'yuanshi/071' })), /Conflicting scope/);
  const altered = input({ ...resultBody, binding });
  assert.throws(() => validateEditorialSliceReturn({ ...altered, rawBytes: Buffer.from('{}') }), /response changed/);
  assert.throws(() => validateEditorialSliceReturn(input({ ...resultBody, binding, reviewedBilingualUnits: ['s0009'] })), /unit coverage/);
  assert.throws(() => validateEditorialSliceReturn(input({ ...resultBody, binding, editorialDecisions: [unitJudgment] })), /proposal decisions/);
  assert.throws(() => validateEditorialSliceReturn(input({
    ...resultBody, binding, supplementalEnglish: [{ ...supplemental, before: 'Invented wording.' }],
  })), /before-value mismatch/);
  assert.throws(() => validateEditorialSliceReturn(input({
    ...resultBody, binding, editorialDecisions: [{ ...decision, witness: { unit: unitId, quote: '李謙之《曆經》' } }],
  })), /Chinese witness/);
});

test('replays a revised proposal from the same reviewer’s exact supplemental replacement', () => {
  const revise = { ...decision, verdict: 'revise', after: null };
  const captured = input({ ...resultBody, binding, editorialDecisions: [revise] });
  captured.proposals[0].field = supplemental.field;
  captured.proposals[0].after = supplemental.before;
  const normalized = validateEditorialSliceReturn(captured);
  assert.deepEqual(normalized.decisions, [{ ...revise, after: supplemental.after }]);
  assert.deepEqual(normalized.revisionSources, [{ proposalId, unitId, field: supplemental.field }]);
  assert.throws(() => validateEditorialSliceReturn({
    ...captured, proposals: [{ ...captured.proposals[0], after: 'Unrelated wording.' }],
  }), /Missing exact replacement/);
});
