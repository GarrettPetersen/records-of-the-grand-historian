import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { actionableDateAuditItems, buildDateAuditPacket, composeRetrospectiveDateAuditContinuation, dateAuditDiagnostics, dateAuditItems, dateAuditStatus, inspectDateAuditRecoveryScope, prepareRetrospectiveDateAuditContinuation, recordDateAudit, reserveFreshRetrospectiveDateReviewer, validateDateAuditReport, validateNewDateAuditReport } from './lib/people-date-audit.mjs';
import { reconcileRetrospectiveExtraction } from './lib/people-reception-reconciliation.mjs';
import { sha256, writeJsonAtomic } from './lib/people-content.mjs';
import { westernBoundsErrors, boundedDateLabel } from './lib/people-date-values.mjs';
import { personLifeSummary, formatPersonWesternYear, inferredPersonBirthYear } from './lib/people-presentation.mjs';
import { peopleCatalogIsComplete, peopleCatalogIsPublishable } from './lib/people-publication.mjs';

const year = n => ({ era: n < 0 ? 'BC' : 'AD', year: Math.abs(n), precision: 'year' });
test('catalog completion requires date approval independently of extraction', () => {
  const stats = { missingChapters: 0, legacyChapters: 0, legacyLocalPeople: 0, pendingTranslationRepairs: 0, identityReviewPendingChapters: 0, dateAuditPendingChapters: 1 };
  assert.equal(peopleCatalogIsComplete(stats), false);
  assert.equal(peopleCatalogIsComplete({ ...stats, dateAuditPendingChapters: 0 }), true);
  delete stats.dateAuditPendingChapters;
  assert.throws(() => peopleCatalogIsComplete(stats), /invalid dateAuditPendingChapters/);
});

test('publication requires the complete catalog, not merely extracted records', () => {
  const blockers = {
    missingChapters: 1,
    legacyChapters: 0,
    legacyLocalPeople: 0,
    pendingTranslationRepairs: 0,
    identityReviewPendingChapters: 0,
    dateAuditPendingChapters: 1,
  };
  assert.equal(peopleCatalogIsPublishable({ people: [{}], complete: false, stats: blockers }), false);
  const complete = {
    ...blockers,
    missingChapters: 0,
    dateAuditPendingChapters: 0,
  };
  assert.equal(peopleCatalogIsPublishable({ people: [{}], complete: true, stats: complete }), true);
  assert.equal(peopleCatalogIsPublishable({ people: [{}], complete: false, stats: complete }), false);
});
function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'people-dates-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const options = { dataDir: path.join(root, 'data'), peopleDir: path.join(root, 'people') };
  const source = { content: [{ sentences: [{ id: 's0001', zh: '甲卒。', translation: 'Jia died.' }] }] };
  const extraction = { schemaVersion: 2, book: 'fixture', chapter: '001', run: { model: 'extractor' },
    people: [['p001', ['Jia', '甲'], 'historical', 'Official', { a: ['before AD 472'] }]],
    claims: [['p001', 'death', { dateContext: { sourceDate: { text: 'before accession' }, westernBounds: { before: year(472) } } }, 'inferred', ['s0001']]] };
  const sourceFile = path.join(options.dataDir, 'fixture/001.json');
  const extractionFile = path.join(options.peopleDir, 'extractions/fixture/001.json');
  writeJsonAtomic(sourceFile, source);
  writeJsonAtomic(extractionFile, extraction);
  const packet = buildDateAuditPacket('fixture', '001', options);
  const evidence = [{ unit: 's0001', quote: '甲卒' }];
  const check = id => ({ id, verdict: 'supported', event: 'Jia died before the accession.', reason: 'Fixture interpretation, not an assertion about a historical individual.', evidence });
  const report = { schemaVersion: 1, auditVersion: 1, book: 'fixture', chapter: '001',
    sourceHash: packet.sourceHash, extractionHash: packet.extractionHash, status: 'audited',
    reviewer: { name: 'Independent fixture reviewer', independentOfExtractor: true }, reviewedAt: '2026-09-12T12:00:00Z',
    summary: 'Complete test fixture for independent date approval.', reviewedUnits: ['s0001'],
    itemChecks: packet.items.map(item => check(item.id)), personChecks: [check('p001')], findings: [], references: [] };
  return { options, source, extraction, sourceFile, extractionFile, packet, report };
}

test('missing reports are unaudited; complete source checks can approve', t => {
  const f = fixture(t);
  assert.equal(dateAuditStatus('fixture', '001', f.options).status, 'un-audited');
  assert.equal(recordDateAudit(f.report, f.options).status, 'audited');
});

test('retrospective continuation preflight retains complete historical evidence without approving current input', t => {
  const f = fixture(t);
  const historical = structuredClone(f.extraction);
  historical.run.agentId = 'fixture-extractor';
  historical.claims.push(['p001', 'event-participation', { kind: 'posthumous-reference', action: 'honored',
    dateContext: { westernYear: year(480) } }, 'explicit', ['s0001']]);
  const { candidate: current } = reconcileRetrospectiveExtraction(historical);
  const packet = buildDateAuditPacket('fixture', '001', { ...f.options, extraction: historical });
  const historicReport = { ...f.report, extractionHash: packet.extractionHash,
    itemChecks: packet.items.map(item => ({ ...f.report.itemChecks[0], id: item.id })) };
  const bytes = Buffer.from(JSON.stringify(historicReport) + '\n');
  const input = { book: 'fixture', chapter: '001', source: f.source, historicalExtraction: historical,
    currentExtraction: current, historicalReportBytes: bytes };
  assert.throws(() => validateDateAuditReport(historicReport, packet), /invalid temporal geometry or reception ownership/);
  const receipt = prepareRetrospectiveDateAuditContinuation(input);
  assert.deepEqual(receipt.changes.map(change => change.id), ['claim-2']);
  assert.equal(receipt.historicalReportSha256, sha256(bytes));
  assert.equal(receipt.grantsDateApproval, false);
  assert.equal(receipt.needsFreshIndependentReview, true);
  assert.equal(receipt.unchanged.dateItems, 2);
  assert.equal(receipt.changes[0].after[2].kind, 'retrospective-reference');
  const altered = structuredClone(current);
  altered.claims[1][2].dateContext.westernYear = year(481);
  assert.throws(() => prepareRetrospectiveDateAuditContinuation({ ...input, currentExtraction: altered }), /exact retrospective vocabulary migration/);
  const incomplete = { ...historicReport, personChecks: [] };
  assert.throws(() => prepareRetrospectiveDateAuditContinuation({ ...input, historicalReportBytes: JSON.stringify(incomplete) }), /Person checks.*complete chapter/);
  const reference = { kind: 'chapter', book: 'other', chapter: '001', unit: 's0001', quote: '甲卒',
    sourceHash: sha256('甲卒。'), reason: 'A cross-source reference in the fixture.' };
  const referenced = { ...input, historicalReportBytes: JSON.stringify({ ...historicReport, references: [reference] }) };
  assert.throws(() => prepareRetrospectiveDateAuditContinuation(referenced), /Historical date reference changed or is unavailable/);
  assert.equal(prepareRetrospectiveDateAuditContinuation({ ...referenced, loadReferenceChapter: () => f.source }).grantsDateApproval, false);
  assert.equal(dateAuditStatus('fixture', '001', f.options).status, 'un-audited');

  const preflightHash = sha256(JSON.stringify(receipt));
  const continuation = { schemaVersion: 1, kind: 'retrospective-date-continuation-review', preflightHash,
    verdict: 'approved', retainUnchangedChecks: true,
    summary: 'Independently reviewed the revised reception and reaffirmed the retained chapter coverage.',
    itemChecks: [{ ...historicReport.itemChecks.find(item => item.id === 'claim-2'),
      event: 'The later recognition is separate from Jia’s lifetime.' }] };
  const compose = (review, captureChanges) => {
    const reviewBytes = Buffer.from(JSON.stringify(review) + '\n');
    return composeRetrospectiveDateAuditContinuation(input, reviewBytes, {
      schemaVersion: 1, kind: 'captured-independent-retrospective-date-review', preflightHash,
      reviewSha256: sha256(reviewBytes), reviewerName: 'Independent fixture continuation reviewer',
      agentId: 'fixture-continuation-reviewer', runId: 'fixture-run-1', recordedAt: '2026-09-12T13:00:00Z', ...captureChanges,
    });
  };
  const staged = compose(continuation);
  const currentPacket = buildDateAuditPacket('fixture', '001', { ...f.options, extraction: current });
  assert.doesNotThrow(() => validateDateAuditReport(staged.report, currentPacket));
  assert.equal(staged.receipt.canonicalWrites, 0);
  assert.deepEqual(staged.report.itemChecks.find(check => check.id === 'claim-2'), continuation.itemChecks[0]);
  assert.deepEqual(staged.report.itemChecks.filter(check => check.id !== 'claim-2'), historicReport.itemChecks.filter(check => check.id !== 'claim-2'));
  assert.deepEqual(staged.report.personChecks, historicReport.personChecks);
  assert.deepEqual(JSON.parse(bytes), historicReport);
  assert.throws(() => compose(continuation, { agentId: 'fixture-extractor' }), /extraction author cannot independently approve/);
  assert.throws(() => compose(continuation, { recordedAt: historicReport.reviewedAt }), /must be newer/);
  assert.throws(() => compose(continuation, { reviewSha256: sha256('altered') }), /mismatched independent retrospective review capture/);
  assert.throws(() => compose({ ...continuation, retainUnchangedChecks: false }), /retained chapter coverage required/);
  assert.throws(() => compose({ ...continuation, itemChecks: [] }), /Retrospective changed checks.*complete chapter/);
  assert.equal(dateAuditStatus('fixture', '001', f.options).status, 'un-audited');

  const legacy = structuredClone(historical);
  legacy.run.chunks = [{ chunkId: '001', agentId: null }];
  const { candidate: migratedLegacy } = reconcileRetrospectiveExtraction(legacy);
  const legacyReport = { ...historicReport, reviewedAt: '2020-01-01T00:00:00Z', extractionHash: sha256(JSON.stringify(legacy)) };
  const legacyInput = { ...input, historicalExtraction: legacy, currentExtraction: migratedLegacy,
    historicalReportBytes: Buffer.from(JSON.stringify(legacyReport)) };
  const reservation = reserveFreshRetrospectiveDateReviewer(legacyInput);
  const sealed = Buffer.from(JSON.stringify(reservation) + '\n');
  const freshReview = Buffer.from(JSON.stringify({ ...continuation, preflightHash: reservation.preflightHash }));
  const capture = { schemaVersion: 1, kind: 'captured-independent-retrospective-date-review', preflightHash: reservation.preflightHash,
    reviewSha256: sha256(freshReview), reviewerName: 'New independent fixture reviewer', agentId: 'new-fixture-agent', runId: 'new-fixture-run',
    recordedAt: new Date(Date.parse(reservation.reservedAt) + 100).toISOString() };
  const freshCreation = { provider: 'cursor-sdk', method: 'Agent.create', agentId: capture.agentId, reservationSha256: sha256(sealed),
    observedAt: new Date(Date.parse(reservation.reservedAt) + 50).toISOString() };
  assert.throws(() => composeRetrospectiveDateAuditContinuation(legacyInput, freshReview, capture), /identity required for every chunk/);
  const fresh = composeRetrospectiveDateAuditContinuation(legacyInput, freshReview, { ...capture, freshAgentCreation: freshCreation }, sealed);
  assert.equal(fresh.report.reviewer.agentId, capture.agentId);
  assert.deepEqual(fresh.receipt.freshAgentCreation, freshCreation);
  for (const altered of [{ method: 'Agent.resume' }, { observedAt: reservation.reservedAt }, { reservationSha256: sha256('other file') }]) {
    assert.throws(() => composeRetrospectiveDateAuditContinuation(legacyInput, freshReview,
      { ...capture, freshAgentCreation: { ...freshCreation, ...altered } }, sealed), /pre-creation reservation/);
  }
  assert.throws(() => composeRetrospectiveDateAuditContinuation(legacyInput, freshReview,
    { ...capture, agentId: 'fixture-extractor', freshAgentCreation: { ...freshCreation, agentId: 'fixture-extractor' } }, sealed), /known extraction author/);
  assert.equal(dateAuditStatus('fixture', '001', f.options).status, 'un-audited');
});

for (const field of ['reviewedUnits', 'itemChecks', 'personChecks']) {
  test(`approval requires all ${field}`, t => {
    const f = fixture(t); f.report[field].pop();
    assert.throws(() => validateDateAuditReport(f.report, f.packet), /complete chapter/);
  });
}

test('approval rejects forged quotes, duplicate IDs, failed checks and self-review', t => {
  const f = fixture(t);
  let r = structuredClone(f.report); r.itemChecks[0].evidence[0].quote = '乙卒';
  assert.throws(() => validateDateAuditReport(r, f.packet), /Chinese source/);
  r = structuredClone(f.report); r.itemChecks.push(r.itemChecks[0]);
  assert.throws(() => validateDateAuditReport(r, f.packet), /duplicate/);
  r = structuredClone(f.report); r.itemChecks[0].verdict = 'incorrect';
  assert.throws(() => validateDateAuditReport(r, f.packet), /finding/);
  r = structuredClone(f.report); r.reviewer.independentOfExtractor = false;
  assert.throws(() => validateDateAuditReport(r, f.packet), /separate source reviewer/);
});

test('approval reports every missing item-event ownership field together', t => {
  const f = fixture(t);
  const r = structuredClone(f.report);
  r.itemChecks.forEach(check => { delete check.event; });
  assert.throws(() => validateDateAuditReport(r, f.packet), error =>
    /Event ownership must be substantive text for: claim-1, hints-p001/.test(error.message));
});

test('approval reports all invalid item and person reasons without changing inputs', t => {
  const f = fixture(t);
  f.report.itemChecks[0].reason = 'Too short';
  delete f.report.itemChecks[1].reason;
  f.report.personChecks[0].reason = null;
  const before = JSON.stringify({ report: f.report, packet: f.packet });
  assert.throws(() => validateDateAuditReport(f.report, f.packet), {
    message: 'Reason for claim-1 must be substantive text; Reason for hints-p001 must be substantive text; Reason for p001 must be substantive text',
  });
  assert.equal(JSON.stringify({ report: f.report, packet: f.packet }), before);
});

test('approval keeps trimmed reason minimum and rejects nonstrings', t => {
  const f = fixture(t);
  for (const reason of [' '.repeat(30), `  ${'x'.repeat(19)}  `, 12345678901234567890, {}, [], null, undefined]) {
    f.report.itemChecks[0].reason = reason;
    assert.throws(() => validateDateAuditReport(f.report, f.packet), {
      message: 'Reason for claim-1 must be substantive text',
    });
  }
});

test('approval returns the same valid report without trimming or changing inputs', t => {
  const f = fixture(t);
  f.report.itemChecks[0].reason = `  ${'x'.repeat(20)}  `;
  const before = JSON.stringify({ report: f.report, packet: f.packet });
  assert.equal(validateDateAuditReport(f.report, f.packet), f.report);
  assert.equal(JSON.stringify({ report: f.report, packet: f.packet }), before);
});

test('source edits, extraction edits, removals and protocol changes invalidate approval', t => {
  const f = fixture(t); recordDateAudit(f.report, f.options);
  f.source.content[0].sentences[0].translation = 'Changed translation.';
  writeJsonAtomic(f.sourceFile, f.source);
  assert.equal(dateAuditStatus('fixture', '001', f.options).status, 'stale');
  f.source.content[0].sentences[0].translation = 'Jia died.';
  writeJsonAtomic(f.sourceFile, f.source);
  f.extraction.people[0][4].a = ['AD 472'];
  writeJsonAtomic(f.extractionFile, f.extraction);
  assert.equal(dateAuditStatus('fixture', '001', f.options).status, 'stale');
  fs.unlinkSync(f.extractionFile);
  assert.equal(dateAuditStatus('fixture', '001', f.options).status, 'stale');
  writeJsonAtomic(f.extractionFile, { ...f.extraction, people: f.extraction.people.map(p => [...p.slice(0, 4), { a: ['before AD 472'] }]) });
  writeJsonAtomic(path.join(f.options.peopleDir, 'date-audits/fixture/001.json'), { ...f.report, auditVersion: 0 });
  assert.equal(dateAuditStatus('fixture', '001', f.options).status, 'stale');
});

test('failed partial audits persist findings; replacement archives history', t => {
  const f = fixture(t);
  const failed = { ...f.report, status: 'needs-revision', personChecks: [], itemChecks: [], reviewedUnits: [],
    findings: [{ items: ['p001'], problem: 'The evidence belongs to a different person.', action: 'Read the named subject and correct the ownership.' }] };
  assert.equal(recordDateAudit(failed, f.options).status, 'needs-revision');
  recordDateAudit(f.report, f.options);
  assert.equal(fs.readdirSync(path.join(f.options.peopleDir, 'date-audit-history/fixture/001')).length, 1);
});

test('research holds cannot receive date approval', t => {
  const f = fixture(t);
  f.extraction.claims[0][2] = { dateContext: { sourceDate: { text: 'first year' }, unresolved: true, unresolvedReason: 'The ruler and reign are not established by this unit.' } };
  writeJsonAtomic(f.extractionFile, f.extraction);
  const packet = buildDateAuditPacket('fixture', '001', f.options);
  f.report.extractionHash = packet.extractionHash;
  assert.throws(() => validateDateAuditReport(f.report, packet), /Unresolved chronology/);
});

test('reversed intervals are audit blockers, never automatically swapped', t => {
  const f = fixture(t);
  f.packet.items[0].value = { westernInterval: { start: year(202), end: year(195) } };
  assert.equal(dateAuditDiagnostics(f.packet)[0].item, 'claim-1');
  assert.throws(() => validateDateAuditReport(f.report, f.packet), /invalid temporal geometry/);
  assert.equal(f.packet.items[0].value.westernInterval.start.year, 202);
});

test('cross-chapter evidence is pinned and edits invalidate approval', t => {
  const f = fixture(t);
  const ref = path.join(f.options.dataDir, 'fixture/002.json');
  writeJsonAtomic(ref, f.source);
  f.report.references = [{ book: 'fixture', chapter: '002', unit: 's0001', quote: '甲卒', sourceHash: sha256('甲卒。'), reason: 'Independent source passage corroborates this event.' }];
  recordDateAudit(f.report, f.options);
  f.source.content[0].sentences[0].zh = '甲未卒。'; writeJsonAtomic(ref, f.source);
  assert.equal(dateAuditStatus('fixture', '001', f.options).status, 'stale');
});

test('external reference excerpts must carry correct hashes', t => {
  const f = fixture(t);
  const ref = { kind: 'external', url: 'https://example.org/chronology', title: 'Fixture chronology', quote: 'A short fixture excerpt.', reason: 'This is a test reference, not historical evidence.', accessedAt: f.report.reviewedAt, sourceHash: sha256('A short fixture excerpt.') };
  f.report.references = [ref]; validateDateAuditReport(f.report, f.packet);
  ref.quote = 'Altered excerpt';
  assert.throws(() => validateDateAuditReport(f.report, f.packet), /hash-pinned/);
});

test('nested dates, ages, undated life claims and every active hint enter the audit', () => {
  const result = dateAuditItems({ schemaVersion: 2, people: [['p001', ['Jia'], 'historical', 'Official', {}]], claims: [
    ['p001', 'age', { age: 43 }, 'explicit', ['s0001']],
    ['p001', 'death', { cause: 'execution' }, 'explicit', ['s0001']],
    ['p001', 'office', { startDate: { westernYear: year(445) } }, 'explicit', ['s0001']],
    ['p001', 'role', { roleId: 'official' }, 'explicit', ['s0001']],
  ] });
  assert.deepEqual(result.items.map(i => i.id), ['claim-1', 'claim-2', 'claim-3', 'hints-p001']);
});

test('fresh retrospective reservation refuses weak inherited witnesses before dispatch', t => {
  const f = fixture(t);
  const historical = structuredClone(f.extraction);
  for (let i = 2; i <= 10; i++) {
    historical.people.push(['p' + String(i).padStart(3, '0'), ['Fixture ' + i], 'historical', 'Official', {}]);
  }
  historical.claims.push(['p001', 'event-participation', { kind: 'posthumous-reference', action: 'honored',
    dateContext: { westernYear: year(480) } }, 'explicit', ['s0001']]);
  const { candidate: currentExtraction } = reconcileRetrospectiveExtraction(historical);
  const packet = buildDateAuditPacket('fixture', '001', { ...f.options, extraction: historical });
  const report = { ...f.report, extractionHash: packet.extractionHash,
    itemChecks: packet.items.map(item => ({ ...f.report.itemChecks[0], id: item.id })),
    personChecks: packet.people.map(person => ({ ...f.report.personChecks[0], id: person.id })) };
  const input = { book: 'fixture', chapter: '001', source: f.source, historicalExtraction: historical, currentExtraction,
    historicalReportBytes: Buffer.from(JSON.stringify(report)) };
  const preflight = prepareRetrospectiveDateAuditContinuation(input);
  assert.equal(preflight.changes.length, 1);
  assert.throws(() => reserveFreshRetrospectiveDateReviewer(input),
    /Retained chronology witnesses require source-specific repair before reservation: 10 people citing s0001/);
  assert.equal(dateAuditStatus('fixture', '001', f.options).status, 'un-audited');
});

test('candidate scope aggregates unique incorrect items across every audit finding', () => {
  const report = {
    itemChecks: [
      { id: 'claim-1', verdict: 'incorrect' },
      { id: 'hints-p023', verdict: 'incorrect' },
      { id: 'hints-p065', verdict: 'incorrect' },
      { id: 'hints-p067', verdict: 'incorrect' },
      { id: 'hints-p004', verdict: 'research-blocked' },
    ],
    findings: [
      { items: ['claim-1', 'hints-p023'] },
      { items: ['hints-p023', 'hints-p065', 'hints-p067', 'hints-p004', 'p023'] },
    ],
  };
  assert.deepEqual(actionableDateAuditItems(report), ['claim-1', 'hints-p023', 'hints-p065', 'hints-p067']);
});

test('one-sided bounds preserve direction, inclusion and the BC/AD boundary', () => {
  assert.deepEqual(westernBoundsErrors({ before: year(472) }), []);
  assert.deepEqual(westernBoundsErrors({ after: year(-1), onOrBefore: year(1) }), []);
  assert.ok(westernBoundsErrors({ after: year(479), before: year(479) }).length);
  assert.ok(westernBoundsErrors({ before: year(0) }).length);
  assert.ok(westernBoundsErrors({ after: year(10), before: year(-10) }).length);
  assert.equal(boundedDateLabel({ westernBounds: { onOrAfter: year(479) } }, formatPersonWesternYear), 'on or after AD 479');
});

test('person summaries never turn one-sided bounds into exact life dates', () => {
  const person = { life: { birth: [], death: [{ value: { dateContext: { westernBounds: { onOrAfter: year(479) } } } }], attestedActivity: [] }, claims: [] };
  assert.equal(personLifeSummary(person), 'Died on or after AD 479');
  assert.equal(inferredPersonBirthYear(person), null);
  person.life.birth = [{ value: { westernBounds: { before: year(472) } } }];
  assert.equal(personLifeSummary(person), 'Born before AD 472; died on or after AD 479');
});

test('new date recording rejects an unrelated witness shared across the chapter', t => {
  const f = fixture(t);
  for (const i of Array.from({ length: 9 }, (_, index) => index + 2)) {
    const id = 'p' + String(i).padStart(3, '0');
    f.extraction.people.push([id, ['Fixture ' + i], 'historical', 'Official', { a: [] }]);
  }
  writeJsonAtomic(f.extractionFile, f.extraction);
  let packet = buildDateAuditPacket('fixture', '001', f.options);
  const report = structuredClone(f.report);
  const shared = report.personChecks[0];
  report.extractionHash = packet.extractionHash;
  report.personChecks = packet.people.map(person => ({ ...shared, id: person.id }));
  report.itemChecks = packet.items.map(item => ({ ...shared, id: item.id }));
  assert.doesNotThrow(() => validateDateAuditReport(report, packet));
  assert.throws(() => recordDateAudit(report, f.options), /repeats one justification.*10 people absent/);
  assert.deepEqual(inspectDateAuditRecoveryScope(report, packet), [{ subject: 'people',
    units: [...new Set(shared.evidence.map(row => row.unit))], affectedPeople: 10,
    checks: packet.people.map(({ id }) => ({ checkId: id, personId: id })) }]);
  assert.equal(dateAuditStatus('fixture', '001', f.options).status, 'un-audited');

  // The same sentence can legitimately support everybody in a list or group.
  f.extraction.surfaces = packet.people.map(person => [person.id, 'personal-name', 'zh', '甲', [['s0001', [0]]]]);
  writeJsonAtomic(f.extractionFile, f.extraction);
  packet = buildDateAuditPacket('fixture', '001', f.options);
  report.extractionHash = packet.extractionHash;
  assert.equal(recordDateAudit(report, f.options).status, 'audited');
});

function recurringWitnessFixture(t) {
  const f = fixture(t);
  const names = [...'甲乙丙丁戊己庚辛壬癸'];
  const units = names.map((name, index) => ({
    id: 's' + String(index + 1).padStart(4, '0'),
    zh: name + '卒。',
    translation: name + ' died.',
  }));
  f.source.content[0].sentences = units;
  f.extraction.people = names.map((name, index) =>
    ['p' + String(index + 1).padStart(3, '0'), [name], 'historical', 'Official', {}]);
  f.extraction.surfaces = f.extraction.people.map(([id, [name]], index) =>
    [id, 'personal-name', 'zh', name, [[units[index].id, [0]]]]);
  writeJsonAtomic(f.sourceFile, f.source);
  writeJsonAtomic(f.extractionFile, f.extraction);

  const packet = buildDateAuditPacket('fixture', '001', f.options);
  const cite = index => ({ unit: units[index].id, quote: units[index].zh });
  const template = f.report.itemChecks[0];
  const report = {
    ...f.report, sourceHash: packet.sourceHash, extractionHash: packet.extractionHash,
    reviewedUnits: units.map(unit => unit.id),
    itemChecks: packet.items.map(item => ({ ...template, id: item.id })),
    personChecks: packet.people.map((person, index) => ({
      ...template, id: person.id, evidence: [cite(index < 5 ? 0 : 5)],
    })),
  };
  return { ...f, packet, report, cite };
}

test('shared chronology boilerplate fails with split witnesses, a reference and minor wording changes', t => {
  const { packet, report, options } = recurringWitnessFixture(t);
  report.references.push({
    kind: 'external', url: 'https://example.org/chronology',
    title: 'Fixture reference', quote: 'An accurately copied but irrelevant reference.',
    reason: 'This test reference adds no person-specific evidence.',
    accessedAt: report.reviewedAt, sourceHash: sha256('An accurately copied but irrelevant reference.'),
  });
  report.itemChecks[0].reason = 'One edited rationale cannot hide the remaining boilerplate.';
  report.personChecks[1].reason = report.personChecks[1].reason.toUpperCase().replaceAll(' ', '  ');

  assert.doesNotThrow(() => validateDateAuditReport(report, packet));
  assert.throws(() => recordDateAudit(report, options), /s0001 and s0006 for 8 people absent/);
  assert.equal(dateAuditStatus('fixture', '001', options).status, 'un-audited');
});

test('a shared heading plus a cited mention for each person passes recording', t => {
  const { report, options, cite } = recurringWitnessFixture(t);
  report.personChecks.forEach((check, index) => {
    if (index !== 0 && index !== 5) check.evidence.push(cite(index));
  });
  assert.equal(recordDateAudit(report, options).status, 'audited');
});

test('active-date hint owners need relevant witnesses even when person checks cite the right units', t => {
  const { packet, report, cite } = recurringWitnessFixture(t);
  const hints = report.itemChecks.filter(check => check.id.startsWith('hints-'));
  report.personChecks.forEach((check, index) => { check.evidence = [cite(index)]; });
  hints.forEach(check => { check.evidence = [cite(0)]; });
  // An empty hint is an explicit lack of an assertion, not a dated claim.
  assert.doesNotThrow(() => validateNewDateAuditReport(report, packet));
  packet.items.filter(item => item.predicate === 'active-date-hints').forEach(item => {
    item.value = ['AD 250 or later (inferred)'];
  });
  assert.throws(() => validateNewDateAuditReport(report, packet), /s0001 for 9 active-date hint owners absent/u);
  for (const [index, check] of hints.entries()) check.evidence.push(cite(index));
  assert.doesNotThrow(() => validateNewDateAuditReport(report, packet));
});

test('widely distributed citations are not rejected on boilerplate alone', t => {
  const { packet, report, cite } = recurringWitnessFixture(t);
  report.personChecks.forEach((check, index) => { check.evidence = [cite((index + 1) % report.personChecks.length)]; });
  assert.doesNotThrow(() => validateNewDateAuditReport(report, packet));
});

test('substituting each person’s name does not make a shared date-hint rationale independent', t => {
  const { packet, report, cite } = recurringWitnessFixture(t);
  const hints = report.itemChecks.filter(check => check.id.startsWith('hints-'));
  report.personChecks.forEach((check, index) => { check.evidence = [cite(index)]; });
  packet.items.filter(item => item.predicate === 'active-date-hints').forEach((item, index) => {
    const person = packet.people[index].names[0];
    item.value = ['AD 250 or later (inferred)'];
    hints[index].reason = `Undated or qualitative record for ${person}; no unsupported Western precision.`;
    hints[index].evidence = [cite(0)];
  });
  assert.equal(new Set(hints.map(check => check.reason)).size, 10);
  assert.throws(() => validateNewDateAuditReport(report, packet), /s0001 for 9 active-date hint owners absent/u);
  hints.forEach((check, index) => { check.evidence.push(cite(index)); });
  assert.doesNotThrow(() => validateNewDateAuditReport(report, packet));
});

test('shared contextual citations with distinct reasons do not trigger boilerplate detection', t => {
  const { packet, report } = recurringWitnessFixture(t);
  for (const check of [...report.personChecks, ...report.itemChecks]) {
    check.reason = 'The inference here has an independently supplied rationale for ' + check.id;
  }
  assert.doesNotThrow(() => validateNewDateAuditReport(report, packet));
});

test('installing the first identity report rechecks unchanged inherited chronology', t => {
  const fixture = recurringWitnessFixture(t);
  const root = path.dirname(fixture.options.dataDir);
  const audit = path.join(root, 'data/people/date-audits/fixture/001.json');
  const identity = path.join(root, 'data/people/identity-reviews/fixture/001.json');
  const git = (...args) => execFileSync('git', ['-c', 'user.name=Fixture',
    '-c', 'user.email=fixture@example.test', '-c', 'commit.gpgsign=false', ...args],
  { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  const commit = message => { git('add', 'data'); git('commit', '-qm', message); };
  writeJsonAtomic(path.join(root, 'data/people/extractions/fixture/001.json'),
    JSON.parse(fs.readFileSync(fixture.extractionFile, 'utf8')));
  writeJsonAtomic(audit, fixture.report);
  git('init', '-q');
  commit('Inherited date approval');
  const base = git('rev-parse', 'HEAD');
  const run = (...args) => spawnSync(process.execPath, [
    fileURLToPath(new URL('./check-new-people-date-approvals.mjs', import.meta.url)),
    ...(args.length ? args : ['--base', base]),
  ], { cwd: root, encoding: 'utf8', env: { ...process.env, PEOPLE_REPO_ROOT: root } });

  assert.doesNotThrow(() => validateDateAuditReport(fixture.report, fixture.packet));
  const unchanged = run();
  assert.equal(unchanged.status, 0, unchanged.stderr);
  const preflight = run('--chapter', 'fixture/001');
  assert.equal(preflight.status, 1);
  assert.match(preflight.stderr, /fixture\/001: Date approval repeats one justification/u);
  assert.match(run('--chapter', '../001').stderr, /BOOK\/NNN/u);
  assert.match(run('--base', base, '--chapter', 'fixture/001').stderr, /either --base/u);
  writeJsonAtomic(identity, {});
  commit('First identity report');
  const rejected = run();
  assert.equal(rejected.status, 1);
  assert.match(rejected.stderr, /fixture\/001: Date approval repeats one justification/u);

  fixture.report.personChecks.forEach((check, index) => {
    if (index !== 0 && index !== 5) check.evidence.push(fixture.cite(index));
  });
  writeJsonAtomic(audit, fixture.report);
  commit('Add source-specific witnesses');
  const accepted = run();
  assert.equal(accepted.status, 0, accepted.stderr);
  assert.match(accepted.stdout, /Validated 1 release chronology approvals/u);
  const scoped = run('--chapter', 'fixture/001', '--chapter', 'fixture/001');
  assert.equal(scoped.status, 0, scoped.stderr);
  assert.match(scoped.stdout, /Validated 1 release chronology approvals/u);
});
