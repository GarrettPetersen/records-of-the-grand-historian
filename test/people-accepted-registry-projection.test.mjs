import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { sha256 } from '../scripts/lib/people-content.mjs';
import { writeIdentityDossierStore } from '../scripts/lib/people-identity-dossier-store.mjs';
import { identityDossierInputs } from '../scripts/lib/people-identity-seal.mjs';
import { projectAcceptedRegistry, projectAcceptedRegistryBatch } from '../.github/people-preflight/project-accepted-registry.mjs';

function fixture(t) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'people-accepted-projection-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const revision = '1'.repeat(40);
  const workspace = path.join(directory, 'source');
  for (const relative of ['scripts', 'data/people/extractions', 'data/people/resolutions',
    'data/people/curation', 'data/people/chronology', 'data/people/schema']) {
    fs.mkdirSync(path.join(workspace, relative), { recursive: true });
  }
  for (const relative of ['data/people/config.json', 'data/glossary.json', 'package.json']) {
    fs.writeFileSync(path.join(workspace, relative), '{}');
  }
  const identityInputs = identityDossierInputs(workspace);
  const version = sha256('fixture dossier version');
  const scope = { book: 'fixture', chapter: '001' };
  const local = 'fixture:001:p001';
  const neighbour = 'fixture:002:p002';
  const acceptedKey = 'zh:丁';
  const registryDirectory = path.join(directory, 'generation');
  const queryFile = path.join(directory, 'query.json');
  const outputFile = path.join(directory, 'projection.json');
  const request = {
    kind: 'scoped-accepted-registry-query', sourceRevision: revision, scope,
    localPeople: [local], postingKeyHashes: [sha256('en:new-key')],
  };
  fs.writeFileSync(queryFile, JSON.stringify(request));
  writeIdentityDossierStore(registryDirectory, {
    dossiers: new Map([
      ['per_subject', { id: 'per_subject', version, names: [{ key: acceptedKey, blocking: true }], localPeople: [local] }],
      ['per_neighbour', { id: 'per_neighbour', version, names: [], localPeople: [neighbour] }],
    ]),
    postings: new Map([[acceptedKey, { ids: ['per_subject', 'per_neighbour'], total: 2, fingerprint: version }]]),
    englishUnknownPostings: new Map(),
    localPersonMap: new Map([[local, 'per_subject'], [neighbour, 'per_neighbour']]),
    memberVersions: new Map([[local, version], [neighbour, version]]),
    canonicalByKnownId: new Map([['per_old', 'per_subject'], ['per_neighbour', 'per_neighbour']]),
    chapters: new Map([['fixture:001', new Map([['per_subject', [local]]])],
      ['fixture:002', new Map([['per_neighbour', [neighbour]]])]]),
  }, { revision, identityInputs });
  return { arguments: { queryFile, registryDirectory, outputFile, revision, identityInputs }, workspace, request, local, version };
}

test('publishes one bounded projection and returns valid workflow metrics', async t => {
  const f = fixture(t);
  const { revision, queryFile, registryDirectory, outputFile } = f.arguments;
  const script = fileURLToPath(new URL('../.github/people-preflight/project-accepted-registry.mjs', import.meta.url));
  const stdout = execFileSync(process.execPath, [script, revision, queryFile, registryDirectory, outputFile], {
    encoding: 'utf8', env: { ...process.env, PEOPLE_REPO_ROOT: f.workspace },
  });
  const metrics = JSON.parse(stdout);
  const bytes = fs.readFileSync(f.arguments.outputFile);
  const result = JSON.parse(bytes);
  assert.deepEqual(metrics, { keys: 1, partitions: 0, dossiers: 2, bytes: bytes.length });
  assert.deepEqual(result.scope, f.request.scope);
  assert.deepEqual(result.membership, [[f.local, 'per_subject', f.version]]);
  assert.deepEqual(result.lineage, [['per_old', 'per_subject']]);
  assert.deepEqual(result.subjects.map(row => row.id), ['per_subject']);
  assert.deepEqual(result.dossierHeaders.map(row => row.id), ['per_neighbour']);
  assert.equal(result.grantsApproval, false);
  await assert.rejects(projectAcceptedRegistry(f.arguments), /EEXIST/u);
  assert.deepEqual(fs.readFileSync(f.arguments.outputFile), bytes);
});

test('rejects stale source seals and incomplete membership before writing an artifact', async t => {
  const f = fixture(t);
  await assert.rejects(projectAcceptedRegistry({ ...f.arguments, identityInputs: sha256('different source') }), /input seal/u);
  assert.equal(fs.existsSync(f.arguments.outputFile), false);
  fs.writeFileSync(f.arguments.queryFile, JSON.stringify({ ...f.request, localPeople: ['fixture:001:p005'] }));
  await assert.rejects(projectAcceptedRegistry(f.arguments), /local membership differs/u);
  assert.equal(fs.existsSync(f.arguments.outputFile), false);
});

test('opens one generation and emits each exact standalone projection in a bounded batch', async t => {
  const f = fixture(t);
  const { revision, queryFile, registryDirectory, outputFile } = f.arguments;
  const directory = path.dirname(queryFile);
  const secondFile = path.join(directory, 'other-query.json');
  const secondRequest = { ...f.request, scope: { book: 'fixture', chapter: '002' },
    localPeople: ['fixture:002:p002'] };
  fs.writeFileSync(secondFile, JSON.stringify(secondRequest));
  const outputDirectory = path.join(directory, 'batch');
  const script = fileURLToPath(new URL('../.github/people-preflight/project-accepted-registry.mjs', import.meta.url));
  const batch = JSON.parse(execFileSync(process.execPath,
    [script, '--batch', revision, registryDirectory, outputDirectory, queryFile, secondFile],
    { encoding: 'utf8', env: { ...process.env, PEOPLE_REPO_ROOT: f.workspace } }));
  assert.equal(batch.revision, revision);
  assert.equal(batch.identityInputs, f.arguments.identityInputs);
  assert.deepEqual(batch.chapters.map(row => row.file), ['fixture-001.json', 'fixture-002.json']);
  const secondOutput = path.join(directory, 'standalone-other.json');
  await projectAcceptedRegistry(f.arguments);
  await projectAcceptedRegistry({ ...f.arguments, queryFile: secondFile, outputFile: secondOutput });
  for (const [i, output] of [outputFile, secondOutput].entries()) {
    const row = batch.chapters[i];
    const bytes = fs.readFileSync(path.join(outputDirectory, row.file));
    assert.deepEqual(bytes, fs.readFileSync(output));
    assert.equal(row.sha256, sha256(bytes));
    assert.equal(JSON.parse(bytes).grantsApproval, false);
  }
});

test('discards its private staging directory if a later projection fails', async t => {
  const f = fixture(t);
  const { queryFile } = f.arguments;
  const directory = path.dirname(queryFile);
  const secondFile = path.join(directory, 'wrong-membership.json');
  fs.writeFileSync(secondFile, JSON.stringify({ ...f.request, scope: { book: 'fixture', chapter: '002' },
    localPeople: ['fixture:002:p009'] }));
  const outputDirectory = path.join(directory, 'batch');
  const filesBefore = fs.readdirSync(directory).sort();
  const args = { ...f.arguments, queryFiles: [queryFile, secondFile], outputDirectory };
  await assert.rejects(projectAcceptedRegistryBatch(args), /local membership differs/u);
  assert.deepEqual(fs.readdirSync(directory).sort(), filesBefore);
  await assert.rejects(projectAcceptedRegistryBatch({ ...args, queryFiles: [queryFile, queryFile] }),
    /Duplicate chapter scope/u);
  assert.deepEqual(fs.readdirSync(directory).sort(), filesBefore);
});
