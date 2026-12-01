import assert from 'node:assert/strict';
import test from 'node:test';
import { sha256 } from './lib/people-content.mjs';
import { sharedDeathWitnesses, validateSharedDeathWitnesses } from './screen-people-shared-death-witnesses.mjs';

const value = { dateContext: { sourceDate: { text: '九月四日' } } };

function fixture(surfaces, evidence) {
  const people = ['p001', 'p002', 'p003'];
  const extraction = {
    schemaVersion: 2,
    people: people.map(id => [id, [id], 'historical', 'Official', {}]),
    claims: people.map(id => [id, 'death', value, 'strongly-inferred', ['s0001']]),
    surfaces,
  };
  const audit = {
    status: 'audited', extractionHash: sha256(JSON.stringify(extraction)),
    itemChecks: people.map((id, index) => ({ id: `claim-${index + 1}`, verdict: 'supported', evidence: evidence(id) })),
  };
  return { extraction, audit };
}

test('flags concentrated reliance on one unnamed death witness despite distinct published reasons', () => {
  const { extraction, audit } = fixture([], () => [{ unit: 's0001', quote: '九月四日，晉王即位，鐵失及其黨皆伏誅。' }]);
  audit.itemChecks.forEach(check => { check.reason = `Independently phrased check for ${check.id}.`; });
  assert.deepEqual(sharedDeathWitnesses(extraction, audit), [{
    unit: 's0001', subjects: 3, claims: extraction.people.map(([personId], index) => ({
      claimId: `claim-${index + 1}`, personId, value,
    })),
  }]);
  assert.throws(() => validateSharedDeathWitnesses(extraction, audit),
    /s0001 \(claim-1\/p001, claim-2\/p002, claim-3\/p003\)/u);
});

test('a named Chinese witness or multiple cited units take a claim out of the shared-only group', () => {
  const named = fixture([['p001', 'personal-name', 'zh', '甲', [['s0001', [0]]]]], () => [{ unit: 's0001' }]);
  assert.deepEqual(sharedDeathWitnesses(named.extraction, named.audit), []);
  const corroborated = fixture([], person => person === 'p001' ? [{ unit: 's0001' }, { unit: 's0002' }] : [{ unit: 's0001' }]);
  assert.deepEqual(sharedDeathWitnesses(corroborated.extraction, corroborated.audit), []);
  validateSharedDeathWitnesses(corroborated.extraction, corroborated.audit);
  assert.throws(() => sharedDeathWitnesses(corroborated.extraction, { ...corroborated.audit, extractionHash: '' }), /pinned to the extraction/u);
});

test('counts unique people and ignores directly reported deaths and non-death events', () => {
  const { extraction, audit } = fixture([], () => [{ unit: 's0001' }]);
  extraction.claims[1][0] = 'p001';
  extraction.claims.push(['p004', 'death', value, 'explicit', ['s0001']],
    ['p005', 'attestation', value, 'strongly-inferred', ['s0001']]);
  audit.extractionHash = sha256(JSON.stringify(extraction));
  audit.itemChecks.push(...['claim-4', 'claim-5'].map(id => ({ id, verdict: 'supported', evidence: [{ unit: 's0001' }] })));
  assert.deepEqual(sharedDeathWitnesses(extraction, audit), []);
});

test('multiple quotations from the same witness and English-only mentions do not clear the finding', () => {
  const { extraction, audit } = fixture([['p001', 'personal-name', 'en', 'Tie Shi', [['s0001', [0]]]]],
    () => [{ unit: 's0001', quote: '九月四日' }, { unit: 's0001', quote: '皆伏誅' }]);
  assert.equal(sharedDeathWitnesses(extraction, audit)[0].subjects, 3);
});

test('reads Chinese mentions and dated claims in object-form extractions', () => {
  const { extraction, audit } = fixture([], () => [{ unit: 's0001' }]);
  const objectForm = {
    schemaVersion: 1,
    people: extraction.people.map(([localId]) => ({ localId })),
    claims: extraction.claims.map(([subject, predicate, value, certainty, evidence]) => ({ subject, predicate, value, certainty, evidence })),
    mentions: [],
  };
  audit.extractionHash = sha256(JSON.stringify(objectForm));
  assert.equal(sharedDeathWitnesses(objectForm, audit)[0].subjects, 3);
  objectForm.mentions.push({ language: 'zh', person: 'p001', unit: { id: 'test:001:s0001' } });
  audit.extractionHash = sha256(JSON.stringify(objectForm));
  assert.deepEqual(sharedDeathWitnesses(objectForm, audit), []);
});
