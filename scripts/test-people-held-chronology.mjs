import assert from 'node:assert/strict';
import { test } from 'node:test';
import { sha256 } from './lib/people-content.mjs';
import {
  composeHeldChronologyReview, heldChronologyPreflightHash, prepareHeldChronologyReview,
} from './lib/people-held-chronology.mjs';

const encode = value => JSON.stringify(value, null, 2) + '\n';
const reviewer = 'grokbot:reviewer';

function check(id, unit, quote, verdict = 'supported') {
  return { id, verdict, event: 'Historical witness for this person', reason: 'The quotation demonstrates this precise attributed appearance.',
    evidence: [{ unit, quote }] };
}

function fixture() {
  const units = ['甲及甲', '乙與丁', '丙'].map((zh, index) => ({
    id: 's000' + (index + 1), zh, en: zh, literal: zh,
  }));
  const beforeSurfaces = [
    ['p001', 'personal-name', 'zh', '甲', [['s0001', [0]]]],
    ['p002', 'personal-name', 'zh', '乙', [['s0002', [0]]]],
    ['p003', 'personal-name', 'zh', '丙', [['s0003', [0]]]],
  ];
  const afterSurfaces = [
    ['p001', 'personal-name', 'zh', '甲', [['s0001', [0, 1]]]],
    ['p004', 'personal-name', 'zh', '丁', [['s0002', [0]]]],
    beforeSurfaces[2],
  ];
  function inputs(surfaces) {
    const extraction = { schemaVersion: 2, run: { agentId: 'original-extractor' }, surfaces };
    const people = surfaces.map(([id]) => ({ id }));
    const packet = {
      book: 'jinshu', chapter: '001', units, people, auditVersion: 1,
      sourceHash: sha256(JSON.stringify(units)), extractionHash: sha256(JSON.stringify(extraction)),
      items: people.map(({ id }) => ({ id: 'hints-' + id, personId: id, predicate: 'active-date-hints', value: [], evidence: [] })),
      unitPeople: Object.fromEntries(surfaces.map(([id,,,, [[unit]]]) => [unit, [id]])),
    };
    return { packet, extraction };
  }
  const before = inputs(beforeSurfaces);
  const after = inputs(afterSurfaces);
  const historical = {
    schemaVersion: 1, auditVersion: 1, book: 'jinshu', chapter: '001', status: 'needs-revision',
    sourceHash: before.packet.sourceHash, extractionHash: before.packet.extractionHash,
    reviewer: { name: 'Independent reviewer', agentId: reviewer, runId: 'old-review', independentOfExtractor: true },
    reviewedAt: '2026-11-01T00:00:00Z', summary: 'The held report covers known issues and concrete source evidence.',
    reviewedUnits: units.map(unit => unit.id),
    personChecks: [check('p001','s0001','甲'), check('p002','s0002','乙','incorrect'), check('p003','s0003','丙')],
    itemChecks: [check('hints-p001','s0001','甲'), check('hints-p002','s0002','乙','incorrect'), check('hints-p003','s0003','丙')],
    findings: [{ items: ['p002','hints-p002'], problem: 'A preserved witness identifies the wrong person.',
      action: 'Correct speaker identity against the original words in this unit.' }],
    references: [],
  };
  return { historical, input: { previous: before.packet, current: after.packet,
    previousExtraction: before.extraction, currentExtraction: after.extraction,
    historicalReportBytes: Buffer.from(encode(historical)), authorAgentIds: ['original-owner'] } };
}

function freshReview(input) {
  const preflight = prepareHeldChronologyReview(input);
  return { kind: 'held-chronology-independent-review', schemaVersion: 1, verdict: 'approved',
    preflightSha256: heldChronologyPreflightHash(preflight), reaffirmUnchangedSupportedChecks: true,
    reviewedUnitIds: preflight.unitsToReview, retiredItemIds: preflight.items.retired, retiredPersonIds: preflight.people.retired,
    summary: 'The focused source review confirms the changed evidence and retains independently verified rows.',
    personChecks: [check('p001','s0001','甲'),check('p004','s0002','丁')],
    itemChecks: [check('hints-p001','s0001','甲'),check('hints-p004','s0002','丁')] };
}

function compose(input, review, captured = {}) {
  const bytes = Buffer.from(encode(review));
  return composeHeldChronologyReview(input, bytes, {
    kind: 'verified-held-chronology-review-capture', agentId: reviewer, runId: 'new-review',
    recordedAt: '2026-11-02T00:00:00Z', reviewSha256: sha256(bytes), ...captured,
  });
}

test('scopes same-person occurrence changes and retires only missing rows', () => {
  const { input } = fixture();
  assert.deepEqual(input.previous.unitPeople.s0001, input.current.unitPeople.s0001);
  const preflight = prepareHeldChronologyReview(input);
  assert.deepEqual(preflight.unitsToReview, ['s0001','s0002']);
  assert.deepEqual(preflight.items, { retained: ['hints-p003'], review: ['hints-p001','hints-p004'], retired: ['hints-p002'] });
  assert.deepEqual(preflight.people, { retained: ['p003'], review: ['p001','p004'], retired: ['p002'] });
  assert.equal(preflight.grantsDateApproval, false);
});

test('composes exact retained rows with independent checks and validates new evidence', () => {
  const { input, historical } = fixture();
  const review = freshReview(input);
  const { report, receipt } = compose(input, review);
  assert.equal(report.status, 'audited');
  assert.equal(report.extractionHash, input.current.extractionHash);
  assert.deepEqual(report.personChecks.find(row => row.id === 'p003'), historical.personChecks[2]);
  assert.equal(receipt.reportSha256, sha256(encode(report)));
  assert.equal(receipt.publicationApproval, false);
  assert.equal(JSON.parse(input.historicalReportBytes).status, 'needs-revision');
});

test('fails closed for omitted or extra work, altered source, forged evidence and self-review', () => {
  const { input } = fixture();
  const review = freshReview(input);
  assert.throws(() => compose(input,{ ...review, retiredPersonIds: [] }), /Retired person checks/u);
  assert.throws(() => compose(input,{ ...review, itemChecks: review.itemChecks.slice(1) }), /scope is incomplete/u);
  assert.throws(() => compose(input,{ ...review, personChecks: [...review.personChecks,check('p003','s0003','丙')] }), /scope is incomplete/u);
  assert.throws(() => compose(input,{ ...review, itemChecks: [check('hints-p001','s0001','偽'),review.itemChecks[1]] }), /not in its Chinese/u);
  assert.throws(() => compose(input,review,{ runId: 'old-review' }), /new exact retained reviewer run/u);
  assert.throws(() => compose({ ...input, authorAgentIds: [reviewer] },review), /independent of all candidate authors/u);
  const current = { ...input.current, units: input.current.units.map(unit => ({ ...unit, zh: '偽' })) };
  assert.throws(() => prepareHeldChronologyReview({ ...input, current }), /exact Chinese chapter/u);
});
