import assert from 'node:assert/strict';
import test from 'node:test';
import { triageDateEvidence } from './lib/people-date-evidence-triage.mjs';

const scope = { book: 'fixture', chapter: '001', sourceHash: 'source', extractionHash: 'extraction' };
const date = { sourceDate: { text: '平元顥' }, westernYear: { era: 'AD', year: 529, precision: 'year' } };
const claim = (id, personId, evidence, value = date) => ({ id, personId, evidence, value, predicate: 'attestation' });
const packet = { ...scope, units: [{ id: 's0001', zh: '宴之幼孤，為母鄭氏教誨。' }, { id: 's0002', zh: '宴之從尒朱榮平元顥。' }],
  unitPeople: { s0001: ['p001', 'p002'], s0002: ['p001'] }, items: [
    claim('claim-1', 'p001', ['s0002']), claim('claim-2', 'p002', ['s0001', 's0002']),
    claim('claim-3', 'p003', ['s0001']), claim('claim-4', 'p003', ['s0001'], { undatedSourceAttestation: true }),
  ] };

test('surfaces split date and actor support and nearby anchors without changing the packet', () => {
  const original = structuredClone(packet);
  const result = triageDateEvidence(packet);
  assert.equal(result.datedClaims, 3);
  assert.deepEqual(result.findings.map(row => [row.itemId, row.hasDateText, row.hasPersonMention, row.nearbyDateUnits]), [
    ['claim-2', true, true, ['s0002']], ['claim-3', false, false, ['s0002']],
  ]);
  assert(result.findings.every(row => row.peopleUsingDateText === 3));
  assert.deepEqual(packet, original);
});

test('binds optional existing review summaries to the exact packet', () => {
  const report = { ...scope, itemChecks: ['claim-1', 'claim-2'].map(id => ({ id, verdict: 'supported',
    event: 'The prior report asserted ownership.', reason: 'Same reason.' })) };
  const findings = triageDateEvidence(packet, report).findings;
  assert.equal(findings[0].identicalReasonCount, 2);
  assert.equal(findings[0].verdict, 'supported');
  assert.equal(findings[1].identicalReasonCount, undefined);
  assert.throws(() => triageDateEvidence(packet, { ...report, extractionHash: 'old' }), /exact chapter packet/u);
});

test('surfaces unstructured Western dates in retrospective event actions as diagnostics', () => {
  const retrospective = (id, action, extra = {}) => ({ ...claim(id, 'p001', ['s0002'], {
    kind: 'retrospective-reference', action, ...extra,
  }), predicate: 'event-participation' });
  const focused = { ...packet, items: [
    retrospective('claim-180', 'A later temple dream traditionally dated AD 951.'),
    retrospective('claim-181', 'Honored in 951 AD and again in BC 1 and BC 1.'),
    retrospective('claim-182', 'A later honor with a structured date.', { dateContext: date }),
    retrospective('claim-183', 'A later honor in AD 529.', { dateContext: date }),
    retrospective('claim-184', 'A later honor with no precise year.'),
    { ...retrospective('claim-185', 'A bare reference to AD 951.'), predicate: 'attestation' },
  ] };
  const before = structuredClone(focused);
  const result = triageDateEvidence(focused);
  assert.deepEqual(result.proseDateFindings.map(row => [row.itemId, row.years, row.citedUnits]), [
    ['claim-180', ['AD 951'], ['s0002']],
    ['claim-181', ['951 AD', 'BC 1'], ['s0002']],
  ]);
  assert.deepEqual(focused, before);
});
