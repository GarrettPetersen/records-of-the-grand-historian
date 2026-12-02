#!/usr/bin/env node
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { sha256 } from '../../scripts/lib/people-content.mjs';
import { identityArtifactHash } from '../../scripts/lib/people-identity-artifacts.mjs';
import { readIdentityDossierRegistry } from '../../scripts/lib/people-identity-dossier-delta.mjs';
import { IDENTITY_REVIEW_LIMITS } from '../../scripts/lib/people-identity-dossiers.mjs';
import { identityDossierInputs } from '../../scripts/lib/people-identity-seal.mjs';

function boundedSet(values, pattern, limit) {
  assert.ok(Array.isArray(values) && values.length > 0 && values.length <= limit, 'Invalid query size');
  const result = new Set(values);
  assert.equal(result.size, values.length, 'Duplicate query selector');
  assert.ok(values.every(value => typeof value === 'string' && pattern.test(value)), 'Invalid query selector');
  return result;
}

function validateRegistryPins(revision, identityInputs) {
  assert.match(revision ?? '', /^[a-f0-9]{40}$/u, 'An exact accepted revision is required');
  assert.match(identityInputs ?? '', /^sha256:[a-f0-9]{64}$/u, 'An exact registry input seal is required');
}

function readQuery(queryFile, revision) {
  const requestBytes = fs.readFileSync(queryFile);
  const request = JSON.parse(requestBytes);
  assert.equal(request.kind, 'scoped-accepted-registry-query');
  assert.equal(request.sourceRevision, revision, 'Query revision does not match the accepted revision');
  const { book, chapter } = request.scope;
  assert.match(book, /^[a-z0-9_-]+$/u);
  assert.match(chapter, /^\d{3}$/u);
  const scopeKey = `${book}:${chapter}`;
  const localPeople = boundedSet(request.localPeople, new RegExp(`^${scopeKey}:p\\d+$`, 'u'), 256);
  const keys = boundedSet(request.postingKeyHashes, /^sha256:[a-f0-9]{64}$/u, 512);
  return { requestBytes, request, scopeKey, localPeople, keys };
}

function buildProjection({ requestBytes, request, scopeKey, localPeople, keys }, index, manifestHash) {
  const membershipByPerson = index.chapters.get(scopeKey);
  assert.ok(membershipByPerson instanceof Map, 'Accepted chapter membership is missing');
  assert.deepEqual([...membershipByPerson.values()].flat().sort(), [...localPeople].sort(), 'Accepted local membership differs');

  const subjectIds = new Set(membershipByPerson.keys());
  const dossier = id => {
    const row = index.dossiers.get(id);
    assert.ok(row && row.version === index.dossierVersions.get(id), `Registry dossier version differs for ${id}`);
    return row;
  };
  const subjects = [...subjectIds].map(dossier);
  for (const subject of subjects) {
    for (const name of subject.names) if (name.blocking) keys.add(sha256(name.key));
  }
  const dossierIds = new Set(subjectIds);
  const postingMemberIds = new Set(subjectIds);
  function selectPostings(byKey) {
    const selected = [];
    for (const [key, posting] of byKey) {
      if (!keys.has(sha256(key))) continue;
      selected.push([key, posting]);
      for (const id of posting.ids) postingMemberIds.add(id);
      const neighbours = posting.ids.filter(id => !subjectIds.has(id)).slice(0, IDENTITY_REVIEW_LIMITS.maxPostingReadsPerKey);
      for (const id of neighbours) dossierIds.add(id);
    }
    return selected;
  }
  const postings = selectPostings(index.postings);
  const englishUnknownPostings = selectPostings(index.englishUnknownPostings);
  assert.ok(dossierIds.size <= 4096, 'Too many dossier neighbours');
  const dossierHeaders = [...dossierIds].filter(id => !subjectIds.has(id)).sort().map(id => {
    const { version, names, matching, localPeople } = dossier(id);
    return { id, version, names, matching, localPeople };
  });
  const members = new Set(subjects.flatMap(subject => subject.localPeople));
  const membership = [...members].sort().map(id => [id, index.localPersonMap.get(id), index.memberVersions.get(id)]);
  assert.ok(membership.every(([, canonical, version]) => subjectIds.has(canonical) && version), 'Canonical membership versions are incomplete');
  const dossierVersions = [...postingMemberIds].sort().map(id => [id, index.dossierVersions.get(id)]);
  assert.ok(dossierVersions.every(([, version]) => version), 'Posting dossier versions are incomplete');
  const result = {
    kind: 'scoped-accepted-registry-projection',
    requestSha256: identityArtifactHash(requestBytes),
    registryManifestSha256: manifestHash,
    registryProvenance: index.provenance,
    scope: request.scope,
    chapter: [...membershipByPerson], membership,
    lineage: [...index.canonicalByKnownId].filter(([, id]) => subjectIds.has(id)),
    postings, englishUnknownPostings, subjects, dossierHeaders, dossierVersions,
    grantsApproval: false,
  };
  const output = JSON.stringify(result) + '\n';
  const bytes = Buffer.byteLength(output);
  assert.ok(bytes <= 8 * 1024 * 1024, 'Scoped projection exceeds byte bound');
  return { output, metrics: { keys: postings.length, partitions: englishUnknownPostings.length, dossiers: dossierIds.size, bytes } };
}

async function withRegistry({ registryDirectory, revision, identityInputs }, project) {
  const manifest = path.join(registryDirectory, 'manifest.json');
  const manifestHash = identityArtifactHash(fs.readFileSync(manifest));
  const index = await readIdentityDossierRegistry(registryDirectory, new Map());
  try {
    assert.equal(index.provenance.revision, revision, 'Registry revision does not match the accepted revision');
    assert.equal(index.provenance.identityInputs, identityInputs, 'Registry input seal does not match');
    assert.equal(identityArtifactHash(fs.readFileSync(manifest)), manifestHash, 'Registry manifest changed during open');
    return project(index, manifestHash);
  } finally {
    index.close();
  }
}

export async function projectAcceptedRegistry(options) {
  const { queryFile, outputFile, revision, identityInputs } = options;
  validateRegistryPins(revision, identityInputs);
  const query = readQuery(queryFile, revision);
  return withRegistry(options, (index, hash) => {
    const { output, metrics } = buildProjection(query, index, hash);
    fs.writeFileSync(outputFile, output, { flag: 'wx', mode: 0o600 });
    return metrics;
  });
}

export async function projectAcceptedRegistryBatch(options) {
  const { queryFiles, outputDirectory, revision, identityInputs } = options;
  validateRegistryPins(revision, identityInputs);
  assert(Array.isArray(queryFiles) && queryFiles.length > 0 && queryFiles.length <= 50,
    'Expected one to fifty explicit chapter queries');
  const queries = queryFiles.map(file => readQuery(file, revision));
  assert.equal(new Set(queries.map(query => query.scopeKey)).size, queries.length,
    'Duplicate chapter scope in registry batch');
  const destination = path.resolve(outputDirectory);
  assert(!fs.existsSync(destination), 'Registry batch output already exists');
  return withRegistry(options, (index, hash) => {
    const staging = fs.mkdtempSync(path.join(path.dirname(destination), '.people-registry-batch-'));
    try {
      const chapters = queries.map(query => {
        const { book, chapter } = query.request.scope;
        const file = `${book}-${chapter}.json`;
        const { output, metrics } = buildProjection(query, index, hash);
        fs.writeFileSync(path.join(staging, file), output, { flag: 'wx', mode: 0o600 });
        return { scope: query.request.scope, file, sha256: sha256(output), ...metrics };
      });
      assert(!fs.existsSync(destination), 'Registry batch output already exists');
      fs.renameSync(staging, destination);
      return { revision, identityInputs, registryManifestSha256: hash, chapters };
    } finally {
      if (fs.existsSync(staging)) fs.rmSync(staging, { recursive: true });
    }
  });
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  const args = process.argv.slice(2);
  if (args[0] === '--batch') {
    const [, revision, registryDirectory, outputDirectory, ...queryFiles] = args;
    console.log(JSON.stringify(await projectAcceptedRegistryBatch({
      revision, registryDirectory, outputDirectory, queryFiles, identityInputs: identityDossierInputs(),
    })));
  } else {
    const [revision, queryFile, registryDirectory, outputFile, ...extra] = args;
    if (!outputFile || extra.length) throw new Error('Usage: project-accepted-registry.mjs REVISION QUERY REGISTRY OUTPUT or --batch REVISION REGISTRY OUTPUT_DIR QUERIES...');
    console.log(JSON.stringify(await projectAcceptedRegistry({
      revision, queryFile, registryDirectory, outputFile, identityInputs: identityDossierInputs(),
    })));
  }
}
