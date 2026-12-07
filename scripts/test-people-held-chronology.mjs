import { dateAuditItems } from './lib/people-date-audit.mjs';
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

test('a fresh independent reviewer can resume a composite hold with exact retained evidence', () => {
  const { input, historical } = fixture();
  const workers = [reviewer, 'second-reviewer'].map(agentId => ({
    agentId, name: agentId, independentOfExtractor: true, runId: 'original-' + agentId,
  }));
  historical.reviewer = { name: 'Two historical reviewers', independentOfExtractor: true, workers };
  input.historicalReportBytes = Buffer.from(encode(historical));
  const preflight = prepareHeldChronologyReview(input);
  assert.deepEqual(preflight.historicalReviewerAgentIds, [reviewer, 'second-reviewer']);
  assert.deepEqual(preflight.items.retained, ['hints-p003']);
  const review = freshReview(input);
  const capture = { agentId: 'fresh-independent', reviewerName: 'Fresh reviewer' };
  const { report } = compose(input, review, capture);
  assert.equal(report.status, 'audited');
  assert.equal(report.reviewer.agentId, capture.agentId);
  assert.equal(report.reviewer.name, capture.reviewerName);
  assert.deepEqual(report.reviewer.workers, workers);
  assert.deepEqual(report.itemChecks[2], historical.itemChecks[2]);
  assert.throws(() => compose(input, review, { ...capture, runId: workers[0].runId }), /every historical composite reviewer run/);
  assert.throws(() => compose(input, review, { ...capture, agentId: 'original-extractor' }), /independent of all candidate authors/);
  assert.throws(() => compose(input, review, { ...capture, reviewerName: '' }), /independent reviewer name/);
  assert.throws(() => compose(input, review, { ...capture, agentId: ' original-extractor ' }), /exact independent reviewer ID/);
  for (const invalid of [
    [workers[0], workers[0]],
    [workers[0], { ...workers[1], independentOfExtractor: false }],
    [workers[0], { ...workers[1], actualAgentId: 'different-identity' }],
    [workers[0], { ...workers[1], agentId: 'original-extractor' }],
  ]) {
    const prior = { ...historical, reviewer: { ...historical.reviewer, workers: invalid } };
    assert.throws(() => prepareHeldChronologyReview({ ...input, historicalReportBytes: Buffer.from(encode(prior)) }),
      /historical chronology reviewer|Identified independent workers/);
  }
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

function occurrenceFixture() {
  const { historical, input } = fixture();
  const units = input.previous.units;
  const previousExtraction = { ...input.previousExtraction, claims: [], people: [
    ['p001', ['Jia', '甲'], 'historical', 'Official'],
    ['p002', ['Yi', '乙'], 'historical', 'Official'],
    ['p003', ['Bing', '丙'], 'historical', 'Official'],
  ] };
  const currentExtraction = structuredClone(previousExtraction);
  currentExtraction.surfaces[0][4][0][1].push(1);
  const packet = { ...input.previous, ...dateAuditItems(previousExtraction) };
  const previous = { ...packet, extractionHash: sha256(JSON.stringify(previousExtraction)) };
  const current = { ...packet, extractionHash: sha256(JSON.stringify(currentExtraction)) };
  const approved = {
    ...historical, status: 'audited', extractionHash: previous.extractionHash, findings: [],
    reviewer: { name: 'Historical independent reviewer', independentOfExtractor: true },
    personChecks: [check('p001','s0001','甲'), check('p002','s0002','乙'), check('p003','s0003','丙')],
    itemChecks: [check('hints-p001','s0001','甲'), check('hints-p002','s0002','乙'), check('hints-p003','s0003','丙')],
    reviewedUnits: units.map(unit => unit.id),
  };
  return { ...input, previous, current, previousExtraction, currentExtraction,
    historicalReportBytes: Buffer.from(encode(approved)) };
}

test('approved chronology without an old provider ID can retain unchanged checks after occurrence-only edits', () => {
  const input = occurrenceFixture();
  const preflight = prepareHeldChronologyReview(input);
  assert.equal(preflight.kind, 'mention-occurrence-chronology-review-preflight');
  assert.deepEqual(preflight.unitsToReview, ['s0001']);
  assert.deepEqual(preflight.items, { retained: ['hints-p002','hints-p003'], review: ['hints-p001'], retired: [] });
  assert.deepEqual(preflight.people, { retained: ['p002','p003'], review: ['p001'], retired: [] });
  const review = { kind: 'mention-occurrence-chronology-independent-review', schemaVersion: 1,
    verdict: 'approved', preflightSha256: heldChronologyPreflightHash(preflight), reaffirmUnchangedSupportedChecks: true,
    reviewedUnitIds: preflight.unitsToReview, retiredItemIds: [], retiredPersonIds: [],
    summary: 'Fixture review explicitly verifies both occurrences for the focused person.',
    personChecks: [check('p001','s0001','甲')], itemChecks: [check('hints-p001','s0001','甲')] };
  const capture = { kind: 'verified-mention-occurrence-chronology-review-capture', reviewerName: 'Actual new reviewer' };
  assert.throws(() => compose(input, review), /kind|verified-mention-occurrence/);
  assert.throws(() => compose(input, review, { ...capture, agentId: 'original-owner' }), /independent/);
  const { report, receipt } = compose(input, review, capture);
  assert.equal(report.extractionHash, input.current.extractionHash);
  assert.equal(report.reviewer.name, capture.reviewerName);
  assert.deepEqual(report.itemChecks.slice(1), JSON.parse(input.historicalReportBytes).itemChecks.slice(1));
  assert.equal(receipt.publicationApproval, false);
});

test('approved chronology rejects source edits, altered claims and deleted occurrences', () => {
  const input = occurrenceFixture();
  const source = { ...input.current, units: input.current.units.map(unit => ({ ...unit, en: 'changed' })) };
  assert.throws(() => prepareHeldChronologyReview({ ...input, current: source }), /exact source units/);
  const currentExtraction = structuredClone(input.currentExtraction);
  currentExtraction.claims.push(['p001', 'attestation', {}, 'explicit', ['s0001']]);
  const current = { ...input.current, extractionHash: sha256(JSON.stringify(currentExtraction)) };
  assert.throws(() => prepareHeldChronologyReview({ ...input, current, currentExtraction }), /Only compact mention surfaces/);
  currentExtraction.claims.pop();
  currentExtraction.surfaces[0][4][0][1] = [1];
  current.extractionHash = sha256(JSON.stringify(currentExtraction));
  assert.throws(() => prepareHeldChronologyReview({ ...input, current, currentExtraction }), /occurrence additions/);
});
