import assert from 'node:assert/strict';
import test from 'node:test';
import { exactSpanAt } from './lib/people-content.mjs';
import { screenBilingualNameLinks, screenNonPersonLinks } from './screen-people-bilingual-name-links.mjs';

function mention(unit, person, language, exact, occurrence = 0, kind = 'personal-name') {
  return { unit: { id: unit.id }, person, kind, spans: {
    zh: language === 'zh' ? [exactSpanAt(unit.zh, exact, occurrence)] : [],
    en: language === 'en' ? [exactSpanAt(unit.en, exact, occurrence)] : [],
  } };
}

test('flags standalone romanized callbacks and Chinese names anchored by a bilingual mention', () => {
  const units = [
    { id: 'header', en: 'Sun Chuo', zh: '孫綽' },
    { id: 's0307', en: 'Sun Chuo and the other Chuo admired Chuo.', zh: '綽。' },
    { id: 's0367', en: 'Sun Chuo wrote the inscription.', zh: '必須綽為碑文。' },
  ];
  const [header, callbacks, stele] = units;
  const exact = [mention(header, 'p017', 'en', 'Sun Chuo'), mention(header, 'p017', 'zh', '孫綽'), mention(callbacks, 'p017', 'en', 'Sun Chuo'),
    mention(callbacks, 'p017', 'zh', '綽'), mention(stele, 'p017', 'en', 'Sun Chuo')];
  const hits = screenBilingualNameLinks(units, exact);
  assert.deepEqual(hits.map(({ unit, language, person, exact, occurrence }) => [unit, language, person, exact, occurrence]), [
    ['s0307', 'en', 'p017', 'Chuo', 1], ['s0307', 'en', 'p017', 'Chuo', 2], ['s0367', 'zh', 'p017', '綽', 0],
  ]);
  const patched = [...exact, mention(callbacks, 'p017', 'en', 'Chuo', 1), mention(callbacks, 'p017', 'en', 'Chuo', 2), mention(stele, 'p017', 'zh', '綽')];
  assert.deepEqual(screenBilingualNameLinks(units, patched), []);
});

test('ignores proper-name substrings, overlapping links, and aliases shared by multiple people', () => {
  const one = { id: 'one', en: 'Sun Chuo spelled Chuoguo.', zh: '孫綽' };
  const two = { id: 'two', en: 'Li Chuo', zh: '李綽' };
  const three = { id: 'three', en: 'Sun Chuo saw Chuo.', zh: '孫綽' };
  const exact = [mention(one, 'a', 'en', 'Sun Chuo'), mention(one, 'a', 'zh', '孫綽'),
    mention(two, 'b', 'en', 'Li Chuo'), mention(two, 'b', 'zh', '李綽'),
    mention(three, 'a', 'zh', '孫綽'), mention(three, 'a', 'en', 'Sun Chuo')];
  assert.deepEqual(screenBilingualNameLinks([one, three], exact.filter(row => row.unit.id !== 'two')).map(row => row.unit), ['three']);
  assert.deepEqual(screenBilingualNameLinks([one, two, three], exact), []);
  assert.deepEqual(screenBilingualNameLinks([one, three], [...exact.filter(row => row.unit.id !== 'two'), mention(three, 'c', 'en', 'Chuo', 1)]), []);
});

test('requires an opposite-language link in the same unit and ignores generic titles', () => {
  const one = { id: 'one', en: 'Sun Chuo spoke to His Lordship.', zh: '綽' };
  const two = { id: 'two', en: 'His Lordship heard Sun Chuo.', zh: '君' };
  const three = { id: 'three', en: 'His Lordship answered.', zh: '綽' };
  const exact = [mention(one, 'a', 'en', 'Sun Chuo'), mention(one, 'a', 'zh', '綽'),
    mention(one, 'b', 'en', 'His Lordship', 0, 'title-reference'),
    mention(three, 'b', 'zh', '綽', 0, 'title-reference')];
  assert.deepEqual(screenBilingualNameLinks([one, two, three], exact), []);
});

test('flags the place named Lingyang without flagging the empress’s name', () => {
  const bio = { id: 's0044', zh: '成恭杜皇后諱陵陽', en: 'Empress Du’s personal name was Lingyang.' };
  const county = { id: 's0050', zh: '改宣城陵陽縣為廣陽縣。', en: 'Lingyang county in Xuancheng commandery was renamed Guangyang.' };
  const evidence = [mention(bio, 'p020', 'zh', '陵陽'), mention(bio, 'p020', 'en', 'Lingyang'), mention(county, 'p020', 'en', 'Lingyang')];
  const findings = screenNonPersonLinks([bio, county], evidence);
  assert.deepEqual(findings.map(({ unit, exact, context }) => [unit, exact, context]), [['s0050', 'Lingyang', 'english-place-suffix']]);
  assert.deepEqual(screenNonPersonLinks([bio, county], evidence.slice(0, -1)), []);
});

test('distinguishes a linked place of origin from a linked recommendation category', () => {
  const unit = { id: 's0181', zh: '統舉高平郗鑒為賢良，陳留阮修為直言，濟北程收為方正，時以為知人。',
    en: 'Jiang Tong recommended Xi Jian of Gaoping as worthy and excellent, Ruan Xiu of Chenliu as candid critic, and Cheng Shou of Jibei as upright and incorrupt.' };
  const tags = [mention(unit, 'p073', 'zh', '郗鑒'), mention(unit, 'p073', 'en', 'Xi Jian'),
    mention(unit, 'p073', 'zh', '高平', 0, 'title-reference'), mention(unit, 'p073', 'en', 'Gaoping', 0, 'title-reference'),
    mention(unit, 'p073', 'zh', '賢良', 0, 'title-reference'), mention(unit, 'p073', 'en', 'worthy and excellent', 0, 'title-reference')];
  const findings = screenNonPersonLinks([unit], tags);
  assert.deepEqual(findings.map(({ unit, exact, context, pairedChinese }) => [unit, exact, context, pairedChinese.exact]),
    [['s0181', 'Gaoping', 'bilingual-origin-qualifier', '高平'], ['s0181', 'worthy and excellent', 'bilingual-recommendation-category', '賢良']]);
  const onlyTitlesWithoutSourcePair = tags.filter(row => !['高平', '賢良'].includes(row.spans.zh[0]?.exact));
  assert.deepEqual(screenNonPersonLinks([unit], onlyTitlesWithoutSourcePair), []);
});

test('keeps titles in ordinary appointments outside the recommendation screen', () => {
  const unit = { id: 's0001', zh: '以郗鑒為司空。', en: 'He appointed Xi Jian as Minister of Works.' };
  const tags = [mention(unit, 'p073', 'zh', '郗鑒'), mention(unit, 'p073', 'en', 'Xi Jian'),
    mention(unit, 'p073', 'zh', '司空', 0, 'title-reference'), mention(unit, 'p073', 'en', 'Minister of Works', 0, 'title-reference')];
  assert.deepEqual(screenNonPersonLinks([unit], tags), []);
});

test('suggests the attested name before the manner suffix in a bilingual kinship reference', () => {
  const bio = { id: 's0301', zh: '綽字興公。', en: 'Chuo’s courtesy name was Xinggong.' };
  const unit = { id: 's0369', zh: '子嗣，有綽風，文章相亞。', en: 'His son Sun Si resembled his father in manner and ran him close as a writer.' };
  const tags = [mention(bio, 'p017', 'zh', '綽'), mention(unit, 'p017', 'zh', '綽風'),
    mention(unit, 'p017', 'en', 'his father', 0, 'kinship-reference')];
  const findings = screenNonPersonLinks([bio, unit], tags);
  assert.deepEqual(findings.map(({ unit: id, exact, suggestedExact }) => [id, exact, suggestedExact]), [['s0369', '綽風', '綽']]);
  assert.deepEqual(screenNonPersonLinks([bio, unit], tags.slice(1)), []);
  assert.deepEqual(screenNonPersonLinks([bio, unit], tags.slice(0, 2)), []);
  assert.deepEqual(screenNonPersonLinks([bio, unit], [tags[0], mention(unit, 'p017', 'zh', '綽'), tags[2]]), []);
});

test('flags place-only title links when an exact bilingual office claim supplies both full titles', () => {
  const unit = { id: 's0278', zh: '惠帝初，為馮翊太守。', en: 'Early in Emperor Hui’s reign he became governor of Fengyi.' };
  const claim = { subject: 'jinshu:056:p010', predicate: 'office', certainty: 'explicit',
    value: { label: { zh: '馮翊太守', en: 'governor of Fengyi' } }, evidence: ['jinshu:056:s0278'] };
  const partial = [mention(unit, 'p010', 'zh', '馮翊', 0, 'title-reference'), mention(unit, 'p010', 'en', 'Fengyi', 0, 'title-reference')];
  const findings = screenNonPersonLinks([unit], partial, [claim]);
  assert.deepEqual(findings.map(({ exact, suggestedExact, pairedChinese }) => [exact, suggestedExact, pairedChinese.suggestedExact]),
    [['Fengyi', 'governor of Fengyi', '馮翊太守']]);
  assert.deepEqual(screenNonPersonLinks([unit], partial, [{ ...claim, subject: 'jinshu:056:p011' }]), []);
  const full = [mention(unit, 'p010', 'zh', '馮翊太守', 0, 'title-reference'), mention(unit, 'p010', 'en', 'governor of Fengyi', 0, 'title-reference')];
  assert.deepEqual(screenNonPersonLinks([unit], full, [claim]), []);
});
