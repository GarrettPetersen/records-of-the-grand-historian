import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { assertDossierPrimaryWitness, DossierWitnessError } from './lib/people-identity-dossiers.mjs';
import { localNameKeys } from './lib/people-resolution.mjs';

const fixture = JSON.parse(readFileSync(new URL('./fixtures-people-xintangshu-213-witnesses.json', import.meta.url)));

function setup(localId) {
  const { witnesses, units, people } = structuredClone(fixture);
  const witness = witnesses.find(row => row.localId === localId);
  return { witness, units: new Map(Object.entries(units)), people: new Map(people.map(row => [row.localId, row])) };
}

function verify({ witness, units, people }) {
  assertDossierPrimaryWitness(witness, people.get(witness.localId), units, localNameKeys, new Map(), people);
}

for (const { localId } of fixture.witnesses) {
  test(`exact source and relationship graph bind ${localId} without inventing a mention`, () => {
    const exact = setup(localId);
    verify(exact);
    const subject = exact.people.get(localId);
    subject.claims = subject.claims.filter(claim => claim.predicate !== 'family-relationship');
    assert.throws(() => verify(exact), DossierWitnessError);
  });
}

test('a paternal aunt cannot be replaced with a maternal aunt', () => {
  const exact = setup('xintangshu:213:p004');
  const nephew = exact.people.get('xintangshu:213:p001');
  const relation = nephew.claims.find(claim => claim.predicate === 'family-relationship');
  relation.value.objectRole = 'maternal-aunt';
  assert.throws(() => verify(exact), DossierWitnessError);
});

test('half-brothers cannot be bound to the same unnamed mother', () => {
  const exact = setup('xintangshu:213:p030');
  const otherMother = exact.people.get('xintangshu:213:p031');
  const relation = otherMother.claims.find(claim => claim.predicate === 'family-relationship');
  relation.value.personId = 'xintangshu:213:p028';
  assert.throws(() => verify(exact), DossierWitnessError);
});

test('a different intermediary cannot attest the older brother', () => {
  const exact = setup('xintangshu:213:p093');
  const niece = exact.people.get('xintangshu:213:p094');
  const kinship = niece.claims.find(claim => claim.value.relation === 'kin-of');
  kinship.value.intermediaryPersonIds = ['xintangshu:213:p028'];
  assert.throws(() => verify(exact), DossierWitnessError);
});

test('the unnamed mother needs the exact named older brother in the adjoining unit', () => {
  const exact = setup('xintangshu:213:p031');
  exact.units.delete('xintangshu:213:s0057');
  assert.throws(() => verify(exact), DossierWitnessError);
});
