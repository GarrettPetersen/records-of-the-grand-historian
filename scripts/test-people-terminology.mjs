import assert from 'node:assert/strict';
import test from 'node:test';
import { newTerminologyFindings, terminologyFindings } from './check-people-terminology.mjs';

function historicalExample() {
  return {
    meta: { title: { zh: '附錄 進遼史表', en: 'Appendix: History of the Liao Table' } },
    content: [{ sentences: [
      { id: 's0001', zh: '進遼史表', translations: [{ lang: 'en',
        literal: 'Memorial Table Presenting the History of Liao',
        idiomatic: 'Memorial Table on the Presentation of the History of Liao',
      }] },
      { id: 's0002', zh: '開府儀同三司、上柱國、臣脫脫言', translations: [{ lang: 'en',
        literal: "Bearer of the Grand Preceptor's Insignia",
        idiomatic: 'Grand Preceptor with protocol equal to the Three Excellencies',
      }] },
    ] }],
  };
}

function wrongOffice() {
  return ['p001', 'office', { label: { zh: '開府儀同三司', en: 'Grand Preceptor' } }, 'explicit', ['s0002']];
}

test('detects a mistranslated memorial heading and office in both English fields and the glossary', () => {
  const findings = terminologyFindings(historicalExample(), { claims: [wrongOffice()] });
  assert.deepEqual([...findings.keys()], [
    'meta.title.en memorial-genre',
    's0001 idiomatic memorial-genre',
    's0001 literal memorial-genre',
    's0002 idiomatic office-rank',
    's0002 literal office-rank',
    'extraction office p001 s0002 #1 office-rank',
  ]);
});

test('accepts corrected English, a genuine table, and an independently attested Grand Preceptor', () => {
  const chapter = historicalExample();
  chapter.meta.title.en = 'Appendix: Memorial Presenting the History of Liao';
  const [heading, office] = chapter.content[0].sentences;
  heading.translations[0].literal = heading.translations[0].idiomatic = 'Memorial Presenting the History of Liao';
  office.translations[0].literal = 'Authorized to establish an office with rank equal to the Three Excellencies';
  office.translations[0].idiomatic = 'Held ceremonial standing equal to the Three Excellencies and could establish an office';
  chapter.content[0].sentences.push(
    { id: 's0003', zh: '百官表', literal: 'Table of the Hundred Officials' },
    { id: 's0004', zh: '太師、开府仪同三司', literal: 'Grand Preceptor, authorized to establish an office' },
  );
  assert.equal(terminologyFindings(chapter, { claims: [
    { subject: 'p001', predicate: 'office', value: { label: { zh: '太師', en: 'Grand Preceptor' } } },
  ] }).size, 0);
});

test('recognizes a new defective extraction claim even if the same old defect was present', () => {
  const chapter = historicalExample();
  const before = terminologyFindings(chapter, { claims: [wrongOffice()] });
  assert.deepEqual(newTerminologyFindings(before, before), []);
  const after = terminologyFindings(chapter, { claims: [wrongOffice(), wrongOffice()] });
  assert.deepEqual(newTerminologyFindings(after, before).map(([location]) => location), [
    'extraction office p001 s0002 #2 office-rank',
  ]);
});

test('detects simplified office wording in expanded claims', () => {
  const findings = terminologyFindings({ content: [] }, { claims: [{
    subject: 'p002', predicate: 'office', value: { label: { zh: '开府仪同三司', en: 'Grand Preceptor' } },
    evidence: ['s0012'],
  }] });
  assert.deepEqual([...findings.keys()], ['extraction office p002 s0012 #1 office-rank']);
});
