#!/usr/bin/env node

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { sha256 } from './lib/people-content.mjs';
import { assertDossierPrimaryWitness, DossierWitnessError } from './lib/people-identity-dossiers.mjs';
import { peopleDigest } from './lib/people-identity-seal.mjs';
import { localNameKeys } from './lib/people-resolution.mjs';

function sourceInventory(packetBytes) {
  const packet = JSON.parse(packetBytes);
  assert.equal(packet.kind, 'source-chapter-dossier-review-packet');
  const { fingerprint, ...plan } = packet.plan;
  assert.equal(peopleDigest(plan), fingerprint, 'Changed source packet plan');
  const selected = new Set(packet.reviewCaseIds ?? packet.plan.cases.map(row => row.id));
  const cases = new Map(packet.plan.cases.filter(row => selected.has(row.id)).map(row => [row.id, row]));
  assert.equal(cases.size, selected.size, 'Unknown selected identity case');
  const people = new Map(packet.people.map(row => [row.localId, row]));
  assert.equal(people.size, packet.people.length, 'Duplicate source person');
  const units = new Map(packet.units.map(row => [`${row.book}:${row.chapter}:${row.id}`, row.zh]));
  assert.equal(units.size, packet.units.length, 'Duplicate primary unit');
  return { packet, sourcePacketSha256: sha256(packetBytes), cases, people, units };
}

function candidateWitnesses(person, units, people, nameEvidence) {
  const [book, chapter] = person.localId.split(':');
  const namesByUnit = new Map();
  const add = (id, names) => {
    if (!namesByUnit.has(id)) namesByUnit.set(id, new Set());
    for (const name of names) if (name) namesByUnit.get(id).add(name);
  };
  for (const claim of person.claims) {
    for (const id of claim.evidence) add(id, claim.predicate === 'name' ? [claim.value.zh] : []);
  }
  for (const mention of person.mentions) {
    add(`${book}:${chapter}:${mention.unit.id}`, mention.spans.zh.map(span => span.exact));
  }
  const preferred = person.preferredNameSuggestion.zh;
  const passing = [];
  for (const [id, names] of namesByUnit) {
    const quote = units.get(id);
    if (!quote || !id.startsWith(`${book}:${chapter}:`)) continue;
    const unitId = id.split(':')[2];
    const witness = { localId: person.localId, book, chapter, unitId, quote };
    try {
      assertDossierPrimaryWitness(witness, person, units, localNameKeys, nameEvidence, people);
    } catch (error) {
      if (!(error instanceof DossierWitnessError)) throw error;
      continue;
    }
    const nameLength = Math.max(0, ...[...names].filter(name => quote.includes(name)).map(name => [...name].length));
    passing.push({ witness, nameLength, hasPreferredName: !!preferred && [...preferred].length > 1 && quote.includes(preferred) });
  }
  return passing.sort((a, b) => Number(b.hasPreferredName) - Number(a.hasPreferredName) ||
    b.nameLength - a.nameLength || a.witness.quote.length - b.witness.quote.length ||
    a.witness.unitId.localeCompare(b.witness.unitId, 'en')).slice(0, 2);
}

export function suggestIdentityWitnessOffers(packetBytes) {
  const { packet, sourcePacketSha256, cases, people, units } = sourceInventory(packetBytes);
  const offers = [], missing = [], needsContext = [];
  const cached = new Map(), nameEvidence = new Map();
  for (const [caseId, item] of cases) {
    for (const localId of new Set([...item.localPeople, item.canonicalMembership.anchorLocalId])) {
      const person = people.get(localId);
      assert(person, `Missing source person ${localId} for ${caseId}`);
      if (!cached.has(localId)) cached.set(localId, candidateWitnesses(person, units, people, nameEvidence));
      const candidates = cached.get(localId);
      if (!candidates.length) missing.push({ caseId, localId });
      else if (candidates.every(candidate => candidate.nameLength < 2)) needsContext.push({ caseId, localId });
      for (const { witness } of candidates) offers.push({ caseId, localId, unitId: witness.unitId, quote: witness.quote });
    }
  }
  return { scope: packet.scope, sourcePacketSha256, planFingerprint: packet.plan.fingerprint, offers, missing, needsContext };
}

function exactWitness(inventory, caseId, row) {
  const item = inventory.cases.get(caseId);
  assert(item, `Unknown or out-of-scope witness case ${caseId}`);
  const { localId, unitId, quote } = row;
  const [book, chapter] = localId.split(':');
  const owners = new Set([...item.localPeople, item.canonicalMembership.anchorLocalId]);
  assert(owners.has(localId) && inventory.people.has(localId), `Witness person is outside the target or anchor for ${caseId}`);
  assert(typeof quote === 'string' && quote.trim() && inventory.units.get(`${book}:${chapter}:${unitId}`)?.includes(quote),
    `Witness is not an exact substring of ${book}/${chapter}/${unitId}`);
  return { localId, book, chapter, unitId, quote };
}

function sealWitnessChoices(inventory, offers) {
  assert(Array.isArray(offers) && offers.length, 'Provide explicit witness offers');
  const choices = offers.map(({ caseId, ...row }) => {
    const witness = exactWitness(inventory, caseId, row);
    const coordinates = { caseId, witness };
    return { id: peopleDigest(coordinates), ...coordinates };
  });
  assert.equal(new Set(choices.map(row => row.id)).size, choices.length, 'Duplicate exact witness choice');
  const deck = { schemaVersion: 1, scope: inventory.packet.scope, sourcePacketSha256: inventory.sourcePacketSha256,
    planFingerprint: inventory.packet.plan.fingerprint, choices };
  return { ...deck, choiceDeckSha256: peopleDigest(deck) };
}

// Choices are attached to the sealed native packet. An independent reviewer
// still selects the actual witnesses.
export function prepareIdentityWitnessChoices(packetBytes, offers) {
  return sealWitnessChoices(sourceInventory(packetBytes), offers);
}

function readSealedWitnessDeck(packetBytes, deck) {
  const inventory = sourceInventory(packetBytes);
  const offers = deck.choices.map(({ caseId, witness }) => ({ caseId, ...witness }));
  assert.deepEqual(deck, sealWitnessChoices(inventory, offers), 'Witness deck differs from the sealed native packet');
  return inventory;
}

function witnessRef(index) {
  return `W${index + 1}`;
}

function caseReferences(cases) {
  return [...cases.keys()].map((caseId, index) => ({ caseId, ref: `C${index + 1}` }));
}

export function displayIdentityWitnessChoices(packetBytes, deck) {
  const inventory = readSealedWitnessDeck(packetBytes, deck);
  const cases = caseReferences(inventory.cases);
  const references = new Map(cases.map(({ caseId, ref }) => [caseId, ref]));
  const { choices, ...binding } = deck;
  return { ...binding, cases, choices: choices.map(({ caseId, witness }, index) => ({
    ref: witnessRef(index), caseId, caseRef: references.get(caseId), witness,
  })) };
}

export function expandIdentityWitnessChoices(packetBytes, deck, response) {
  const inventory = readSealedWitnessDeck(packetBytes, deck);
  const { choiceDeckSha256, ...report } = response;
  assert.equal(choiceDeckSha256, deck.choiceDeckSha256, 'Reviewer did not bind the exact witness deck');
  assert.equal(report.planFingerprint, deck.planFingerprint, 'Reviewer report has a different plan');
  const byId = new Map(deck.choices.map(row => [row.id, row]));
  const byRef = new Map(deck.choices.map((row, index) => [witnessRef(index), row]));
  const casesByRef = new Map(caseReferences(inventory.cases).map(({ ref, caseId }) => [ref, caseId]));
  const reviews = report.reviews.map(({ caseRef, ...row }) => {
    if (caseRef === undefined) return row;
    assert(!Object.hasOwn(row, 'caseId'), 'Use one case identifier per identity review row');
    assert(casesByRef.has(caseRef), 'Unknown identity case reference');
    return { ...row, caseId: casesByRef.get(caseRef) };
  });
  assert.deepEqual(new Set(reviews.map(row => row.caseId)), new Set(inventory.cases.keys()), 'Incomplete identity review cases');
  assert.equal(reviews.length, inventory.cases.size, 'Duplicate identity review case');
  report.reviews = reviews.map(({ witnessChoiceIds, witnessRefs, retainCanonicalAssignment, retainSealedUncertainty, ...row }) => {
    const assignment = inventory.cases.get(row.caseId);
    const sealedUncertainty = assignment.proposal?.unresolvedIdentity === true;
    if (retainSealedUncertainty !== undefined) {
      assert(retainSealedUncertainty === true && row.verdict === 'approve' &&
        row.ambiguityReviewed === true && sealedUncertainty,
      'Explicit ambiguity review of the sealed unresolved case is required');
      assert(!Object.hasOwn(row, 'unresolvedIdentity'),
        'Use either sealed uncertainty or an explicit native uncertainty decision');
      row.unresolvedIdentity = true;
    }
    if (row.verdict === 'approve' && sealedUncertainty) {
      assert.equal(row.unresolvedIdentity, true, 'The sealed case requires unresolved identity uncertainty');
    }
    if (retainCanonicalAssignment !== undefined) {
      assert(retainCanonicalAssignment === true && row.verdict === 'approve' && row.membershipReviewed === true,
        'Explicit approval and membership review are required to retain the sealed canonical assignment');
      assert(!Object.hasOwn(row, 'canonicalPersonId') && !Object.hasOwn(row, 'membershipFingerprint'),
        'Use either the sealed canonical assignment or explicit native assignment fields');
      assert(typeof assignment.canonicalPersonId === 'string' &&
        typeof assignment.canonicalMembership.fingerprint === 'string', 'Missing sealed canonical assignment');
      row.canonicalPersonId = assignment.canonicalPersonId;
      row.membershipFingerprint = assignment.canonicalMembership.fingerprint;
    }
    if (witnessChoiceIds === undefined && witnessRefs === undefined) return row;
    assert(witnessChoiceIds === undefined || witnessRefs === undefined, 'Use one witness choice field per case');
    const selections = witnessRefs === undefined ? witnessChoiceIds : witnessRefs;
    const choices = witnessRefs === undefined ? byId : byRef;
    assert(Array.isArray(selections) && selections.length &&
      new Set(selections).size === selections.length, 'Expected distinct witness choices');
    const witnesses = selections.map(selection => {
      const choice = choices.get(selection);
      assert.equal(choice?.caseId, row.caseId, 'Unknown witness choice or choice belongs to another case');
      return choice.witness;
    });
    assert.equal(row.sourceWitnesses, undefined, 'Use either exact witness choices or native source witness rows for a case');
    return { ...row, sourceWitnesses: witnesses };
  });
  return report;
}

function main() {
  const { values, positionals } = parseArgs({ options: { packet: { type: 'string' }, offers: { type: 'string' },
    deck: { type: 'string' }, review: { type: 'string' }, suggest: { type: 'boolean' }, display: { type: 'boolean' } } });
  const { packet, offers, deck, review, suggest, display } = values;
  const modes = [offers, review, suggest, display].filter(Boolean);
  assert(!positionals.length && packet && modes.length === 1 && Boolean(deck) === Boolean(review || display),
    'Usage: --packet SOURCE_JSON with --suggest, --offers WITNESS_ROWS_JSON, or --deck SEALED_CHOICES_JSON with --display or --review REVIEW_JSON');
  const bytes = readFileSync(packet);
  const read = file => JSON.parse(readFileSync(file));
  const result = suggest ? suggestIdentityWitnessOffers(bytes) : offers ? prepareIdentityWitnessChoices(bytes, read(offers)) :
    display ? displayIdentityWitnessChoices(bytes, read(deck)) : expandIdentityWitnessChoices(bytes, read(deck), read(review));
  process.stdout.write(JSON.stringify(result, null, 2) + '\n');
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
