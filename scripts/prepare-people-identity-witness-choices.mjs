#!/usr/bin/env node

import { parallelIdentityWitnessPair } from './lib/people-parallel-identity-witness.mjs';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { sha256 } from './lib/people-content.mjs';
import { peopleDigest } from './lib/people-identity-seal.mjs';

function sourceInventory(packetBytes) {
  const packet = JSON.parse(packetBytes);
  assert.equal(packet.kind, 'source-chapter-dossier-review-packet');
  const { fingerprint, ...plan } = packet.plan;
  assert.equal(peopleDigest(plan), fingerprint, 'Changed source packet plan');
  const selected = new Set(packet.reviewCaseIds ?? packet.plan.cases.map(row => row.id));
  const cases = new Map(packet.plan.cases.filter(row => selected.has(row.id)).map(row => [row.id, row]));
  assert.equal(cases.size, selected.size, 'Unknown selected identity case');
  const people = new Map(packet.people.map(row => [row.localId, row]));
  const units = new Map(packet.units.map(row => [`${row.book}:${row.chapter}:${row.id}`, row.zh]));
  assert.equal(units.size, packet.units.length, 'Duplicate primary unit');
  return { packet, sourcePacketSha256: sha256(packetBytes), cases, people, units };
}

function exactWitness(inventory, caseId, row) {
  const item = inventory.cases.get(caseId);
  assert(item, `Unknown or out-of-scope witness case ${caseId}`);
  const { localId, unitId, quote } = row;
  const [personBook, personChapter] = localId.split(':');
  const book = row.book ?? personBook, chapter = row.chapter ?? personChapter;
  const owners = new Set([...item.localPeople, item.canonicalMembership.anchorLocalId]);
  assert(owners.has(localId) && inventory.people.has(localId), `Witness person is outside the target or anchor for ${caseId}`);
  if (book !== personBook || chapter !== personChapter) {
    const exact = parallelIdentityWitnessPair(inventory.people.get(localId), inventory.units);
    assert(exact.some(w => w.book === book && w.chapter === chapter && w.unitId === unitId && w.quote === quote),
      'An external witness must be the exact documented parallel');
  }
  assert(typeof quote === 'string' && quote.trim() && inventory.units.get(`${book}:${chapter}:${unitId}`)?.includes(quote),
    `Witness is not an exact substring of ${book}/${chapter}/${unitId}`);
  return { localId, book, chapter, unitId, quote };
}

// Choices are attached to the sealed native packet, with no changes to its
// transport bytes. An independent reviewer still selects the actual witnesses.
export function prepareIdentityWitnessChoices(packetBytes, offers) {
  const inventory = sourceInventory(packetBytes);
  assert(Array.isArray(offers), 'Provide explicit witness offers');
  const choices = offers.map(({ caseId, ...row }) => {
    const witness = exactWitness(inventory, caseId, row);
    const coordinates = { caseId, witness };
    return { id: peopleDigest(coordinates), ...coordinates };
  });
  const ids = new Set(choices.map(row => row.id));
  assert.equal(ids.size, choices.length, 'Duplicate exact witness choice');
  for (const [caseId, item] of inventory.cases) {
    for (const localId of new Set([...item.localPeople, item.canonicalMembership.anchorLocalId])) {
      const person = inventory.people.get(localId);
      if (!person) continue;
      for (const witness of parallelIdentityWitnessPair(person, inventory.units)) {
        const coordinates = { caseId, witness }, id = peopleDigest(coordinates);
        if (ids.has(id)) continue;
        ids.add(id);
        choices.push({ id, ...coordinates });
      }
    }
  }
  assert(choices.length, 'Provide explicit witness offers');
  const deck = { schemaVersion: 1, scope: inventory.packet.scope, sourcePacketSha256: inventory.sourcePacketSha256,
    planFingerprint: inventory.packet.plan.fingerprint, choices };
  return { ...deck, choiceDeckSha256: peopleDigest(deck) };
}

export function expandIdentityWitnessChoices(packetBytes, deck, response) {
  const offers = deck.choices.map(({ caseId, witness }) => ({ caseId, ...witness }));
  assert.deepEqual(deck, prepareIdentityWitnessChoices(packetBytes, offers), 'Witness deck differs from the sealed native packet');
  const { choiceDeckSha256, ...report } = response;
  assert.equal(choiceDeckSha256, deck.choiceDeckSha256, 'Reviewer did not bind the exact witness deck');
  assert.equal(report.planFingerprint, deck.planFingerprint, 'Reviewer report has a different plan');
  const byId = new Map(deck.choices.map(row => [row.id, row]));
  const inventory = sourceInventory(packetBytes);
  assert.deepEqual(new Set(report.reviews.map(row => row.caseId)), new Set(inventory.cases.keys()), 'Incomplete identity review cases');
  assert.equal(report.reviews.length, inventory.cases.size, 'Duplicate identity review case');
  report.reviews = report.reviews.map(({ witnessChoiceIds, retainCanonicalAssignment, retainSealedUncertainty, ...row }) => {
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
    if (witnessChoiceIds === undefined) return row;
    assert(Array.isArray(witnessChoiceIds) && witnessChoiceIds.length &&
      new Set(witnessChoiceIds).size === witnessChoiceIds.length, 'Expected distinct witness choices');
    const witnesses = witnessChoiceIds.map(id => {
      const choice = byId.get(id);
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
    deck: { type: 'string' }, review: { type: 'string' } } });
  const { packet, offers, deck, review } = values;
  assert(!positionals.length && packet && ((offers && !deck && !review) || (!offers && deck && review)),
    'Usage: --packet SOURCE_JSON --offers WITNESS_ROWS_JSON, or --packet SOURCE_JSON --deck SEALED_CHOICES_JSON --review REVIEW_JSON');
  const bytes = readFileSync(packet);
  const read = file => JSON.parse(readFileSync(file));
  const result = offers ? prepareIdentityWitnessChoices(bytes, read(offers)) : expandIdentityWitnessChoices(bytes, read(deck), read(review));
  process.stdout.write(JSON.stringify(result, null, 2) + '\n');
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
