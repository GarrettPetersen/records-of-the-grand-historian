import assert from 'node:assert/strict';
import { test } from 'node:test';
import { sha256 } from './lib/people-content.mjs';
import { inspectPeopleDateWitnesses } from './inspect-people-date-witnesses.mjs';

function fixture(quote) {
  const scope = { book: 'xinwudaishi', chapter: '037' };
  const extraction = { ...scope, schemaVersion: 2, surfaces: [
    ['p106', 'personal-name', 'zh', '李存審', [['s0139', [0]]]],
    ['p107', 'personal-name', 'zh', '王師範', [['s0139', [0]]]],
  ] };
  const packet = {
    ...scope,
    extractionHash: sha256(JSON.stringify(extraction)),
    units: [{ id: 's0139', zh: '丙辰，華州留後李存審遣飛騎來告，青州節度使王師範遣牙將張厚。' }],
    people: [{ id: 'p106', names: ['Li Cunshen', '李存審'] }, { id: 'p107', names: ['Wang Shifan', '王師範'] }],
    items: [{ id: 'hints-p107', personId: 'p107', predicate: 'active-date-hints', value: ['AD 903'] }],
  };
  packet.sourceHash = sha256(JSON.stringify(packet.units));
  const evidence = [{ unit: 's0139', quote }];
  const report = {
    ...scope,
    sourceHash: packet.sourceHash,
    extractionHash: packet.extractionHash,
    personChecks: [{ id: 'p107', verdict: 'supported', evidence }],
    itemChecks: [{ id: 'hints-p107', verdict: 'supported', evidence }],
  };
  return [packet, extraction, report];
}

test('flags a neighboring person when the witnessed source clause omits the checked person', () => {
  const actual = inspectPeopleDateWitnesses(...fixture('華州留後李存審遣飛騎來告'));
  assert.deepEqual(actual.findings.map(finding => finding.check), ['p107', 'hints-p107']);
  assert.deepEqual(actual.findings[0].otherPeople, [{ unit: 's0139', person: 'p106', name: '李存審' }]);
});

test('keeps a cited clause with the actual person or a neutral date heading', () => {
  assert.deepEqual(inspectPeopleDateWitnesses(...fixture('青州節度使王師範遣牙將張厚')).findings, []);
  assert.deepEqual(inspectPeopleDateWitnesses(...fixture('丙辰')).findings, []);
});

test('rejects evidence bound to another extraction', () => {
  const [packet, extraction, report] = fixture('丙辰');
  assert.throws(() => inspectPeopleDateWitnesses(packet, { ...extraction, source: 'changed' }, report), /exact date packet/);
});

test('rejects modified packet source text even if the supplied source hash is unchanged', () => {
  const [packet, extraction, report] = fixture('丙辰');
  packet.units[0].zh += '異文';
  assert.throws(() => inspectPeopleDateWitnesses(packet, extraction, report), /exact date packet/);
});

test('flags a shared heading used as sole evidence for three distinct active-date hint owners', () => {
  const [packet, extraction, report] = fixture('丙辰');
  for (const id of ['p106', 'p108']) {
    packet.items.push({ id: `hints-${id}`, personId: id, predicate: 'active-date-hints', value: ['AD 903'] });
    report.itemChecks.push({ id: `hints-${id}`, verdict: 'supported', evidence: [{ unit: 's0139', quote: '丙辰' }] });
  }
  assert.deepEqual(inspectPeopleDateWitnesses(packet, extraction, report).sharedHintWitnesses, [
    { unit: 's0139', quote: '丙辰', owners: ['p107', 'p106', 'p108'] },
  ]);
  report.itemChecks[1].evidence.push({ unit: 's0139', quote: '華州留後李存審遣飛騎來告' });
  assert.deepEqual(inspectPeopleDateWitnesses(packet, extraction, report).sharedHintWitnesses, []);
});

test('rejects a mismatched chapter and a quotation absent from the Chinese unit', () => {
  const [packet, extraction, report] = fixture('史彦瓲');
  assert.throws(() => inspectPeopleDateWitnesses(packet, extraction, { ...report, chapter: '038' }), /exact date packet/);
  assert.throws(() => inspectPeopleDateWitnesses(packet, extraction, report), /Unknown or empty source quotation in p107/);
});

test('legacy extraction can still screen date wording without inferring names from missing spans', () => {
  const [packet, extraction, report] = fixture('丙辰');
  const legacy = { book: extraction.book, chapter: extraction.chapter, schemaVersion: 1 };
  packet.extractionHash = report.extractionHash = sha256(JSON.stringify(legacy));
  assert.equal(inspectPeopleDateWitnesses(packet, legacy, report).supportsSubjectInspection, false);
});

test('distinguishes omitted quotation wording from earlier source-unit context', () => {
  const [packet, extraction, report] = fixture('丙辰');
  packet.units.push({ id: 's0140', zh: '魏王繼岌已破蜀，劉皇后聽宦者讒言。' },
    { id: 's0141', zh: '皇弟存乂，崇韜之壻也。' });
  packet.sourceHash = report.sourceHash = sha256(JSON.stringify(packet.units));
  const rows = [
    ['claim-180', '魏王繼岌，已破蜀', ['s0141'], 's0141', '存乂，崇韜之壻'],
    ['claim-181', '魏王繼岌已破蜀', ['s0140', 's0141'], 's0141', '存乂，崇韜之壻'],
    ['claim-182', '魏王繼岌已破蜀', ['s0140'], 's0140', '劉皇后聽宦者讒言'],
    ['claim-183', '魏王繼岌，已破蜀', ['s0140'], 's0140', '魏王繼岌已破蜀'],
    ['claim-184', '同光四年', ['s0141'], 's0141', '崇韜之壻'],
  ];
  for (const [id, text, evidence, unit, quote] of rows) {
    packet.items.push({ id, personId: 'p016', predicate: 'attestation', value: { sourceDate: { text } }, evidence });
    report.itemChecks.push({ id, verdict: 'supported', evidence: [{ unit, quote }] });
  }
  const result = inspectPeopleDateWitnesses(packet, extraction, report).dateWording;
  assert.equal(result.checks, 5);
  assert.deepEqual(result.findings.map(finding => [finding.check, finding.matchingCitedUnits,
    finding.matchingExtractionUnits, finding.matchingChapterUnits]), [
    ['claim-180', [], [], ['s0140']],
    ['claim-181', [], ['s0140'], ['s0140']],
    ['claim-182', ['s0140'], ['s0140'], ['s0140']],
    ['claim-184', [], [], []],
  ]);
});
