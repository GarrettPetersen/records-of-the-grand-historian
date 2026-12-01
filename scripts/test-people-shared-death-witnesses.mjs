import assert from 'node:assert/strict';
import test from 'node:test';
import { sha256 } from './lib/people-content.mjs';
import { sharedDeathWitnesses } from './screen-people-shared-death-witnesses.mjs';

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
  const { extraction, audit } = fixture([], () => [{ unit: 's0001' }]);
  audit.itemChecks.forEach(check => { check.reason = `Independently phrased check for ${check.id}.`; });
  assert.deepEqual(sharedDeathWitnesses(extraction, audit), [{
    unit: 's0001', subjects: 3, claims: extraction.people.map(([personId], index) => ({
      claimId: `claim-${index + 1}`, personId, value,
    })),
  }]);
});

test('a named Chinese witness or multiple cited units take a claim out of the shared-only group', () => {
  const named = fixture([['p001', 'personal-name', 'zh', '甲', [['s0001', [0]]]]], () => [{ unit: 's0001' }]);
  assert.deepEqual(sharedDeathWitnesses(named.extraction, named.audit), []);
  const corroborated = fixture([], person => person === 'p001' ? [{ unit: 's0001' }, { unit: 's0002' }] : [{ unit: 's0001' }]);
  assert.deepEqual(sharedDeathWitnesses(corroborated.extraction, corroborated.audit), []);
  assert.throws(() => sharedDeathWitnesses(corroborated.extraction, { ...corroborated.audit, extractionHash: '' }), /pinned to the extraction/u);
});
