import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { sha256 } from './lib/people-content.mjs';
import { peopleDigest } from './lib/people-identity-seal.mjs';

const unitId = unit => `${unit.book}:${unit.chapter}:${unit.id}`;
const partKinds = new Set(['bounded-dossier-source-review-part', 'bounded-dossier-source-review-transport']);
const collections = new Set(['units', 'people', 'claims', 'mentions', 'dossiers']);

function index(items, key) {
  const rows = new Map(items.map(row => [key(row), row]));
  assert.equal(rows.size, items.length, 'Sealed evidence contains duplicate identifiers');
  return rows;
}

function select(ids, rows) {
  return ids.map(id => {
    assert(rows.has(id), `Evidence is outside the sealed transport: ${id}`);
    return rows.get(id);
  });
}

function readTransport(bytes) {
  const part = JSON.parse(bytes);
  assert(partKinds.has(part.kind), 'Expected a native identity review transport');
  return { part, transportSha256: sha256(bytes),
    cases: index(part.reviewCases, row => row.caseId), people: index(part.people, row => row.localId),
    units: index(part.units, unitId), dossiers: index(part.candidateDossiers, row => row.id) };
}

export function prepareIdentityReviewDisplay(bytes, deck) {
  const { part, transportSha256, cases, people, units, dossiers } = readTransport(bytes);
  const { choiceDeckSha256, ...choiceDeck } = deck;
  assert.equal(peopleDigest(choiceDeck), choiceDeckSha256, 'The witness deck digest differs');
  assert.equal(deck.sourcePacketSha256, `sha256:${part.sourcePacketSha256}`, 'Wrong witness source packet');
  assert.equal(deck.planFingerprint, part.planFingerprint, 'Wrong witness plan');
  assert.deepEqual(deck.scope, part.scope, 'Wrong witness chapter');

  const targets = new Set(part.reviewCases.flatMap(row => [...row.localPeople, row.canonicalMembership.anchorLocalId]));
  const candidates = new Set(part.reviewCases.flatMap(row => row.candidateDossiers));
  const witnesses = new Set();
  for (const { caseId, witness } of deck.choices) {
    const row = cases.get(caseId);
    const eligible = row && [...row.localPeople, row.canonicalMembership.anchorLocalId];
    const id = `${witness.book}:${witness.chapter}:${witness.unitId}`;
    assert(eligible?.includes(witness.localId) && witness.quote && units.get(id)?.zh.includes(witness.quote),
      'Witness is outside its case or absent from the sealed source');
    witnesses.add(id);
  }

  return {
    scope: part.scope, planFingerprint: part.planFingerprint, sourcePacketSha256: deck.sourcePacketSha256,
    transportSha256, choiceDeckSha256, reviewCases: part.reviewCases, fieldLegends: part.fieldLegends,
    registryProvenance: part.registryProvenance, acceptedMembershipAuthority: part.acceptedMembershipAuthority,
    ...(part.retainedHolds ? { retainedHolds: part.retainedHolds } : {}),
    people: select([...targets], people).map(({ mentions, ...person }) => ({ ...person, mentionCount: mentions.length })),
    units: select([...witnesses], units),
    candidateDossiers: select([...candidates], dossiers), candidateDisclosure: part.candidateDisclosure,
    evidenceIndex: {
      unitIds: [...units.keys()], personIds: [...people.keys()], dossierIds: [...dossiers.keys()],
    },
    evidenceRequest: {
      transportSha256, collection: 'units', ids: [], offset: 0, limit: 10,
      instructions: 'Request exact source units, person headers, claims, mentions, or dossier headers with collection and IDs from the evidence index. Continue with nextOffset as needed. Ask for missing context before deciding. Full external dossiers remain available through the pinned lookup service.',
    },
  };
}

export function pageIdentityReviewEvidence(bytes, request) {
  const { transportSha256, people, units, dossiers } = readTransport(bytes);
  const { transportSha256: requestedDigest, collection, ids, offset, limit } = request;
  assert.deepEqual(Object.keys(request).sort(), ['collection', 'ids', 'limit', 'offset', 'transportSha256']);
  assert.equal(requestedDigest, transportSha256, 'Evidence request names a different sealed transport');
  assert(collections.has(collection), 'Unknown evidence collection');
  assert(Array.isArray(ids) && ids.length > 0 && ids.every(id => typeof id === 'string' && id.length) &&
    new Set(ids).size === ids.length, 'Use nonempty unique evidence identifiers');
  assert(Number.isSafeInteger(offset) && offset >= 0 && Number.isSafeInteger(limit) && limit > 0 && limit <= 100,
    'Evidence pages need a nonnegative offset and a limit of 1 to 100');

  let matching;
  switch (collection) {
    case 'units':
      matching = select(ids, units);
      break;
    case 'dossiers':
      matching = select(ids, dossiers);
      break;
    case 'people':
      matching = select(ids, people).map(({ claims, mentions, ...person }) => ({
        ...person, claimCount: claims.length, mentionCount: mentions.length,
      }));
      break;
    default:
      matching = select(ids, people).flatMap(person => person[collection].map(row => ({ localId: person.localId, row })));
  }
  assert(offset === 0 || offset < matching.length, 'Evidence offset falls outside the requested rows');
  const rows = matching.slice(offset, offset + limit);
  const output = { transportSha256, collection, ids, offset, total: matching.length, rows,
    nextOffset: offset + rows.length < matching.length ? offset + rows.length : null };
  assert(Buffer.byteLength(JSON.stringify(output)) <= 64 * 1024, 'Evidence page exceeds 64 KiB; reduce IDs or limit');
  return output;
}

function main() {
  const { values: { transport, 'witness-deck': deck, request }, positionals } = parseArgs({ options: {
    transport: { type: 'string' }, 'witness-deck': { type: 'string' }, request: { type: 'string' },
  } });
  assert(!positionals.length && transport && Boolean(deck) !== Boolean(request),
    'Usage: --transport SEALED_TRANSPORT_JSON with --witness-deck SEALED_CHOICES_JSON or --request REQUEST_JSON');
  const bytes = readFileSync(transport);
  const read = file => JSON.parse(readFileSync(file));
  const output = deck ? prepareIdentityReviewDisplay(bytes, read(deck)) : pageIdentityReviewEvidence(bytes, read(request));
  process.stdout.write(JSON.stringify(output) + '\n');
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
