import assert from 'node:assert/strict';
import test from 'node:test';
import { combinedDatePacket } from './lib/people-combined-curation-review.mjs';
import { prepareEnglishDateTransition } from './prepare-people-english-date-transition.mjs';

test('English chronology transitions preserve membership despite surface row order', () => {
  const book = 'jinshu', chapter = '001', unitId = 's0001';
  const beforeSource = { content: [{ type: 'paragraph', sentences: [
    { id: unitId, zh: '甲與乙。', idiomatic: 'Jia and Yi.', literal: 'Jia and Yi.' },
  ] }] };
  const beforeExtraction = { book, chapter, schemaVersion: 2, run: { agentId: 'extractor' },
    people: [['p001', 'Jia'], ['p002', 'Yi']], claims: [], surfaces: [
      ['p001', 'personal-name', 'zh', '甲', [[unitId, [0]]]],
      ['p002', 'personal-name', 'zh', '乙', [[unitId, [0]]]],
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
  assert.throws(() => prepareEnglishDateTransition({ ...input, candidate: { ...candidate, surfaces: candidate.surfaces.slice(1) } }),
    /Chronology dependency changed: unitPeople/u);
});
