import assert from 'node:assert/strict';
import test from 'node:test';
import {duplicateLocalReviewLeads} from './people-duplicate-local-review-leads.mjs';

function fixture() {
  return {
    book: 'jinshu',
    chapter: '056',
    claims: [{
      id: 'c1',
      predicate: 'name',
      certainty: 'explicit',
      subject: 'p2',
      value: { kind: 'personal', en: 'Huan Jing', zh: '桓景' },
      evidence: ['jinshu:056:s1'],
    }],
    mentions: [{
      person: 'p1',
      unit: { id: 's1' },
      spans: { en: [{ exact: 'Huan Jing' }], zh: [{ exact: '桓景' }] },
    }],
  };
}

test('reports an existing bilingual mention in the exact evidence unit', () => {
  assert.deepEqual(duplicateLocalReviewLeads(fixture()), [{
    claim: 'c1', unit: 's1', subject: 'p2', linked: 'p1',
    en: 'Huan Jing', claimedZh: '桓景', linkedZh: '桓景',
  }]);
});

test('allows a longer joined temple title as bounded supporting evidence', () => {
  const input = fixture();
  input.claims[0].value = { kind: 'temple-name', en: 'Emperor Wu', zh: '世祖' };
  input.mentions[0].spans = { en: [{ exact: 'Emperor Wu' }], zh: [{ exact: '世祖武皇帝' }] };
  assert.equal(duplicateLocalReviewLeads(input).length, 1);
});

test('does not treat a shared English name alone as a duplicate', () => {
  const input = fixture();
  input.claims[0].value.zh = '桓璟';
  assert.deepEqual(duplicateLocalReviewLeads(input), []);
});

test('does not match a name in another source unit', () => {
  const input = fixture();
  input.claims[0].evidence = ['jinshu:056:s2'];
  assert.deepEqual(duplicateLocalReviewLeads(input), []);
});

test('does not match a name claimed by the linked person', () => {
  const input = fixture();
  input.claims[0].subject = 'p1';
  assert.deepEqual(duplicateLocalReviewLeads(input), []);
});

test('does not pick one bilingual owner arbitrarily among multiple exact English mentions', () => {
  const input = fixture();
  input.mentions.push({ ...input.mentions[0], person: 'p3' });
  assert.deepEqual(duplicateLocalReviewLeads(input), []);
});

test('does not match a single character even if both languages agree', () => {
  const input = fixture();
  input.claims[0].value.zh = '桓';
  input.mentions[0].spans.zh = [{ exact: '桓' }];
  assert.deepEqual(duplicateLocalReviewLeads(input), []);
});
