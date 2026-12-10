import test from 'node:test';
import assert from 'node:assert/strict';
import { sha256 } from './lib/people-content.mjs';
import { prepareDateWitnessChoices, expandDateWitnessChoices } from './prepare-people-date-witness-choices.mjs';

const units = [{ id: 's0010', zh: '世祖踐祚，任遇彌重。' }];
const payload = { book: 'beiqishu', chapter: '040', sourceHash: sha256(JSON.stringify(units)),
  units, items: [{ id: 'claim-176' }, { id: 'hints-p001' }], people: [{ id: 'p001' }] };
const packet = Buffer.from(JSON.stringify(payload));
const offer = { group: 'itemChecks', checkId: 'claim-176', unit: 's0010', quote: '世祖踐祚' };

test('date witnesses expand to the same current source without rewriting the judgment', () => {
  const deck = prepareDateWitnessChoices(packet, [offer]);
  const reason = 'The succession is source evidence for this chronology.';
  const report = expandDateWitnessChoices(packet, deck, { witnessDeckSha256: deck.witnessDeckSha256,
    itemChecks: [{ id: 'claim-176', reason, verdict: 'supported', witnessChoiceIds: [deck.choices[0].id] }],
    personChecks: [] });
  assert.deepEqual(report.itemChecks, [{ id: 'claim-176', reason, verdict: 'supported',
    evidence: [{ unit: 's0010', quote: '世祖踐祚' }] }]);
  assert.equal(report.witnessDeckSha256, undefined);
});

test('mistyped, duplicate and out-of-scope witness offers fail before dispatch', () => {
  assert.throws(() => prepareDateWitnessChoices(packet, [{ ...offer, quote: '世祖踗祚' }]), /exact Chinese source/);
  assert.throws(() => prepareDateWitnessChoices(packet, [offer, offer]), /Duplicate/);
  assert.throws(() => prepareDateWitnessChoices(packet, [{ ...offer, checkId: 'p001' }]), /check scope/);
  assert.throws(() => prepareDateWitnessChoices(Buffer.from(JSON.stringify({ ...payload, sourceHash: 'changed' })), [offer]), /differ from their seal/);
});

test('witness choice ownership, deck binding and author-supplied evidence survive replay', () => {
  const deck = prepareDateWitnessChoices(packet, [offer]);
  const reference = { witnessDeckSha256: deck.witnessDeckSha256, personChecks: [],
    itemChecks: [{ id: offer.checkId, witnessChoiceIds: [deck.choices[0].id] }] };
  assert.throws(() => expandDateWitnessChoices(packet, deck, { ...reference, witnessDeckSha256: 'changed' }), /exact chronology witness deck/);
  assert.throws(() => expandDateWitnessChoices(packet, deck, { ...reference, itemChecks: [
    { ...reference.itemChecks[0], id: 'hints-p001' },
  ] }), /different check/);
  assert.throws(() => expandDateWitnessChoices(packet, deck, { ...reference, itemChecks: [
    { ...reference.itemChecks[0], evidence: [] },
  ] }), /choices or literal evidence/);
  const direct = [{ id: 'hints-p001', evidence: [{ unit: 's0010', quote: '任遇彌重' }] }];
  assert.deepEqual(expandDateWitnessChoices(packet, deck, { ...reference, itemChecks: direct }).itemChecks, direct);
});
