import assert from 'node:assert/strict';
import test from 'node:test';
import { sha256 } from './lib/people-content.mjs';
import { combinedDatePacket } from './lib/people-combined-curation-review.mjs';
import { composeEnglishDateTransition, prepareEnglishDateTransition, serializeEnglishDateTransition } from './prepare-people-english-date-transition.mjs';

test('English chronology transitions preserve membership despite surface row order', () => {
  const book = 'jinshu', chapter = '001', unitId = 's0001';
  const beforeSource = { content: [{ type: 'paragraph', sentences: [
    { id: unitId, zh: '甲與乙。', idiomatic: 'Jia and Yi.', literal: 'Jia and Yi.' },
  ] }] };
  const beforeExtraction = { book, chapter, schemaVersion: 2, run: { agentId: 'extractor' },
    people: [['p001', ['Jia', '甲', 'Jia']], ['p002', ['Yi', '乙', 'Yi']]], claims: [], surfaces: [
      ['p001', 'personal-name', 'zh', '甲', [[unitId, [0]]]],
      ['p002', 'personal-name', 'zh', '乙', [[unitId, [0]]]],
      ['p001', 'personal-name', 'en', 'Jia', [[unitId, [0]]]],
    ] };
  const packet = combinedDatePacket(book, chapter, beforeSource, beforeExtraction);
  const check = id => ({ id, verdict: 'supported', event: 'Named person appears in this passage',
    reason: 'The original Chinese names the person in the same sentence.', evidence: [{ unit: unitId, quote: '甲與乙' }] });
  const beforeReportBytes = Buffer.from(JSON.stringify({ schemaVersion: 1, book, chapter, auditVersion: packet.auditVersion,
    status: 'audited', sourceHash: packet.sourceHash, extractionHash: packet.extractionHash, reviewedAt: '2026-11-24T00:00:00Z',
    reviewer: { name: 'Independent reviewer', independentOfExtractor: true }, summary: 'The passage confirms each person without adding a date.',
    reviewedUnits: [unitId], itemChecks: packet.items.map(({ id }) => check(id)),
    personChecks: packet.people.map(({ id }) => check(id)), findings: [], references: [] }));
  const source = structuredClone(beforeSource);
  source.content[0].sentences[0].idiomatic = 'Both Jia and Yi.';
  const repairs = [{ book, chapter, unitId, field: 'idiomatic', before: 'Jia and Yi.', after: 'Both Jia and Yi.' }];
  const candidate = { ...beforeExtraction, surfaces: [...beforeExtraction.surfaces].reverse() };
  const input = { book, chapter, beforeSource, beforeExtraction, beforeReportBytes, source, candidate, repairs };
  assert.deepEqual(prepareEnglishDateTransition(input).checkPersonIds, ['p001', 'p002']);
  assert.throws(() => prepareEnglishDateTransition({ ...input, candidate: { ...candidate,
    surfaces: candidate.surfaces.filter(([id]) => id !== 'p001') } }),
    /Chronology dependency changed: unitPeople/u);

  const revisedSource = structuredClone(source);
  revisedSource.content[0].sentences[0].idiomatic = 'Ka and Yi.';
  const renamed = structuredClone(candidate);
  renamed.people[0][1] = ['Ka', '甲', 'Ka'];
  renamed.surfaces.find(([id, , language]) => id === 'p001' && language === 'en')[3] = 'Ka';
  const renamedInput = { ...input, source: revisedSource, candidate: renamed,
    repairs: [{ ...repairs[0], after: 'Ka and Yi.' }], authorAgentIds: ['editor'] };
  const preflight = prepareEnglishDateTransition(renamedInput);
  assert.deepEqual(preflight.nameChanges, [{ id: 'p001', before: ['Jia', '甲', 'Jia'],
    after: ['Ka', '甲', 'Ka'], witnessUnitIds: [unitId] }]);
  assert(preflight.checkPersonIds.includes('p001'));
  assert.equal(preflight.grantsDateApproval, false);

  const preflightHash = sha256(serializeEnglishDateTransition(preflight));
  const review = { kind: 'english-only-date-transition-review', schemaVersion: 1, preflightHash,
    verdict: 'approved', retainUnchangedChecks: true, reviewedUnitIds: [unitId],
    reviewedItemIds: preflight.checkItemIds, reviewedPersonIds: preflight.checkPersonIds,
    summary: 'The new spelling denotes the same person on the same source witness, with no chronology change.' };
  const compose = (body, overrides = {}) => {
    const bytes = Buffer.from(JSON.stringify(body));
    return composeEnglishDateTransition(renamedInput, bytes, { kind: 'captured-independent-english-date-transition',
      schemaVersion: 1, preflightHash, reviewSha256: sha256(bytes), agentId: 'independent-reviewer',
      reviewerName: 'Independent reviewer', runId: 'independent-run', recordedAt: '2026-11-25T00:00:00Z', ...overrides });
  };
  const staged = compose(review);
  assert.equal(staged.report.extractionHash, preflight.candidate.extractionHash);
  assert.deepEqual(staged.report.itemChecks, JSON.parse(beforeReportBytes).itemChecks);
  assert.equal(staged.receipt.canonicalWrites, 0);
  assert.throws(() => compose({ ...review, reviewedPersonIds: ['p002'] }), assert.AssertionError);
  assert.throws(() => compose(review, { agentId: 'editor' }), /independent of all authors/u);

  for (const [name, pattern] of [
    [['Ka', '乙', 'Ka'], /preferred name for p001/u],
    [['Unmentioned', '甲', 'Unmentioned'], /lacks an edited Chinese name witness for p001/u],
  ]) {
    const invalid = structuredClone(renamed);
    invalid.people[0][1] = name;
    assert.throws(() => prepareEnglishDateTransition({ ...renamedInput, candidate: invalid }), pattern);
  }
  const changedHints = structuredClone(renamed);
  changedHints.people[0][4] = { a: ['AD 222'] };
  assert.throws(() => prepareEnglishDateTransition({ ...renamedInput, candidate: changedHints }),
    /Chronology dependency changed: items/u);
  const wrongWitnessOwner = structuredClone(renamed);
  wrongWitnessOwner.surfaces.find(([id, , language]) => id === 'p001' && language === 'en')[0] = 'p002';
  assert.throws(() => prepareEnglishDateTransition({ ...renamedInput, candidate: wrongWitnessOwner }),
    /lacks an edited Chinese name witness for p001/u);
  const titledSource = structuredClone(beforeSource);
  titledSource.content[0].sentences[0].idiomatic = 'Minister Jia and Yi.';
  const titledExtraction = structuredClone(beforeExtraction);
  titledExtraction.surfaces.find(([id, , language]) => id === 'p001' && language === 'en')[3] = 'Minister Jia';
  const titledPacket = combinedDatePacket(book, chapter, titledSource, titledExtraction);
  const titledReport = { ...JSON.parse(beforeReportBytes),
    sourceHash: titledPacket.sourceHash, extractionHash: titledPacket.extractionHash };
  const titledNext = structuredClone(titledSource);
  titledNext.content[0].sentences[0].idiomatic = 'Minister Ka and Yi.';
  const titledCandidate = structuredClone(renamed);
  titledCandidate.surfaces.find(([id, , language]) => id === 'p001' && language === 'en')[3] = 'Minister Ka';
  const titledInput = { ...renamedInput, beforeSource: titledSource, beforeExtraction: titledExtraction,
    beforeReportBytes: Buffer.from(JSON.stringify(titledReport)), source: titledNext, candidate: titledCandidate,
    repairs: [{ ...renamedInput.repairs[0], before: 'Minister Jia and Yi.', after: 'Minister Ka and Yi.' }] };
  assert.deepEqual(prepareEnglishDateTransition(titledInput).nameChanges, preflight.nameChanges);

  const wrongTitle = structuredClone(titledCandidate);
  wrongTitle.surfaces.find(([id, , language]) => id === 'p001' && language === 'en')[3] = 'Commander Ka';
  assert.throws(() => prepareEnglishDateTransition({ ...titledInput, candidate: wrongTitle }),
    /lacks an edited Chinese name witness/u);
  const namePrefix = structuredClone(titledCandidate);
  namePrefix.people[0][1][0] = 'K';
  assert.throws(() => prepareEnglishDateTransition({ ...titledInput, candidate: namePrefix }),
    /lacks an edited Chinese name witness/u);

});
