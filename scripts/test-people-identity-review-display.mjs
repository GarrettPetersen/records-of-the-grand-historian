import assert from 'node:assert/strict';
import test from 'node:test';
import { sha256 } from './lib/people-content.mjs';
import { peopleDigest } from './lib/people-identity-seal.mjs';
import { pageIdentityReviewEvidence, prepareIdentityReviewDisplay } from './prepare-people-identity-review-display.mjs';

const scope = { book: 'fixture', chapter: '001' };
const primary = 'fixture:001:p001';
const companion = 'fixture:001:p002';
const source = 'fixture:001:s0001';
const claim = ['fixture:001:c0001', 'name', { zh: '甲' }, 'explicit', [source]];
const mention = ['fixture:001:m0001', 's0001', 'personal-name', { zh: ['甲'] }, null];
const dossiers = [{ id: 'candidate-a', names: [['甲', ['甲'], ['personal']]] }, { id: 'candidate-b', names: [] }];
const part = {
  kind: 'bounded-dossier-source-review-transport', scope, planFingerprint: 'plan', sourcePacketSha256: 'source',
  reviewCases: [{ caseId: 'case', localPeople: [primary], canonicalMembership: { anchorLocalId: primary,
    protectedLocalPeople: [primary, companion] }, candidateDossiers: ['candidate-a'] }],
  people: [
    { localId: primary, claims: [claim], mentions: [mention] },
    { localId: companion, claims: [claim, [...claim.slice(0, 4), ['fixture:001:s0002']]], mentions: [] },
  ],
  units: [{ ...scope, id: 's0001', zh: '甲與乙', literal: 'Jia and Yi', en: 'Jia and Yi' },
    { ...scope, id: 's0002', zh: '乙卒', literal: 'Yi died', en: 'Yi died' }],
  candidateDossiers: dossiers,
};
const raw = Buffer.from(JSON.stringify(part));
const deckBody = { scope, sourcePacketSha256: 'sha256:source', planFingerprint: 'plan',
  choices: [{ caseId: 'case', witness: { localId: primary, ...scope, unitId: 's0001', quote: '甲' } }] };
const deck = { ...deckBody, choiceDeckSha256: peopleDigest(deckBody) };
const request = { transportSha256: sha256(raw), collection: 'claims', ids: [companion], offset: 0, limit: 1 };

test('shows exact membership and witnesses and pages the original omitted evidence', () => {
  const display = prepareIdentityReviewDisplay(raw, deck);
  assert.deepEqual(display.reviewCases, part.reviewCases);
  assert.deepEqual(display.units, part.units.slice(0, 1));
  assert.deepEqual(display.people.map(p => p.localId), [primary]);
  assert.deepEqual(display.evidenceIndex.personIds, [primary, companion]);
  assert.deepEqual(display.candidateDossiers, dossiers.slice(0, 1));
  const page = pageIdentityReviewEvidence(raw, request);
  assert.equal(page.nextOffset, 1);
  const end = pageIdentityReviewEvidence(raw, { ...request, offset: page.nextOffset });
  assert.equal(end.nextOffset, null);
  assert.deepEqual([...page.rows, ...end.rows].map(row => row.row), part.people[1].claims);
  assert.deepEqual(pageIdentityReviewEvidence(raw, { ...request, collection: 'mentions', ids: [primary] }).rows,
    [{ localId: primary, row: mention }]);
  assert.deepEqual(pageIdentityReviewEvidence(raw, { ...request, collection: 'dossiers', ids: ['candidate-b'] }).rows,
    dossiers.slice(1));
});

test('rejects unsealed references, unbounded pages and changed witness bindings', () => {
  assert.throws(() => pageIdentityReviewEvidence(raw, { ...request, ids: ['fixture:001:p999'] }), /outside the sealed/u);
  assert.throws(() => pageIdentityReviewEvidence(raw, { ...request, transportSha256: 'sha256:other' }), /different sealed/u);
  assert.throws(() => pageIdentityReviewEvidence(raw, { ...request, limit: 101 }), /limit of 1 to 100/u);
  const outside = structuredClone(deckBody);
  outside.choices[0].witness.localId = companion;
  assert.throws(() => prepareIdentityReviewDisplay(raw, { ...outside, choiceDeckSha256: peopleDigest(outside) }),
    /outside its case/u);
  assert.throws(() => prepareIdentityReviewDisplay(raw, { ...deck, choiceDeckSha256: 'sha256:other' }), /digest differs/u);
});
