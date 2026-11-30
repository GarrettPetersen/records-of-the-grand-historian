#!/usr/bin/env node
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { REPO_ROOT, PEOPLE_DIR } from '../../scripts/lib/people-content.mjs';
import { identityDossierInputs } from '../../scripts/lib/people-identity-seal.mjs';
import { assertNoDuplicatePeopleRegistry, assertRemotePeopleGeneration, assertSharedPeopleRegistry } from '../../scripts/lib/people-generation-policy.mjs';
import { acquireProcessRunLock } from '../../scripts/lib/process-run-lock.mjs';

const hex = /^[a-f0-9]{64}$/u;
const archiveLimit = 160 * 1024 * 1024;
const manifestLimit = 1024 * 1024;

function regularFile(filename, maxBytes = Number.MAX_SAFE_INTEGER) {
  const stat = fs.lstatSync(filename);
  assert(stat.isFile() && stat.size > 0 && stat.size <= maxBytes, 'Missing, nonregular or oversized registry file: ' + filename);
  return stat;
}

async function digestFile(filename) {
  const hash = createHash('sha256');
  for await (const chunk of fs.createReadStream(filename)) hash.update(chunk);
  return hash.digest('hex');
}

export async function restoreVerifiedRegistryArchive({ archiveDirectory, output, revision, identityInputs }) {
  assert.match(revision ?? '', /^[a-f0-9]{40}$/u);
  assert.match(identityInputs ?? '', /^sha256:[a-f0-9]{64}$/u);
  assert.equal(path.basename(output), revision, 'Registry destination must name its exact source revision');
  assert(!fs.existsSync(output), 'Registry destination already exists. Reuse the verified existing generation.');

  const archive = path.join(archiveDirectory, 'registry.tar.gz');
  const manifestFile = path.join(archiveDirectory, 'manifest.json');
  const checksumFile = path.join(archiveDirectory, 'SHA256SUMS');
  regularFile(archive, archiveLimit);
  regularFile(manifestFile, manifestLimit);
  regularFile(checksumFile, 512);
  const checksums = fs.readFileSync(checksumFile, 'utf8').trimEnd().split('\n');
  assert.equal(checksums.length, 2, 'Expected the two registry export checksums');
  for (const [index, filename] of [archive, manifestFile].entries()) {
    const [digest, label] = checksums[index].split('  ');
    assert(hex.test(digest) && label === path.basename(filename) && checksums[index] === digest + '  ' + label,
      'Unexpected registry checksum entry');
    assert.equal(await digestFile(filename), digest, 'Registry export checksum mismatch: ' + label);
  }

  const manifestBytes = fs.readFileSync(manifestFile);
  const manifest = JSON.parse(manifestBytes);
  assert.equal(manifest.schemaVersion, 1);
  assert.equal(manifest.kind, 'canonical-identity-dossier-store');
  assert.equal(manifest.provenance?.revision, revision, 'Registry source revision differs');
  assert.equal(manifest.provenance?.identityInputs, identityInputs, 'Registry input seal differs');
  assert(Number.isSafeInteger(manifest.dossierCount) && manifest.dossierCount > 0, 'Registry has no dossiers');
  const rows = [[manifest.headers, 'dossiers.jsonl'], [manifest.metadata, 'index.jsonl']];
  for (const [entry, filename] of rows) {
    assert(entry?.file === filename && Number.isSafeInteger(entry.bytes) && entry.bytes > 0 && hex.test(entry.sha256),
      'Invalid registry member metadata: ' + filename);
  }
  const expected = [revision + '/', ...[...rows.map(([, filename]) => filename), 'manifest.json'].map(name => revision + '/' + name)].sort();
  const tar = option => execFileSync('tar', [option, archive], { encoding: 'utf8', maxBuffer: 32 * 1024 }).trimEnd().split('\n');
  assert.deepEqual(tar('-tzf').sort(), expected, 'Unexpected registry archive members');
  const types = tar('-tvzf').map(line => line.at(0)).sort();
  assert.deepEqual(types, ['-', '-', '-', 'd'], 'Registry archive must contain regular files');

  const temporary = fs.mkdtempSync(output + '.restore-');
  try {
    execFileSync('tar', ['-xzf', archive, '-C', temporary, '--no-same-owner', '--no-same-permissions']);
    const tree = path.join(temporary, revision);
    const extractedManifest = path.join(tree, 'manifest.json');
    regularFile(extractedManifest, manifestLimit);
    assert.deepEqual(fs.readFileSync(extractedManifest), manifestBytes, 'Archived manifest differs from sealed export manifest');
    for (const [entry, filename] of rows) {
      const member = path.join(tree, filename);
      assert.equal(regularFile(member, entry.bytes).size, entry.bytes, 'Registry member size changed: ' + filename);
      assert.equal(await digestFile(member), entry.sha256, 'Registry member digest changed: ' + filename);
    }
    assert(!fs.existsSync(output), 'Registry destination appeared concurrently');
    fs.renameSync(tree, output);
    return { output, revision, identityInputs, reused: true, dossiers: manifest.dossierCount };
  } finally {
    fs.rmSync(temporary, { recursive: true, force: true });
  }
}

async function main() {
  const [archiveDirectory, revision, ...extra] = process.argv.slice(2);
  assert(archiveDirectory && path.isAbsolute(archiveDirectory) && /^[a-f0-9]{40}$/u.test(revision ?? '') && extra.length === 0,
    'Usage: restore-people-registry.mjs ABSOLUTE_ARCHIVE_DIRECTORY REVISION');
  assertRemotePeopleGeneration('Full identity registry restoration');
  assert.equal(execFileSync('git', ['rev-parse', 'HEAD'], { cwd: REPO_ROOT, encoding: 'utf8' }).trim(), revision,
    'Check out the exact registry input revision before restoring');
  const parent = path.join(PEOPLE_DIR, 'generated/identity-dossiers');
  const output = path.join(parent, revision);
  assertSharedPeopleRegistry(output, REPO_ROOT);
  fs.mkdirSync(parent, { recursive: true });
  const release = acquireProcessRunLock(path.join(PEOPLE_DIR, 'generated/resolution-run.lock'), { label: 'Canonical dossier registry restoration', failIfExists: true });
  try {
    const identityInputs = identityDossierInputs(REPO_ROOT);
    assertNoDuplicatePeopleRegistry(parent, identityInputs);
    console.log(JSON.stringify(await restoreVerifiedRegistryArchive({ archiveDirectory, output, revision, identityInputs })));
  } finally {
    release();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
