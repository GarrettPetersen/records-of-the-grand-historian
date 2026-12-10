#!/usr/bin/env node
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { sha256 } from './lib/people-content.mjs';
import { peopleDigest } from './lib/people-identity-seal.mjs';

function packetInventory(packetBytes) {
  const packet = JSON.parse(packetBytes);
  assert.equal(packet.sourceHash, sha256(JSON.stringify(packet.units)), 'Chronology source units differ from their seal');
  const units = new Map(packet.units.map(row => [row.id, row.zh]));
  assert.equal(units.size, packet.units.length, 'Duplicate chronology source units');
  return {
    units,
    scope: { book: packet.book, chapter: packet.chapter },
    rows: {
      itemChecks: new Set(packet.items.map(row => row.id)),
      personChecks: new Set(packet.people.map(row => row.id)),
    },
  };
}

export function prepareDateWitnessChoices(packetBytes, offers) {
  const inventory = packetInventory(packetBytes);
  assert(Array.isArray(offers) && offers.length, 'Supply explicit source witness offers');
  const choices = offers.map(({ group, checkId, unit, quote }) => {
    assert(Object.hasOwn(inventory.rows, group) && inventory.rows[group].has(checkId),
      'Chronology witness is outside its check scope');
    assert(typeof quote === 'string' && quote.trim() && inventory.units.get(unit)?.includes(quote),
      'Chronology witness is not an exact Chinese source quotation');
    const value = { group, checkId, evidence: { unit, quote } };
    return { id: peopleDigest(value).slice(7, 23), ...value };
  });
  assert.equal(new Set(choices.map(row => row.id)).size, choices.length, 'Duplicate chronology witness choices');
  const body = { schemaVersion: 1, kind: 'date-review-witness-choices',
    scope: inventory.scope, packetSha256: sha256(packetBytes), choices };
  return { ...body, witnessDeckSha256: peopleDigest(body) };
}

// Expansion is only a transport step. Keep the reviewer response and run the
// existing date-report or focused-review validator on the expanded result.
export function expandDateWitnessChoices(packetBytes, deck, response) {
  const offers = deck.choices.map(({ group, checkId, evidence }) => ({ group, checkId, ...evidence }));
  assert.deepEqual(deck, prepareDateWitnessChoices(packetBytes, offers), 'Chronology witness deck differs from its sealed packet');
  const { witnessDeckSha256, ...report } = response;
  assert.equal(witnessDeckSha256, deck.witnessDeckSha256, 'Reviewer did not bind the exact chronology witness deck');
  const choices = new Map(deck.choices.map(row => [row.id, row]));
  for (const group of ['itemChecks', 'personChecks']) {
    assert(Array.isArray(report[group]), 'Chronology review is missing its check list');
    report[group] = report[group].map(({ witnessChoiceIds, ...row }) => {
      if (witnessChoiceIds === undefined) return row;
      assert(!Object.hasOwn(row, 'evidence'), 'Use witness choices or literal evidence for a check');
      assert(Array.isArray(witnessChoiceIds) && witnessChoiceIds.length &&
        new Set(witnessChoiceIds).size === witnessChoiceIds.length, 'Expected distinct chronology witness choices');
      const evidence = witnessChoiceIds.map(id => {
        const choice = choices.get(id);
        assert(choice?.group === group && choice.checkId === row.id,
          'Chronology witness choice belongs to a different check');
        return choice.evidence;
      });
      return { ...row, evidence };
    });
  }
  return report;
}

function main() {
  const { values } = parseArgs({ options: { packet: { type: 'string' }, offers: { type: 'string' },
    deck: { type: 'string' }, review: { type: 'string' } } });
  const { packet, offers, deck, review } = values;
  assert(packet && ((offers && !deck && !review) || (!offers && deck && review)),
    'Use --packet DATE_PACKET_JSON --offers SOURCE_OFFERS_JSON or --packet DATE_PACKET_JSON --deck SEALED_CHOICES_JSON --review REVIEW_JSON');
  const packetBytes = readFileSync(packet);
  const read = file => JSON.parse(readFileSync(file));
  const result = offers ? prepareDateWitnessChoices(packetBytes, read(offers))
    : expandDateWitnessChoices(packetBytes, read(deck), read(review));
  process.stdout.write(JSON.stringify(result, null, 2) + '\n');
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
