import assert from 'node:assert/strict';
import test from 'node:test';
import { changedIdentitySourceScopes, inspectLegacyIdentityDependencies } from './check-people-identity-dependencies.mjs';
import { identitySourceEvidenceFingerprint } from './lib/people-chapter-identity.mjs';

const firstReview = 'data/people/identity-reviews/fixture/001.json';
const secondReview = 'data/people/identity-reviews/fixture/003.json';
const sourceReview = 'data/people/identity-reviews/fixture/002.json';
const localId = 'fixture:002:p001';

function fixture() {
  const packet = { units: [{ id: 's0001', zh: '遷至。' }] };
  const person = { localId, promptVersion: 7, preferredNameSuggestion: { zh: '遷', en: 'Qian' },
    claims: [{ id: `${localId}:c0001`, subject: localId, predicate: 'name', evidence: ['fixture:002:s0001'] }],
    mentions: [{ id: 'fixture:002:m0008', person: localId, unit: { id: 's0001' },
      spans: { zh: [{ exact: '遷', occurrence: 0, startCodePoint: 0, endCodePoint: 1 }] } }] };
  const fingerprint = identitySourceEvidenceFingerprint(person, packet);
  const makeReview = chapter => ({ kind: 'chapter-identity-review', scope: { book: 'fixture', chapter },
    receipt: { sourcePeople: [{ localId, fingerprint }] } });
  const reviews = new Map([[firstReview, makeReview('001')], [secondReview, makeReview('003')], [sourceReview, makeReview('002')],
    ['data/people/identity-reviews/fixture/004.json', { kind: 'chapter-identity-review-composition' }]]);
  const source = { packet, localPeople: new Map([[localId, person]]) };
  const inspect = (scopes = new Set(['fixture:002']), loadChapter = () => source) =>
    inspectLegacyIdentityDependencies(scopes, reviews.keys(), file => reviews.get(file), loadChapter);
  return { packet, person, source, inspect, fingerprint, reviews };
}

test('only chapter source and extraction changes select a chapter once', () => {
  assert.deepEqual(changedIdentitySourceScopes(['data/fixture/002.json', 'data/people/extractions/fixture/002.json',
    firstReview, 'data/people/date-audits/fixture/001.json', 'public/data/fixture/003.json']), new Set(['fixture:002']));
});

test('a mention ordinal shift is reported against every external legacy recipient with one source load', () => {
  const { person, source, inspect, fingerprint } = fixture();
  assert.deepEqual(inspect(), { comparisons: 2, findings: [] });
  person.mentions[0].id = 'fixture:002:m0007';
  let loads = 0;
  const result = inspect(undefined, (book, chapter) => {
    assert.deepEqual([book, chapter], ['fixture', '002']);
    loads++;
    return source;
  });
  assert.equal(loads, 1);
  const currentFingerprint = identitySourceEvidenceFingerprint(person, source.packet);
  assert.notEqual(currentFingerprint, fingerprint);
  assert.deepEqual(result, { comparisons: 2, findings: [firstReview, secondReview].map(file =>
    ({ file, localId, originalFingerprint: fingerprint, currentFingerprint })) });
});

test('changed Chinese, claims, or span occurrences are also reported', () => {
  for (const edit of [
    ({ packet }) => { packet.units[0].zh = '遷未至。'; },
    ({ person }) => { person.claims[0].predicate = 'title'; },
    ({ person }) => { person.mentions[0].spans.zh[0].occurrence = 1; },
  ]) {
    const value = fixture();
    edit(value);
    assert.equal(value.inspect().findings.length, 2);
  }
});

test('missing people and deleted extractions are reported, unrelated sources stay unloaded', () => {
  const { source, inspect } = fixture();
  assert.deepEqual(inspect(new Set(['fixture:007']), () => assert.fail('unrelated source loaded')), { comparisons: 0, findings: [] });
  source.localPeople.delete(localId);
  assert.deepEqual(inspect().findings.map(row => row.currentFingerprint), [null, null]);
  assert.deepEqual(inspect(undefined, () => null).findings.map(row => row.currentFingerprint), [null, null]);
});

test('malformed legacy receipts fail explicitly', () => {
  const { reviews, inspect } = fixture();
  delete reviews.get(firstReview).receipt.sourcePeople;
  assert.throws(() => inspect(), /Malformed legacy identity proof/);
});
