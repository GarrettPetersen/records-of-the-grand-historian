import assert from 'node:assert/strict';
import test from 'node:test';
import { displayIdentityWitnessChoices, expandIdentityWitnessChoices, prepareIdentityWitnessChoices, suggestIdentityWitnessOffers } from './prepare-people-identity-witness-choices.mjs';
import { peopleDigest } from './lib/people-identity-seal.mjs';

const people = ['fixture:001:p001', 'fixture:001:p002'];
const scope = { book: 'fixture', chapter: '001' };
const plan = { scope, cases: people.map((id, i) => ({ id: `case-${i}`, localPeople: [id],
  canonicalPersonId: `person-${i}`, proposal: { unresolvedIdentity: i === 0 },
  canonicalMembership: { anchorLocalId: id, fingerprint: peopleDigest({ id }) } })) };
const packet = Buffer.from(JSON.stringify({ kind: 'source-chapter-dossier-review-packet', scope,
  plan: { ...plan, fingerprint: peopleDigest(plan) }, people: people.map(localId => ({ localId })),
  units: [{ ...scope, id: 's0001', zh: '程顥雲' }, { ...scope, id: 's0002', zh: '文宗即位' }] }));
const offers = [{ caseId: 'case-0', localId: people[0], unitId: 's0001', quote: '程顥' },
  { caseId: 'case-1', localId: people[1], unitId: 's0002', quote: '文宗' }];

test('suggests native-valid evidence in selected cases and preserves context for a short name', () => {
  const source = JSON.parse(packet);
  source.reviewCaseIds = ['case-0'];
  source.people[0] = { localId: people[0], preferredNameSuggestion: { zh: '顥', en: 'Hao' }, claims: [],
    mentions: [{ unit: { id: 's0001' }, spans: { zh: [{ exact: '顥' }] } },
      { unit: { id: 's0002' }, spans: { zh: [{ exact: '顥' }] } }] };
  const scopedPacket = Buffer.from(JSON.stringify(source));
  const result = suggestIdentityWitnessOffers(scopedPacket);
  assert.deepEqual(result.offers, [{ ...offers[0], quote: '程顥雲' }]);
  assert.deepEqual(result.needsContext, [{ caseId: 'case-0', localId: people[0] }]);
  assert.deepEqual(result.missing, []);
  assert.equal(prepareIdentityWitnessChoices(scopedPacket, result.offers).sourcePacketSha256, result.sourcePacketSha256);
  source.people[0].mentions.shift();
  const missing = suggestIdentityWitnessOffers(Buffer.from(JSON.stringify(source)));
  assert.deepEqual(missing.offers, []);
  assert.deepEqual(missing.missing, [{ caseId: 'case-0', localId: people[0] }]);
});

test('an independent choice supplies exact native coordinates without rewriting the verdict or prose', () => {
  const deck = prepareIdentityWitnessChoices(packet, offers);
  const response = { choiceDeckSha256: deck.choiceDeckSha256, planFingerprint: deck.planFingerprint,
    reviews: deck.choices.map(choice => ({ caseId: choice.caseId, verdict: 'hold', reason: 'A specific attribution needs review.',
      witnessChoiceIds: [choice.id] })) };
  const report = expandIdentityWitnessChoices(packet, deck, response);
  assert.deepEqual(report.reviews[0].sourceWitnesses, [deck.choices[0].witness]);
  assert.deepEqual(report.reviews.map(r => [r.verdict, r.reason]), response.reviews.map(r => [r.verdict, r.reason]));
  assert(!Object.hasOwn(report, 'choiceDeckSha256'));
});

test('typos, substituted cases, duplicate response rows and edited decks fail closed', () => {
  assert.throws(() => prepareIdentityWitnessChoices(packet, [{ ...offers[0], quote: '程颢' }]), /exact substring/u);
  const deck = prepareIdentityWitnessChoices(packet, offers);
  const response = { choiceDeckSha256: deck.choiceDeckSha256, planFingerprint: deck.planFingerprint,
    reviews: deck.choices.map(choice => ({ caseId: choice.caseId, witnessChoiceIds: [choice.id] })) };
  const changed = { ...response, reviews: [{ ...response.reviews[0], witnessChoiceIds: [deck.choices[1].id] }, response.reviews[1]] };
  assert.throws(() => expandIdentityWitnessChoices(packet, deck, changed), /belongs to another case/u);
  assert.throws(() => expandIdentityWitnessChoices(packet, deck, { ...response, reviews: [...response.reviews, response.reviews[0]] }), /Duplicate identity/u);
  const forgedDeck = { ...deck, choiceDeckSha256: 'forged' };
  assert.throws(() => expandIdentityWitnessChoices(packet, forgedDeck, response), /differs from the sealed/u);
});

test('short witness labels resolve only for the exact deck and selected case', () => {
  const deck = prepareIdentityWitnessChoices(packet, offers);
  const { choices, choiceDeckSha256, planFingerprint } = displayIdentityWitnessChoices(packet, deck);
  assert.deepEqual(choices, [
    { ref: 'W1', caseId: 'case-0', caseRef: 'C1', witness: deck.choices[0].witness },
    { ref: 'W2', caseId: 'case-1', caseRef: 'C2', witness: deck.choices[1].witness },
  ]);
  const response = { choiceDeckSha256, planFingerprint,
    reviews: choices.map(({ caseId, ref }) => ({ caseId, witnessRefs: [ref] })) };
  assert.deepEqual(expandIdentityWitnessChoices(packet, deck, response).reviews,
    choices.map(({ caseId, witness }) => ({ caseId, sourceWitnesses: [witness] })));
  const reordered = prepareIdentityWitnessChoices(packet, [...offers].reverse());
  assert.throws(() => expandIdentityWitnessChoices(packet, reordered, response), /bind the exact witness deck/u);
  for (const fields of [{ witnessRefs: ['W2'] }, { witnessRefs: ['W3'] }]) {
    assert.throws(() => expandIdentityWitnessChoices(packet, deck, {
      ...response, reviews: [{ ...response.reviews[0], ...fields }, response.reviews[1]],
    }), /belongs to another case/u);
  }
  assert.throws(() => expandIdentityWitnessChoices(packet, deck, {
    ...response, reviews: [{ ...response.reviews[0], witnessChoiceIds: [deck.choices[0].id] }, response.reviews[1]],
  }), /one witness choice field/u);
});

test('case labels are bound to the exact packet and expand without changing the native report', () => {
  const deck = prepareIdentityWitnessChoices(packet, offers);
  const { choices, cases, choiceDeckSha256, planFingerprint } = displayIdentityWitnessChoices(packet, deck);
  assert.deepEqual(cases, [{ caseId: 'case-0', ref: 'C1' }, { caseId: 'case-1', ref: 'C2' }]);
  const response = { choiceDeckSha256, planFingerprint, reviews: choices.map(({ caseRef, ref }) => ({
    caseRef, witnessRefs: [ref],
  })) };
  assert.deepEqual(expandIdentityWitnessChoices(packet, deck, response).reviews,
    choices.map(({ caseId, witness }) => ({ caseId, sourceWitnesses: [witness] })));
  for (const [fields, error] of [
    [{ caseRef: 'C3' }, /Unknown identity case/u],
    [{ caseId: 'case-0' }, /one case identifier/u],
    [{ caseRef: 'C2' }, /Incomplete identity review cases/u],
    [{ witnessRefs: ['W2'] }, /belongs to another case/u],
  ]) {
    assert.throws(() => expandIdentityWitnessChoices(packet, deck, {
      ...response, reviews: [{ ...response.reviews[0], ...fields }, response.reviews[1]],
    }), error);
  }
  const otherPacket = Buffer.from(packet.toString() + '\n');
  const otherDeck = prepareIdentityWitnessChoices(otherPacket, offers);
  assert.throws(() => expandIdentityWitnessChoices(otherPacket, otherDeck, response), /bind the exact witness deck/u);
});

test('binds an explicitly retained canonical assignment to the exact reviewed case', () => {
  const deck = prepareIdentityWitnessChoices(packet, offers);
  const response = { choiceDeckSha256: deck.choiceDeckSha256, planFingerprint: deck.planFingerprint,
    reviews: deck.choices.map(choice => ({
      caseId: choice.caseId, verdict: 'approve', membershipReviewed: true,
      retainCanonicalAssignment: true, unresolvedIdentity: choice.caseId === 'case-0',
      reason: 'The original assignment is supported.',
      witnessChoiceIds: [choice.id],
    })) };
  const report = expandIdentityWitnessChoices(packet, deck, response);
  for (const [i, row] of report.reviews.entries()) {
    assert.equal(row.canonicalPersonId, plan.cases[i].canonicalPersonId);
    assert.equal(row.membershipFingerprint, plan.cases[i].canonicalMembership.fingerprint);
    assert.equal(row.reason, response.reviews[i].reason);
    assert.deepEqual(row.sourceWitnesses, [deck.choices[i].witness]);
    assert(!Object.hasOwn(row, 'retainCanonicalAssignment'));
    assert(!Object.hasOwn(response.reviews[i], 'canonicalPersonId'));
  }
  for (const fields of [
    { verdict: 'hold' }, { membershipReviewed: false }, { retainCanonicalAssignment: false },
  ]) {
    const invalid = { ...response, reviews: [{ ...response.reviews[0], ...fields }, response.reviews[1]] };
    assert.throws(() => expandIdentityWitnessChoices(packet, deck, invalid), /Explicit approval and membership review/u);
  }
  const mixed = { ...response, reviews: [{ ...response.reviews[0], canonicalPersonId: 'different' }, response.reviews[1]] };
  assert.throws(() => expandIdentityWitnessChoices(packet, deck, mixed), /either the sealed canonical assignment/u);
});

test('binds an affirmative decision to preserve uncertainty in the sealed case', () => {
  const deck = prepareIdentityWitnessChoices(packet, offers);
  const uncertain = { caseId: 'case-0', verdict: 'approve', ambiguityReviewed: true, retainSealedUncertainty: true };
  const certain = { caseId: 'case-1', verdict: 'approve', ambiguityReviewed: true, unresolvedIdentity: false };
  const response = { choiceDeckSha256: deck.choiceDeckSha256, planFingerprint: deck.planFingerprint,
    reviews: [uncertain, certain] };
  const report = expandIdentityWitnessChoices(packet, deck, response);
  assert.deepEqual(report.reviews, [
    { caseId: 'case-0', verdict: 'approve', ambiguityReviewed: true, unresolvedIdentity: true }, certain,
  ]);
  for (const fields of [{ verdict: 'hold' }, { ambiguityReviewed: false }, { retainSealedUncertainty: false }]) {
    assert.throws(() => expandIdentityWitnessChoices(packet, deck,
      { ...response, reviews: [{ ...uncertain, ...fields }, certain] }), /Explicit ambiguity review/u);
  }
  assert.throws(() => expandIdentityWitnessChoices(packet, deck,
    { ...response, reviews: [{ ...uncertain, unresolvedIdentity: false }, certain] }), /either sealed uncertainty/u);
  assert.throws(() => expandIdentityWitnessChoices(packet, deck,
    { ...response, reviews: [uncertain, { ...uncertain, caseId: certain.caseId }] }), /sealed unresolved case/u);
  assert.throws(() => expandIdentityWitnessChoices(packet, deck,
    { ...response, reviews: [{ ...certain, caseId: uncertain.caseId }, certain] }), /requires unresolved identity uncertainty/u);
});
