import { dateAuditItems } from './lib/people-date-audit.mjs';
import { applyDateRepairProposal } from './lib/people-date-workflow.mjs';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { sha256 } from './lib/people-content.mjs';
import {
  composeHeldChronologyReview, heldChronologyPreflightHash, prepareHeldChronologyReview,
  replayFocusedChronologyCuration,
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

test('undated source repairs reopen the affected person and preserve unrelated exact chronology', () => {
  const input = occurrenceFixture();
  input.previousExtraction.people[0][4] = { a: ['AD 400'] };
  const attestation = ['p001', 'attestation', { sourceDate: { text: '甲' },
    westernYear: { era: 'AD', year: 400, precision: 'year' } }, 'explicit', ['s0001']];
  input.previousExtraction.claims.push(attestation);
  input.previous = { ...input.previous, ...dateAuditItems(input.previousExtraction),
    extractionHash: sha256(JSON.stringify(input.previousExtraction)) };
  const report = JSON.parse(input.historicalReportBytes);
  report.extractionHash = input.previous.extractionHash;
  report.itemChecks.unshift(check('claim-1', 's0001', '甲'));
  input.historicalReportBytes = Buffer.from(encode(report));
  const replacement = ['p001', 'attestation', {
    undatedSourceAttestation: true, event: 'The chapter heading names Jia without an event date.',
  }, 'explicit', ['s0001']];
  const proposal = { book: 'jinshu', chapter: '001', sourceHash: input.previous.sourceHash,
    extractionHash: input.previous.extractionHash,
    changes: [{ kind: 'replace', id: 'claim-1', before: attestation, after: replacement,
      reason: 'The quoted heading names Jia without a date.' },
    { kind: 'hints', personId: 'p001', before: ['AD 400'], after: [], reason: 'Only a name in an undated chapter heading is attested.' }] };
  input.dateRepairProposal = proposal;
  input.currentExtraction = applyDateRepairProposal(input.previousExtraction, proposal, input.previous);
  input.current = { ...input.previous, ...dateAuditItems(input.currentExtraction),
    extractionHash: sha256(JSON.stringify(input.currentExtraction)) };
  const p = prepareHeldChronologyReview(input);
  assert.equal(p.kind, 'undated-attestation-chronology-review-preflight');
  assert.deepEqual(p.unitsToReview, ['s0001']);
  assert.deepEqual(p.items.review, ['claim-1', 'hints-p001']);
  assert.deepEqual(p.people.review, ['p001']);
  assert.equal(p.grantsDateApproval, false);
  const review = { ...freshReview(input), kind: 'undated-attestation-chronology-independent-review',
    personChecks: [check('p001', 's0001', '甲')],
    itemChecks: [check('claim-1', 's0001', '甲'), check('hints-p001', 's0001', '甲')] };
  const capture = { kind: 'verified-undated-attestation-chronology-review-capture', reviewerName: 'Independent reviewer' };
  const composed = compose(input, review, capture);
  assert.equal(composed.receipt.kind, 'staged-undated-attestation-chronology-composition');
  assert.equal(composed.report.extractionHash, input.current.extractionHash);
  assert.deepEqual(composed.report.personChecks.slice(1), report.personChecks.slice(1));
  assert.throws(() => compose(input, { ...review, personChecks: [] }, capture), /scope is incomplete/u);
  assert.throws(() => compose(input, review, { ...capture, agentId: 'original-owner' }), /independent/u);
  const wrongCandidate = structuredClone(input.currentExtraction);
  wrongCandidate.claims[0][4] = ['s0002'];
  assert.throws(() => prepareHeldChronologyReview({ ...input, currentExtraction: wrongCandidate }), /exact attestation repair proposal/u);
  const wrongReport = { ...report, status: 'needs-revision' };
  assert.throws(() => prepareHeldChronologyReview({ ...input, historicalReportBytes: Buffer.from(encode(wrongReport)) }),
    /already approved chronology report/u);
});

test('dated attestation repairs scope fresh review and require the newly cited date wording', () => {
  const input = occurrenceFixture();
  const before = ['p001', 'attestation', { sourceDate: { text: '甲' },
    westernYear: { era: 'AD', year: 400, precision: 'year' } }, 'explicit', ['s0001']];
  input.previousExtraction.claims.push(before);
  input.previousExtraction.people[0][4] = { a: ['AD 400'] };
  input.previous = { ...input.previous, ...dateAuditItems(input.previousExtraction),
    extractionHash: sha256(JSON.stringify(input.previousExtraction)) };
  const historical = JSON.parse(input.historicalReportBytes);
  historical.extractionHash = input.previous.extractionHash;
  historical.itemChecks.unshift(check('claim-1', 's0001', '甲'));
  input.historicalReportBytes = Buffer.from(encode(historical));
  const after = ['p001', 'attestation', { sourceDate: { text: '乙與丁' },
    westernYear: { era: 'AD', year: 401, precision: 'year' } }, 'explicit', ['s0001', 's0002']];
  input.dateRepairProposal = { book: 'jinshu', chapter: '001', sourceHash: input.previous.sourceHash,
    extractionHash: input.previous.extractionHash, changes: [
      { kind: 'replace', id: 'claim-1', before, after, reason: 'The primary citation establishes the corrected temporal witness.' },
      { kind: 'hints', personId: 'p001', before: ['AD 400'], after: ['AD 401'], reason: 'The active chronology follows the corrected temporal witness.' },
    ] };
  input.currentExtraction = applyDateRepairProposal(input.previousExtraction, input.dateRepairProposal, input.previous);
  input.current = { ...input.previous, ...dateAuditItems(input.currentExtraction),
    extractionHash: sha256(JSON.stringify(input.currentExtraction)) };
  const preflight = prepareHeldChronologyReview(input);
  assert.equal(preflight.kind, 'attestation-chronology-review-preflight');
  assert.deepEqual(preflight.unitsToReview, ['s0001', 's0002']);
  assert.deepEqual(preflight.dateWitnessRequirements, [{ id: 'claim-1', sourceDate: '乙與丁' }]);
  assert.deepEqual(preflight.people.review, ['p001']);
  const review = { ...freshReview(input), kind: 'attestation-chronology-independent-review',
    personChecks: [check('p001', 's0001', '甲')],
    itemChecks: [check('claim-1', 's0002', '乙與丁'), check('hints-p001', 's0001', '甲')] };
  const capture = { kind: 'verified-attestation-chronology-review-capture', reviewerName: 'Independent reviewer' };
  const composed = compose(input, review, capture);
  assert.deepEqual(composed.report.personChecks.slice(1), historical.personChecks.slice(1));
  assert.throws(() => compose(input, { ...review, itemChecks: [check('claim-1', 's0001', '甲'), review.itemChecks[1]] }, capture),
    /Missing new source-date witness/u);
  const external = { kind: 'external', url: 'https://example.org/annals', title: 'Parallel annals', quote: '乙與丁',
    sourceHash: sha256('乙與丁'), accessedAt: '2026-11-01', reason: 'The parallel account contains the stated calendar reference.' };
  assert.equal(compose(input, { ...review, itemChecks: [check('claim-1', 's0001', '甲'), review.itemChecks[1]],
    additionalReferences: [external] }, capture).report.references[0].sourceHash, external.sourceHash);
  assert.throws(() => compose(input, { ...review, additionalReferences: [{ ...external, sourceHash: sha256('偽') }] }, capture),
    /hash-pinned excerpt/u);
  assert.throws(() => compose(input, review, { ...capture, agentId: 'original-owner' }), /independent/u);
});

test('contextual corrections preserve the exact non-date event and require fresh source wording', () => {
  const input = occurrenceFixture();
  const before = { sourceDate: { text: '甲' }, westernYear: { era: 'AD', year: 400, precision: 'year' } };
  const after = { sourceDate: { text: '乙與丁' }, westernYear: { era: 'AD', year: 401, precision: 'year' } };
  const value = { kind: 'legal', role: 'agent', action: 'petitioned', dateContext: before };
  input.previousExtraction.claims.push(['p001', 'event-participation', value, 'explicit-event-contextual-date', ['s0001', 's0002']]);
  input.previous = { ...input.previous, ...dateAuditItems(input.previousExtraction),
    extractionHash: sha256(JSON.stringify(input.previousExtraction)) };
  const historical = JSON.parse(input.historicalReportBytes);
  historical.extractionHash = input.previous.extractionHash;
  historical.itemChecks.unshift(check('claim-1', 's0001', '甲'));
  input.historicalReportBytes = Buffer.from(encode(historical));
  input.dateRepairProposal = { book: 'jinshu', chapter: '001', sourceHash: input.previous.sourceHash,
    extractionHash: input.previous.extractionHash, changes: [{ kind: 'date-context', id: 'claim-1', before, after,
      reason: 'The primary citation establishes the corrected date for the same event.' }] };
  input.currentExtraction = applyDateRepairProposal(input.previousExtraction, input.dateRepairProposal, input.previous);
  input.current = { ...input.previous, ...dateAuditItems(input.currentExtraction),
    extractionHash: sha256(JSON.stringify(input.currentExtraction)) };
  const preflight = prepareHeldChronologyReview(input);
  assert.deepEqual(preflight.people.review, ['p001']);
  assert.deepEqual(preflight.dateWitnessRequirements, [{ id: 'claim-1', sourceDate: '乙與丁' }]);
  const altered = structuredClone(input.currentExtraction);
  altered.claims[0][2].action = 'investigated';
  assert.throws(() => prepareHeldChronologyReview({ ...input, currentExtraction: altered }), /exact attestation repair proposal/u);
});

test('source curation replays exact deletions and rebinds only surviving unchanged date checks', () => {
  const input = occurrenceFixture();
  const scope = { book: 'jinshu', chapter: '001' };
  Object.assign(input.previousExtraction, scope);
  const attestation = (person, text, year, unit) => [person, 'attestation', {
    sourceDate: { text }, westernYear: { era: 'AD', year, precision: 'year' },
  }, 'explicit', [unit]];
  const removed = attestation('p001', '甲', 399, 's0001');
  const dated = attestation('p001', '甲', 400, 's0001');
  const untouched = attestation('p002', '乙', 410, 's0002');
  input.previousExtraction.claims = [removed, dated, untouched];
  input.previous = { ...input.previous, ...dateAuditItems(input.previousExtraction),
    extractionHash: sha256(JSON.stringify(input.previousExtraction)) };
  const historical = JSON.parse(input.historicalReportBytes);
  historical.extractionHash = input.previous.extractionHash;
  historical.itemChecks.unshift(check('claim-1', 's0001', '甲'), check('claim-2', 's0001', '甲'), check('claim-3', 's0002', '乙'));
  input.historicalReportBytes = Buffer.from(encode(historical));
  input.dateRepairProposal = { ...scope, sourceHash: input.previous.sourceHash, extractionHash: input.previous.extractionHash,
    changes: [{ kind: 'replace', id: 'claim-2', before: dated, after: attestation('p001', '甲', 401, 's0001'),
      reason: 'The source witness independently establishes the corrected event date.' }] };
  const dateOnly = applyDateRepairProposal(input.previousExtraction, input.dateRepairProposal, input.previous);
  input.currentExtraction = { ...dateOnly, claims: dateOnly.claims.slice(1) };
  input.current = { ...input.previous, ...dateAuditItems(input.currentExtraction), extractionHash: sha256(JSON.stringify(input.currentExtraction)) };
  input.sourceCuration = { scope, beforeExtractionHash: sha256(JSON.stringify(dateOnly)), afterExtractionHash: input.current.extractionHash,
    claims: [{ ordinalBeforeEdit: 1, before: removed, after: null }], removedOccurrences: [], changedActiveHints: [] };
  const preflight = prepareHeldChronologyReview(input);
  assert.equal(preflight.kind, 'source-curation-chronology-review-preflight');
  assert.deepEqual(preflight.items.retired, ['claim-1']);
  assert.deepEqual(preflight.reboundItems, [{ id: 'claim-2', previousId: 'claim-3' }]);
  assert.deepEqual(preflight.dateWitnessRequirements, [{ id: 'claim-1', sourceDate: '甲' }]);
  const review = { ...freshReview(input), kind: 'source-curation-chronology-independent-review',
    personChecks: [check('p001', 's0001', '甲')],
    itemChecks: [check('claim-1', 's0001', '甲'), check('hints-p001', 's0001', '甲')] };
  const capture = { kind: 'verified-source-curation-chronology-review-capture', reviewerName: 'Independent reviewer' };
  const { report } = compose(input, review, capture);
  assert.deepEqual(report.itemChecks.find(row => row.id === 'claim-2'), { ...historical.itemChecks[2], id: 'claim-2' });
  assert.throws(() => replayFocusedChronologyCuration(dateOnly, { ...input.sourceCuration, afterExtractionHash: 'forged' }), /candidate seal/u);
  assert.throws(() => replayFocusedChronologyCuration(dateOnly, { ...input.sourceCuration,
    claims: [{ ordinalBeforeEdit: 1, before: untouched, after: null }] }), /stale source claim edit/u);
});

test('family-only curation carries unaffected chronology after claim ordinals move', () => {
  const input = occurrenceFixture();
  const scope = { book: 'jinshu', chapter: '001' };
  Object.assign(input.previousExtraction, scope);
  const relation = ['p001', 'family-relationship', { relation: 'spouse-of', personId: 'p002' }, 'uncertain', ['s0001']];
  const attestation = ['p003', 'attestation', { sourceDate: { text: '丙' },
    westernYear: { era: 'AD', year: 400, precision: 'year' } }, 'explicit', ['s0003']];
  input.previousExtraction.claims = [relation, attestation];
  input.previous = { ...input.previous, ...dateAuditItems(input.previousExtraction),
    extractionHash: sha256(JSON.stringify(input.previousExtraction)) };
  const historical = JSON.parse(input.historicalReportBytes);
  historical.extractionHash = input.previous.extractionHash;
  historical.itemChecks.unshift(check('claim-2', 's0003', '丙'));
  input.historicalReportBytes = Buffer.from(encode(historical));
  function removal(index) {
    const claims = input.previousExtraction.claims.filter((_, ordinal) => ordinal !== index);
    const currentExtraction = { ...input.previousExtraction, claims };
    const current = { ...input.previous, ...dateAuditItems(currentExtraction),
      extractionHash: sha256(JSON.stringify(currentExtraction)) };
    const sourceCuration = { scope, beforeExtractionHash: input.previous.extractionHash,
      afterExtractionHash: current.extractionHash, removedOccurrences: [], changedActiveHints: [],
      claims: [{ ordinalBeforeEdit: index + 1, before: input.previousExtraction.claims[index], after: null }] };
    return { ...input, current, currentExtraction, sourceCuration };
  }
  const candidate = removal(0);
  const preflight = prepareHeldChronologyReview(candidate);
  assert.deepEqual(preflight.reboundItems, [{ id: 'claim-1', previousId: 'claim-2' }]);
  assert.deepEqual(preflight.items, { retained: ['claim-1','hints-p003'], review: ['hints-p001','hints-p002'], retired: [] });
  assert.deepEqual(preflight.people, { retained: ['p003'], review: ['p001','p002'], retired: [] });
  const review = { ...freshReview(candidate), kind: 'source-curation-chronology-independent-review',
    personChecks: [check('p001', 's0001', '甲'), check('p002', 's0002', '乙')],
    itemChecks: [check('hints-p001', 's0001', '甲'), check('hints-p002', 's0002', '乙')] };
  const capture = { kind: 'verified-source-curation-chronology-review-capture', reviewerName: 'Independent reviewer' };
  const { report } = compose(candidate, review, capture);
  assert.deepEqual(report.itemChecks.find(row => row.id === 'claim-1'), { ...historical.itemChecks[0], id: 'claim-1' });
  assert.throws(() => prepareHeldChronologyReview(removal(1)), /cannot edit a different predicate/u);
});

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

test('an applied English correction reopens only its chronology dependencies', () => {
  const input = occurrenceFixture();
  input.englishEditorialRepair = true;
  input.previousExtraction.input = { unitCount: 3 };
  input.previousExtraction.translationRepairs = [];
  input.currentExtraction = structuredClone(input.previousExtraction);
  input.currentExtraction.translationRepairs = [
    ['s0001', 'idiomatic', '甲及甲', 'Jia and Jia', 'Fix the literalized name', 'high', 'applied'],
  ];
  input.previous = { ...input.previous, extractionHash: sha256(JSON.stringify(input.previousExtraction)) };
  const units = structuredClone(input.previous.units);
  units[0].en = 'Jia and Jia';
  input.current = { ...input.previous, units, sourceHash: sha256(JSON.stringify(units)),
    extractionHash: sha256(JSON.stringify(input.currentExtraction)) };
  const original = JSON.parse(input.historicalReportBytes);
  original.extractionHash = input.previous.extractionHash;
  input.historicalReportBytes = Buffer.from(encode(original));

  const plan = prepareHeldChronologyReview(input);
  assert.equal(plan.kind, 'english-editorial-chronology-review-preflight');
  assert.deepEqual(plan.unitsToReview, ['s0001']);
  assert.deepEqual(plan.items.review, ['hints-p001']);
  assert.deepEqual(plan.people.review, ['p001']);
  const review = { ...freshReview(input), kind: 'english-editorial-chronology-independent-review',
    itemChecks: [check('hints-p001', 's0001', '甲')], personChecks: [check('p001', 's0001', '甲')] };
  const capture = { kind: 'verified-english-editorial-chronology-review-capture', reviewerName: ' independent witness reviewer' };
  const { report } = compose(input, review, capture);
  assert.equal(report.sourceHash, input.current.sourceHash);
  assert.deepEqual(report.personChecks.slice(1), original.personChecks.slice(1));
  assert.deepEqual(report.itemChecks.slice(1), original.itemChecks.slice(1));
  assert.throws(() => compose(input, { ...review, personChecks: [] }, capture), /scope is incomplete/);

  const unrecordedSource = structuredClone(input.current);
  unrecordedSource.units[1].en = 'New unrecorded edit';
  assert.throws(() => prepareHeldChronologyReview({ ...input, current: unrecordedSource }), /exact applied English repairs/);
  const changedExtraction = structuredClone(input.currentExtraction);
  changedExtraction.surfaces[0][4][0][1].push(1);
  assert.throws(() => prepareHeldChronologyReview({ ...input, currentExtraction: changedExtraction }), /preserves every claim/);
});

test('withdraws a source-bound spurious person and requires independent review of the surviving subject', () => {
  const input = occurrenceFixture();
  const before = input.previousExtraction;
  before.book = 'jinshu';
  before.chapter = '001';
  before.input = { unitCount: 3 };
  before.translationRepairs = [];
  before.surfaces[1] = ['p002', 'kinship-reference', 'en', 'his father', [['s0001', [0]]]];
  before.people[0][4] = { r: ['p002'] };
  before.people[1].push({ r: ['p001'] }, [], [['family-member', 'strongly-inferred', ['s0001']]]);
  const previousUnits = structuredClone(input.previous.units);
  previousUnits[0].en = 'Jia and his father';
  const currentUnits = structuredClone(previousUnits);
  currentUnits[0].en = 'Jia';
  const after = structuredClone(before);
  after.people = after.people.filter(row => row[0] !== 'p002');
  after.people[0][4].r = [];
  after.surfaces = after.surfaces.filter(row => row[0] !== 'p002');
  after.translationRepairs.push(['s0001', 'idiomatic', 'Jia and his father', 'Jia',
    'The father is absent from the source', 'high', 'applied']);
  input.currentExtraction = after;
  const packet = (extraction, units, unitPeople) => ({
    ...input.previous, ...dateAuditItems(extraction), units, unitPeople,
    sourceHash: sha256(JSON.stringify(units)), extractionHash: sha256(JSON.stringify(extraction)),
  });
  input.previous = packet(before, previousUnits, { s0001: ['p001', 'p002'], s0002: [], s0003: ['p003'] });
  input.current = packet(after, currentUnits, { s0001: ['p001'], s0002: [], s0003: ['p003'] });
  const historical = JSON.parse(input.historicalReportBytes);
  historical.sourceHash = input.previous.sourceHash;
  historical.extractionHash = input.previous.extractionHash;
  input.historicalReportBytes = Buffer.from(encode(historical));
  input.sourceWithdrawal = { scope: { book: 'jinshu', chapter: '001' }, personId: 'p002',
    beforeExtractionHash: input.previous.extractionHash, afterExtractionHash: input.current.extractionHash };

  const preflight = prepareHeldChronologyReview(input);
  assert.deepEqual(preflight.people, { retained: ['p003'], review: ['p001'], retired: ['p002'] });
  assert.deepEqual(preflight.items, { retained: ['hints-p003'], review: ['hints-p001'], retired: ['hints-p002'] });
  assert.deepEqual(preflight.unitsToReview, ['s0001']);
  assert.equal(preflight.grantsDateApproval, false);
  const review = { ...freshReview(input), kind: 'source-withdrawal-chronology-independent-review',
    itemChecks: [check('hints-p001', 's0001', '甲')], personChecks: [check('p001', 's0001', '甲')] };
  const capture = { kind: 'verified-source-withdrawal-chronology-review-capture', reviewerName: 'Independent reviewer' };
  const { report } = compose(input, review, capture);
  assert.equal(report.extractionHash, input.current.extractionHash);
  assert.deepEqual(report.personChecks[1], historical.personChecks[2]);
  assert.throws(() => compose(input, { ...review, retiredPersonIds: [] }, capture), /Retired person checks/);

  const collateralEdit = structuredClone(after);
  collateralEdit.people[1][3] = 'Changed unrelated title';
  assert.throws(() => prepareHeldChronologyReview({ ...input, currentExtraction: collateralEdit }),
    /Candidate differs from the exact isolated person withdrawal/);
});

test('composes a date repair, family curation, and source withdrawal under one independent review', () => {
  const input = occurrenceFixture();
  const before = input.previousExtraction;
  Object.assign(before, { book: 'jinshu', chapter: '001', input: { unitCount: 3 }, translationRepairs: [] });
  before.people[0][4] = { a: ['AD 400'] };
  before.people[1].push({}, [], [['family-member', 'strongly-inferred', ['s0001']]]);
  before.surfaces[1] = ['p002', 'kinship-reference', 'en', 'his father', [['s0001', [0]]]];
  const originalDate = ['p001', 'attestation', { sourceDate: { text: '甲' },
    westernYear: { era: 'AD', year: 400, precision: 'year' } }, 'explicit', ['s0001']];
  const olderRelation = ['p001', 'family-relationship', { personId: 'p003' }, 'strongly-inferred', ['s0003']];
  const withdrawnRelation = ['p001', 'family-relationship', { personId: 'p002' }, 'strongly-inferred', ['s0001']];
  before.claims.push(olderRelation, originalDate, withdrawnRelation);
  const previousUnits = structuredClone(input.previous.units);
  previousUnits[0].en = 'Jia and his father';
  const currentUnits = structuredClone(previousUnits);
  currentUnits[0].en = 'Jia';
  const packet = (extraction, units, unitPeople) => ({
    ...input.previous, ...dateAuditItems(extraction), units, unitPeople,
    sourceHash: sha256(JSON.stringify(units)), extractionHash: sha256(JSON.stringify(extraction)),
  });
  input.previous = packet(before, previousUnits, { s0001: ['p001', 'p002'], s0002: [], s0003: ['p003'] });
  const historical = JSON.parse(input.historicalReportBytes);
  Object.assign(historical, { sourceHash: input.previous.sourceHash, extractionHash: input.previous.extractionHash });
  historical.itemChecks.unshift(check('claim-2', 's0001', '甲'));
  input.historicalReportBytes = Buffer.from(encode(historical));
  const scope = { book: 'jinshu', chapter: '001' };
  const correctedDate = ['p001', 'attestation', { sourceDate: { text: '乙與丁' },
    westernYear: { era: 'AD', year: 401, precision: 'year' } }, 'explicit', ['s0001', 's0002']];
  input.dateRepairProposal = {
    ...scope, sourceHash: input.previous.sourceHash, extractionHash: input.previous.extractionHash,
    changes: [
      { kind: 'replace', id: 'claim-2', before: originalDate, after: correctedDate,
        reason: 'The second passage gives the date for the same event.' },
      { kind: 'hints', personId: 'p001', before: ['AD 400'], after: ['AD 401'],
        reason: 'The active date follows the corrected source attestation.' },
    ],
  };
  const dateOnly = applyDateRepairProposal(before, input.dateRepairProposal, input.previous);
  const curated = structuredClone(dateOnly);
  curated.claims.shift();
  input.sourceCuration = {
    scope, beforeExtractionHash: sha256(JSON.stringify(dateOnly)), afterExtractionHash: sha256(JSON.stringify(curated)),
    claims: [{ ordinalBeforeEdit: 1, before: olderRelation, after: null }], removedOccurrences: [], changedActiveHints: [],
  };
  const after = structuredClone(curated);
  after.people = after.people.filter(([id]) => id !== 'p002');
  after.surfaces = after.surfaces.filter(([id]) => id !== 'p002');
  after.claims.pop();
  after.translationRepairs.push(['s0001', 'idiomatic', 'Jia and his father', 'Jia',
    'The father is absent from the source', 'high', 'applied']);
  input.currentExtraction = after;
  input.current = packet(after, currentUnits, { s0001: ['p001'], s0002: [], s0003: ['p003'] });
  input.sourceWithdrawal = {
    scope, personId: 'p002', beforeExtractionHash: sha256(JSON.stringify(curated)), afterExtractionHash: input.current.extractionHash,
  };

  const preflight = prepareHeldChronologyReview(input);
  assert.equal(preflight.kind, 'combined-source-chronology-review-preflight');
  assert.deepEqual(preflight.dateWitnessRequirements, [{ id: 'claim-1', sourceDate: '乙與丁' }]);
  assert.deepEqual(preflight.items.retired, ['hints-p002']);
  assert.deepEqual(preflight.people.retired, ['p002']);
  const quotes = { 'claim-1': ['s0002', '乙與丁'], p001: ['s0001', '甲'], p003: ['s0003', '丙'] };
  const review = { ...freshReview(input), kind: 'combined-source-chronology-independent-review',
    itemChecks: preflight.items.review.map(id => check(id, ...quotes[id.replace(/^hints-/, '')])),
    personChecks: preflight.people.review.map(id => check(id, ...quotes[id])) };
  const capture = { kind: 'verified-combined-source-chronology-review-capture', reviewerName: 'Independent reviewer' };
  assert.equal(compose(input, review, capture).report.extractionHash, input.current.extractionHash);
  assert.throws(() => compose(input, { ...review, itemChecks: review.itemChecks.map(row =>
    row.id === 'claim-1' ? check(row.id, 's0001', '甲') : row) }, capture), /Missing new source-date witness for claim-1/);
  assert.throws(() => prepareHeldChronologyReview({ ...input,
    sourceWithdrawal: { ...input.sourceWithdrawal, beforeExtractionHash: input.previous.extractionHash } }));
});

function weakHeadingFixture() {
  const names = [...'甲乙丙丁戊己庚辛壬癸'];
  const people = names.map((name, index) => ({id: 'p' + String(index + 1).padStart(3, '0'), name}));
  const units = ['卷首', ...names].map((zh, index) => ({id:'s' + String(index + 1).padStart(4, '0'), zh, en:zh, literal:zh}));
  const extraction = {schemaVersion:2, run:{agentId:'original-extractor'},
    people:people.map(({id,name})=>[id,[name,name],'historical','Official']),
    claims:[], surfaces:people.map(({id,name},index)=>[id,'personal-name','zh',name,[[units[index+1].id,[0]]]])};
  const packet = {book:'jinshu',chapter:'001',units,auditVersion:1,...dateAuditItems(extraction),
    sourceHash:sha256(JSON.stringify(units)),extractionHash:sha256(JSON.stringify(extraction)),
    unitPeople:Object.fromEntries(people.map(({id},index)=>[units[index+1].id,[id]]))};
  const actual = (id,index) => check(id,units[index+1].id,names[index]);
  const heading = id => check(id,'s0001','卷首');
  const historical = {
    schemaVersion:1,auditVersion:1,book:packet.book,chapter:packet.chapter,status:'audited',
    sourceHash:packet.sourceHash,extractionHash:packet.extractionHash,
    reviewer:{name:'Original independent reviewer',agentId:reviewer,runId:'old-review',independentOfExtractor:true},
    reviewedAt:'2026-11-01T00:00:00Z',summary:'Original chronology retained the accepted extraction and covered all people.',
    reviewedUnits:units.map(row=>row.id), findings:[],references:[],
    personChecks:people.map(({id},index)=>index<8?heading(id):actual(id,index)),
    itemChecks:people.map(({id},index)=>actual('hints-'+id,index)),
  };
  const input = {previous:packet,current:packet,previousExtraction:extraction,currentExtraction:extraction,
    historicalReportBytes:Buffer.from(encode(historical)),authorAgentIds:['original-extractor']};
  return {input,historical,people,actual};
}

test('reopens only weak heading witnesses on an unchanged chapter and preserves exact supported checks', () => {
  const {input,historical,people,actual}=weakHeadingFixture();
  const preflight=prepareHeldChronologyReview(input);
  assert.equal(preflight.kind,'witness-recovery-chronology-review-preflight');
  assert.deepEqual(preflight.people.review,people.slice(0,8).map(row=>row.id));
  assert.deepEqual(preflight.people.retained,['p009','p010']);
  assert.equal(preflight.items.retained.length,10);
  assert.deepEqual(preflight.items.review,[]);
  assert.equal(preflight.unitsToReview.length,9);
  assert.equal(preflight.grantsDateApproval,false);
  const review={kind:'witness-recovery-chronology-independent-review',schemaVersion:1,verdict:'approved',
    preflightSha256:heldChronologyPreflightHash(preflight),reaffirmUnchangedSupportedChecks:true,
    reviewedUnitIds:preflight.unitsToReview,retiredItemIds:[],retiredPersonIds:[],itemChecks:[],
    personChecks:people.slice(0,8).map(({id},index)=>actual(id,index)),
    summary:'Source-specific Chinese witnesses replace the concentrated heading evidence.'};
  const capture={kind:'verified-witness-recovery-chronology-review-capture',reviewerName:'Independent reviewer'};
  const {report}=compose(input,review,capture);
  assert.equal(report.extractionHash,historical.extractionHash);
  assert.deepEqual(report.itemChecks,historical.itemChecks);
  assert.deepEqual(report.personChecks.slice(8),historical.personChecks.slice(8));
  assert.throws(()=>compose(input,{...review,personChecks:historical.personChecks.slice(0,8)},capture),/absent from their cited witnesses/u);
  assert.throws(()=>compose(input,{...review,personChecks:review.personChecks.slice(1)},capture),/scope is incomplete/u);
  const changed={...input.current,unitPeople:{}};
  assert.throws(()=>prepareHeldChronologyReview({...input,current:changed}),/same exact chronology packet/u);
});

test('source title correction retains dates and scopes independent review to the actual title', () => {
  const input = occurrenceFixture();
  const previous = input.previousExtraction;
  const displayTitle = '甲';
  const evidence = ['s0001'];
  const oldLabel = ['p001', ['Son of Duke', displayTitle], 'historical', 'Royal relative', { a: [] },
    [[{ kind: 'title', zh: displayTitle }, 'explicit', evidence],
     [{ kind: 'descriptive-kinship', zh: '公甲' }, 'strongly-inferred', evidence]],
  ];
  previous.people[0] = oldLabel;
  previous.surfaces[0][1] = 'title-reference';
  const extractionHash = sha256(JSON.stringify(previous));
  input.previous = { ...input.previous, ...dateAuditItems(previous), extractionHash };
  const historical = JSON.parse(input.historicalReportBytes);
  historical.extractionHash = extractionHash;
  input.historicalReportBytes = Buffer.from(encode(historical));
  const revised = structuredClone(oldLabel);
  revised[1][0] = 'Person mentioned by title';
  revised[5].pop();
  function correction(after) {
    const currentExtraction = structuredClone(previous);
    currentExtraction.people[0] = after;
    const current = { ...input.previous, ...dateAuditItems(currentExtraction),
      extractionHash: sha256(JSON.stringify(currentExtraction)) };
    return { ...input, current, currentExtraction, sourceTitleCorrection: {
      scope: { book: 'jinshu', chapter: '001' }, beforeExtractionHash: extractionHash,
      afterExtractionHash: current.extractionHash,
      edits: [{ personId: 'p001', before: oldLabel, after }],
    } };
  }
  const candidate = correction(revised);
  const preflight = prepareHeldChronologyReview(candidate);
  assert.equal(preflight.kind, 'source-title-chronology-review-preflight');
  assert.deepEqual(preflight.unitsToReview, evidence);
  assert.deepEqual(preflight.items.review, ['hints-p001']);
  assert.deepEqual(preflight.people.retained, ['p002', 'p003']);
  const review = { ...freshReview(candidate), kind: 'source-title-chronology-independent-review',
    personChecks: [check('p001', 's0001', displayTitle)],
    itemChecks: [check('hints-p001', 's0001', displayTitle)] };
  const { report } = compose(candidate, review,
    { kind: 'verified-source-title-chronology-review-capture', reviewerName: 'Independent reviewer' });
  assert.deepEqual(report.itemChecks.slice(1), historical.itemChecks.slice(1));
  assert.equal(report.extractionHash, candidate.current.extractionHash);
  const roleChange = structuredClone(revised);
  roleChange[3] = 'Invented office';
  assert.throws(() => prepareHeldChronologyReview(correction(roleChange)), /unrelated metadata/u);
  const droppedOccurrence = structuredClone(candidate);
  droppedOccurrence.historicalReportBytes = candidate.historicalReportBytes;
  droppedOccurrence.currentExtraction.surfaces.shift();
  droppedOccurrence.current.extractionHash = sha256(JSON.stringify(droppedOccurrence.currentExtraction));
  droppedOccurrence.sourceTitleCorrection.afterExtractionHash = droppedOccurrence.current.extractionHash;
  assert.throws(() => prepareHeldChronologyReview(droppedOccurrence), /exact title-name correction/u);
  assert.throws(() => prepareHeldChronologyReview({ ...candidate, englishEditorialRepair: true }), /isolated chronology/u);
});
