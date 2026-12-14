import assert from 'node:assert/strict';
import test from 'node:test';
import {assembleOwnerRepairChain} from './lib/people-owner-repair-chain.mjs';

const unitId = 's0020';
const field = 'idiomatic';
const repair = (before, after, reason) => ({unitId, field, before, after, reason, confidence: 'high'});
const initial = 'Appointed by the ministry.';
const corrected = 'Appointed by the Department of State Affairs.';
const earlier = 'Clarify the historical office.';
const current = 'Restore the independently requested source reading.';
const journal = [
  repair(initial, corrected, earlier),
  repair(corrected, initial, 'Restore the sealed intermediate wording.'),
  repair(initial, corrected, current),
];
const row = reason => [unitId, field, initial, corrected, reason, 'high', 'applied'];

test('a compiled repair can bind to a later occurrence of the same wording', () => {
  const first = assembleOwnerRepairChain({journal, manualRows: []});
  assert.deepEqual(first.rows, [row(current)]);
  assert.deepEqual(assembleOwnerRepairChain({journal, manualRows: first.rows}), {
    rows: first.rows, appended: [], missing: [],
  });
});

test('a repeated source transition still requires an attributable reason', () => {
  assert.throws(
    () => assembleOwnerRepairChain({journal, manualRows: [row('An unrecorded explanation.')]}),
    /reason is bound to neither/,
  );
});
