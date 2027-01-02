import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import {inferredKinshipWitness} from './lib/people-inferred-relative-witness.mjs';
import { assertDossierPrimaryWitness, DossierWitnessError } from './lib/people-identity-dossiers.mjs';
import { reviewedInferredSourceReferences } from './lib/people-inferred-source-references.mjs';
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


test('negated aunt and marriage clauses do not bind an inferred relative', () => {
  for (const [localId, clause] of [
    ['xintangshu:213:p004', '希逸母即其姑'],
    ['xintangshu:213:p093', '師道以兄女妻之'],
  ]) {
    const exact = setup(localId);
    verify(exact);
    exact.witness.quote = exact.witness.quote.replace(clause, '非' + clause);
    exact.units.set('xintangshu:213:' + exact.witness.unitId, exact.witness.quote);
    assert.throws(() => verify(exact), DossierWitnessError);
  }
});

test('reviewed exact graph witnesses yield inferred references without inline mentions', () => {
  const descriptions = new Map([
    ['s0002', 'Xiyi’s mother was his paternal aunt.'],
    ['s0056', 'Shidao was his younger half-brother by a different mother.'],
    ['s0131', 'Shidao married his elder brother’s daughter to Wang Chengqing.'],
  ]);
  const scope = {book:'xintangshu',chapter:'213'};
  for (const {localId} of fixture.witnesses) {
    const exact = setup(localId);
    const units = [...exact.units].map(([sourceId,zh], index) => {
      const id = sourceId.split(':').at(-1);
      return {id, zh, en:descriptions.get(id), kind:'paragraph-sentence', blockIndex:index, collection:'sentences', itemIndex:0};
    });
    const person = exact.people.get(localId);
    const corpus = {chapters:[{extraction:scope,packet:{units}}],localPeople:exact.people};
    const reviewed = {scope,retained:[{caseId:'fixture',canonicalPersonId:'per_FIXTURE',localPeople:[localId],sourceWitnesses:[exact.witness]}]};
    assert.deepEqual(reviewedInferredSourceReferences([person], corpus, 'per_FIXTURE', []), []);
    const [reference] = reviewedInferredSourceReferences([person], corpus, 'per_FIXTURE', [reviewed]);
    assert.equal(reference.unitId, exact.witness.unitId);
    assert.deepEqual(reference.kinds, ['inferred-kinship']);
    assert.deepEqual(reference.languages, ['zh','en']);
    assert.deepEqual(reference.mentionRefs, []);
    assert.deepEqual(person.mentions, []);
  }
});

const prefix = 'qingshigao:386:';
const citation = prefix + 's0255';
const preceding = prefix + 's0254';
const source = '五年，以題穆宗神主，加太子太傅，復以實錄告成，推恩其子景灃晉秩郎中，侄景星賜舉人。';

function sourceFixture() {
  const person = local => ({localId: prefix + local, mentions: [], claims: []});
  const parent = person('p086');
  const uncle = person('p019');
  const nephew = person('p087');
  parent.mentionException = 'Unnamed parent inferred from an explicit nephew relationship.';
  parent.claims.push({
    subject: parent.localId, predicate: 'name', certainty: 'strongly-inferred',
    value: {kind: 'descriptive-kinship'}, evidence: [citation],
  });
  const edge = (from, to, certainty, value) => {
    const claim = {
      subject: from.localId, predicate: 'family-relationship', certainty,
      value: {...value, personId: to.localId}, evidence: [citation],
    };
    from.claims.push(claim);
    return claim;
  };
  const kin = edge(nephew, uncle, 'explicit', {
    relation: 'kin-of', line: 'paternal', subjectRole: 'nephew', objectRole: 'uncle',
    generationDistance: 1, kinshipTerm: {zh: '侄'}, intermediaryPersonIds: [parent.localId],
  });
  edge(parent, uncle, 'strongly-inferred', {relation: 'sibling-of'});
  edge(uncle, parent, 'strongly-inferred', {relation: 'sibling-of'});
  edge(parent, nephew, 'strongly-inferred', {relation: 'parent-of', parentage: 'biological'});
  edge(nephew, parent, 'strongly-inferred', {relation: 'child-of', parentage: 'biological'});
  const units = new Map([[citation, source], [preceding, '恭親王、寶鋆等議定。']]);
  const people = new Map([parent, uncle, nephew].map(record => [record.localId, record]));
  const names = new Map([[uncle, new Map([[preceding, ['寶鋆']]])], [nephew, new Map([[citation, ['景星']]])]]);
  const namesAt = (record, unit) => names.get(record)?.get(unit) ?? [];
  const verify = () => inferredKinshipWitness(parent, citation, units.get(citation), units, people, namesAt, value => value);
  return {verify, kin, units, parent};
}

test('unnamed parent witness requires the exact Qing biography relationship and reciprocal edges', () => {
  assert.equal(sourceFixture().verify(), true);

  const unboundParent = sourceFixture();
  unboundParent.kin.value.intermediaryPersonIds = [];
  assert.equal(unboundParent.verify(), false);

  const missingReciprocal = sourceFixture();
  missingReciprocal.parent.claims.pop();
  assert.equal(missingReciprocal.verify(), false);

  const changedSource = sourceFixture();
  changedSource.units.set(citation, source.replace('侄景星', '子景星'));
  assert.equal(changedSource.verify(), false);

  const missingPreceding = sourceFixture();
  missingPreceding.units.delete(preceding);
  assert.equal(missingPreceding.verify(), false);
});
