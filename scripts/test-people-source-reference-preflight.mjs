import assert from 'node:assert/strict';
import test from 'node:test';
import { inspectPublicationReferences } from './preflight-people-source-references.mjs';

const scope = { book: 'fixture', chapter: '001' };
const chapter = 'fixture/001';

function fixture() {
  const unit = 'fixture:001:s0001';
  const visible = 'fixture:001:p001';
  const alluded = 'fixture:001:p002';
  const unsupported = 'fixture:001:p003';
  const people = [
    { localId: visible, mentions: [{ id: 'direct' }] },
    {
      localId: alluded, book: scope.book, chapter: scope.chapter, mentions: [],
      preferredNameSuggestion: { en: 'Yuan Shu' },
      mentionException: 'Named as one of the two Yuans.',
      claims: [{
        id: 'collective', subject: alluded, predicate: 'name', certainty: 'explicit', evidence: [unit],
        value: { kind: 'alternate', en: 'the two Yuans', zh: '二袁' },
      }],
    },
    {
      localId: unsupported, mentions: [], preferredNameSuggestion: { en: 'Unsupported Emperor' },
      mentionException: 'Named only by reference to a temple.', claims: [],
    },
  ];
  const cases = people.map(({ localId }, index) => ({
    id: `case-${index}`, canonicalPersonId: `person-${index}`, localPeople: [localId],
  }));
  const [direct, inferred, missing] = cases.map(({ id, canonicalPersonId }, index) => ({
    caseId: id, canonicalPersonId, verdict: 'approve', sourceWitnesses: index === 1
      ? [{ localId: alluded, ...scope, unitId: 's0001', quote: '二袁' }] : [],
  }));
  const bundle = { kind: 'chapter-identity-review', plan: { scope, cases }, report: { reviews: [direct, inferred, missing] } };
  const own = {
    localPeople: new Map(people.map(person => [person.localId, person])),
    extraction: { ...scope, claims: [] },
    packet: { units: [{
      id: 's0001', kind: 'paragraph-sentence', blockIndex: 0, collection: 'sentences', itemIndex: 0,
      zh: '不可追二袁之蹤。', en: 'Do not follow the path of the two Yuans.',
    }] },
  };
  return { bundle, own, unsupported };
}

test('reports a certified person with no publishable reference while accepting direct and reviewed inferred references', () => {
  const { bundle, own, unsupported } = fixture();
  const report = inspectPublicationReferences(chapter, bundle, own);
  assert.equal(report.people, 3);
  assert.equal(report.reviewedInferred, 1);
  assert.deepEqual(report.findings.map(({ localPeople }) => localPeople), [[unsupported]]);
  assert.deepEqual(report.findings[0].names, [{ en: 'Unsupported Emperor' }]);
  own.localPeople.get(unsupported).mentions.push({ id: 'repaired-direct' });
  assert.deepEqual(inspectPublicationReferences(chapter, bundle, own).findings, []);
});

test('honors the selected composition review and fails on a missing selected row', () => {
  const { bundle, own } = fixture();
  const reviews = bundle.report.reviews;
  const composed = {
    kind: 'chapter-identity-review-composition', plan: bundle.plan,
    components: [
      { id: 'old', reportText: JSON.stringify({ reviews: reviews.map(row => ({ ...row, sourceWitnesses: [] })) }) },
      { id: 'selected', reportText: JSON.stringify({ reviews }) },
    ],
    selections: [{ componentId: 'selected', caseIds: reviews.map(row => row.caseId) }],
  };
  assert.equal(inspectPublicationReferences(chapter, composed, own).reviewedInferred, 1);
  composed.selections[0].caseIds.pop();
  assert.throws(() => inspectPublicationReferences(chapter, composed, own), /Incomplete selected identity reviews/);
});
