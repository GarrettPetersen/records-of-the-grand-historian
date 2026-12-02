import assert from 'node:assert/strict';
import test from 'node:test';
import { inspectDateWitnessOverlap } from './screen-people-date-witness-overlap.mjs';

const year = { era: 'AD', year: 330, precision: 'year' };
const item = (id, value, evidence = ['s0208', 's0239']) => ({ id, personId: 'p093', value, evidence });
const check = (id, units, verdict = 'supported') => ({ id, verdict, evidence: units.map(unit => ({ unit })) });

test('flags a Western-dated event reviewed only against a different passage', () => {
  const packet = { items: [item('claim-747', { westernBounds: { onOrAfter: year } })] };
  assert.deepEqual(inspectDateWitnessOverlap(packet, [check('claim-747', ['s0235', 's0235'])]), {
    checked: 1,
    findings: [{ id: 'claim-747', personId: 'p093', claimUnits: ['s0208', 's0239'], reviewedUnits: ['s0235'] }],
  });
});

test('checks exact years and nested chronology and accepts an overlapping citation', () => {
  const packet = { items: [
    item('claim-1', { westernYear: year }),
    item('claim-2', { startDate: { westernInterval: { start: year, end: year } } }),
  ] };
  const result = inspectDateWitnessOverlap(packet, [
    check('claim-1', ['s0235', 's0208']),
    check('claim-2', ['s0235']),
  ]);
  assert.equal(result.checked, 2);
  assert.deepEqual(result.findings.map(finding => finding.id), ['claim-2']);
});

test('existing failures, unchecked items and items without concrete dates or source locators do not produce findings', () => {
  const packet = { items: [
    item('claim-1', { westernYear: year }),
    item('claim-2', { westernYear: year }),
    item('claim-3', { sourceDate: { text: '咸和初' } }),
    item('claim-4', { westernYear: year }, []),
  ] };
  assert.deepEqual(inspectDateWitnessOverlap(packet, [
    check('claim-1', ['s0235'], 'incorrect'),
    check('claim-3', ['s0235']),
    check('claim-4', ['s0235']),
  ]), { checked: 0, findings: [] });
});
