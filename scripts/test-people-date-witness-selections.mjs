import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { assembleDateReviewPages, expandDateWitnessSelections } from './expand-people-date-witness-selections.mjs';
import { sha256 } from './lib/people-content.mjs';

const zh = '以宦者鐵古思、哈裏兀答兒、黑狗者、闊闊出並為中政院使。';
const encode = value => Buffer.from(JSON.stringify(value));
const page = encode({ units: [{ id: 's0062', zh }] });

function capturedReview(evidence) {
  return encode({
    witnessSourceSha256: sha256(page),
    itemChecks: [{ id: 'hints-p032', verdict: 'supported', reason: 'The appointment names Hari’udar directly.', evidence: [evidence] }],
    personChecks: [{ id: 'p032', verdict: 'research-blocked', reason: 'The appointment does not supply a full lifespan.', evidence: [{ unit: 's0062', quote: '哈裏兀答兒' }] }],
  });
}

test('expands an explicit unit selection while preserving the judgments and exact short quotes', () => {
  const raw = capturedReview({ unit: 's0062', visibleUnit: true });
  const expected = JSON.parse(raw);
  delete expected.witnessSourceSha256;
  expected.itemChecks[0].evidence = [{ unit: 's0062', quote: zh }];
  assert.deepEqual(expandDateWitnessSelections(page, raw), expected);
});

test('rejects a stale page, an unseen unit, an ambiguous selection, and the original transcription error', () => {
  const selection = { unit: 's0062', visibleUnit: true };
  const stalePage = Buffer.concat([page, Buffer.from('\n')]);
  assert.throws(() => expandDateWitnessSelections(stalePage, capturedReview(selection)), /different source page/);
  assert.throws(() => expandDateWitnessSelections(page, capturedReview({ ...selection, unit: 's0063' })), /was not shown/);
  assert.throws(() => expandDateWitnessSelections(page, capturedReview({ ...selection, quote: '哈裏兀答兒' })), /Ambiguous/);
  assert.throws(() => expandDateWitnessSelections(page, capturedReview({ unit: 's0062', quote: '哈兒兀答兒' })), /not in its displayed Chinese/);
});

test('verifies source bytes before decoding and rejects malformed UTF-8', () => {
  const invalidPage = Buffer.concat([Buffer.from('{"units":[{"id":"s0062","zh":"'), Buffer.from([0x80]), Buffer.from('"}]}')]);
  const changedPage = Buffer.from(invalidPage);
  changedPage[changedPage.indexOf(0x80)] = 0x81;
  assert.equal(invalidPage.toString(), changedPage.toString());
  const review = JSON.parse(capturedReview({ unit: 's0062', visibleUnit: true }));
  review.witnessSourceSha256 = `sha256:${createHash('sha256').update(invalidPage).digest('hex')}`;
  assert.throws(() => expandDateWitnessSelections(changedPage, encode(review)), /different source page/);
  assert.throws(() => expandDateWitnessSelections(invalidPage, encode(review)), { code: 'ERR_ENCODING_INVALID_ENCODED_DATA' });
});

const scope = 'yuanshi/071';
const sourceHash = sha256('test source');
const extractionHash = sha256('test extraction');
const personId = 'p001';
const itemId = 'claim-1';
const otherUnit = { id: 's0063', zh: '元年，彗星見。' };
const packet = {
  book: 'yuanshi', chapter: '071', sourceHash, extractionHash,
  extractor: { agentId: 'extraction-owner' },
  units: [{ id: 's0062', zh }, otherUnit], unitPeople: { s0062: [personId] },
  items: [{ id: itemId, personId, value: { undatedSourceAttestation: true } }],
  people: [{ id: personId }],
};
const finalReview = {
  book: 'yuanshi', chapter: '071', schemaVersion: 1, auditVersion: 1, sourceHash, extractionHash,
  reviewer: { name: 'Independent reviewer', agentId: 'date-reviewer', independentOfExtractor: true },
  reviewedAt: '2026-12-14T04:00:00Z', status: 'audited',
  summary: 'The appointments remain undated. The following comet is a separate event.', references: [],
};

function capturedPage(pageNumber, unit, checks = {}) {
  const challenge = `page-${pageNumber}`;
  const pageBytes = encode({ scope, page: pageNumber, challenge, sourceHash, extractionHash, units: [[unit.id, unit.zh]] });
  const pageSha256 = sha256(pageBytes);
  const reviewBytes = encode({
    scope, page: pageNumber, challenge, packetHash: pageSha256, reviewedChineseUnits: [unit.id],
    itemChecks: [], personChecks: [], dateFindings: [], ...checks,
  });
  return {
    pageBytes, pageSha256, reviewBytes, rawSha256: sha256(reviewBytes),
    runId: `run-${pageNumber}`, reviewerAgentId: finalReview.reviewer.agentId,
  };
}

const first = capturedPage(1, packet.units[0], {
  itemChecks: [{
    id: itemId, verdict: 'supported', event: 'Harudar was appointed without a stated date.',
    reason: 'The appointment sentence names Hari’udar without giving a date.',
    evidence: [{ unit: 's0062', visibleUnit: true }],
  }],
  personChecks: [{
    id: personId, verdict: 'supported', reason: 'The appointed official is named in the same sentence.',
    evidence: [{ unit: 's0062', quote: '哈裏兀答兒' }],
  }],
});
const second = capturedPage(2, otherUnit);
const authors = ['chapter-owner'];

test('assembles covered source pages into native date evidence and preserves the reviewer’s exact conclusions', () => {
  const result = assembleDateReviewPages(packet, finalReview, [first, second], authors);
  assert.deepEqual(result.reviewedUnits, ['s0062', 's0063']);
  assert.equal(result.itemChecks[0].evidence[0].quote, zh);
  assert.equal(result.personChecks[0].evidence[0].quote, '哈裏兀答兒');
  assert.deepEqual(result.reviewer, finalReview.reviewer);
});

test('rejects source coverage gaps, stale packets, mixed reviewers, and author self-review', () => {
  assert.throws(() => assembleDateReviewPages(packet, finalReview, [first], authors), /Missing reviewed Chinese units/);
  assert.throws(() => assembleDateReviewPages(packet, finalReview, [first, { ...second, reviewerAgentId: 'other-reviewer' }], authors),
    /same independent reviewer/);
  assert.throws(() => assembleDateReviewPages(packet, finalReview, [first, second], ['date-reviewer']), /authored the candidate/);
  assert.throws(() => assembleDateReviewPages(packet, finalReview, [first, capturedPage(2, { ...otherUnit, zh: '元年，地震。' })], authors),
    /Stale Chinese source/);
  assert.throws(() => assembleDateReviewPages(packet, finalReview, [first, { ...second, reviewBytes: Buffer.from('{}') }], authors),
    /Raw reviewer return changed/);
  assert.throws(() => assembleDateReviewPages(packet, finalReview, [first, capturedPage(2, packet.units[0])], authors),
    /Repeated unit/);
});
