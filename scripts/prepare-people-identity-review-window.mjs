#!/usr/bin/env node
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { isAbsolute, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { inspectLocalDisk } from './check-local-disk.mjs';
import { REPO_ROOT } from './lib/people-content.mjs';
import { identityArtifactHash } from './lib/people-identity-artifacts.mjs';
import { peopleDigest } from './lib/people-identity-seal.mjs';
import { compactChapterIdentityReviewPacket, identityReviewTransportPolicy,
  splitChapterIdentityReviewTransport } from './lib/people-identity-review-transport.mjs';
import { writePreparedIdentityReviewArtifacts } from './prepare-people-chapter-identity.mjs';

// Case selection is owned by the coordinator. This binds the selection to the
// original immutable plan and uses the same native bytes as review capture.
export function prepareIdentityReviewWindow(packetBytes, caseIds, maxBytes) {
  const original = JSON.parse(packetBytes);
  assert.equal(original.kind, 'source-chapter-dossier-review-packet');
  assert.equal(original.schemaVersion, 1);
  const { fingerprint, ...planBody } = original.plan;
  assert.equal(peopleDigest(planBody), fingerprint, 'Original plan seal changed');
  const allowed = new Set(original.reviewCaseIds ?? original.plan.cases.map(row => row.id));
  assert(Array.isArray(caseIds) && caseIds.length && new Set(caseIds).size === caseIds.length &&
    caseIds.every(id => allowed.has(id)), 'Select unique cases from the original review scope');

  const transportPolicy = identityReviewTransportPolicy(maxBytes);
  const packet = { ...original, reviewCaseIds: caseIds };
  const plan = packet.plan;
  const sourceBytes = Buffer.from(JSON.stringify(packet, null, 2) + '\n');
  const transport = compactChapterIdentityReviewPacket(packet);
  const transportBytes = Buffer.from(JSON.stringify(transport) + '\n');
  const reviewParts = transportBytes.length > transportPolicy.maxBytes
    ? splitChapterIdentityReviewTransport(transport, transportPolicy.maxBytes) : [];
  const receipt = {
    schemaVersion: 1,
    kind: 'prepared-identity-review-window',
    scope: packet.scope,
    planFingerprint: fingerprint,
    originalSourcePacketSha256: identityArtifactHash(packetBytes),
    sourcePacketSha256: identityArtifactHash(sourceBytes),
    transportSha256: identityArtifactHash(transportBytes),
    packetBytes: sourceBytes.length,
    transportBytes: transportBytes.length,
    caseIds: transport.reviewCases.map(row => row.caseId),
    transportPolicy,
    ...(reviewParts.length ? { reviewParts: reviewParts.map((part, index) => {
      const bytes = Buffer.from(JSON.stringify(part) + '\n');
      return { file: `transport-part-${String(index + 1).padStart(3, '0')}.json`,
        bytes: bytes.length, sha256: identityArtifactHash(bytes), caseIds: part.reviewCases.map(row => row.caseId) };
    }) } : {}),
  };
  return { packet, plan, transport, receipt, reviewParts };
}

function main() {
  const { values } = parseArgs({ options: {
    packet: { type: 'string' }, case: { type: 'string', multiple: true },
    out: { type: 'string' }, 'source-sha256': { type: 'string' }, 'max-bytes': { type: 'string' },
  } });
  assert(values.packet && values.out && isAbsolute(values.packet) && isAbsolute(values.out) &&
    /^[0-9a-f]{64}$/u.test(values['source-sha256'] ?? ''),
    'Use --packet ABSOLUTE_SOURCE_PACKET --source-sha256 SHA256 --case CASE_ID [--case CASE_ID ...] --out ABSOLUTE_NEW_DIRECTORY [--max-bytes N]');
  assert(!inspectLocalDisk(REPO_ROOT).errors.length, 'Host resource guard rejected review window preparation');
  const maxBytes = values['max-bytes'] === undefined ? undefined : Number(values['max-bytes']);
  const packetBytes = readFileSync(values.packet);
  assert.equal(identityArtifactHash(packetBytes), values['source-sha256'], 'Source packet differs from its preparation receipt');
  const prepared = prepareIdentityReviewWindow(packetBytes, values.case, maxBytes);
  writePreparedIdentityReviewArtifacts(values.out, prepared);
  console.log(JSON.stringify(prepared.receipt, null, 2));
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
