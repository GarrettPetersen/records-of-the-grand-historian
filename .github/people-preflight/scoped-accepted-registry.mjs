import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {sha256} from '../../scripts/lib/people-content.mjs';
import {readIdentityDossierRegistry} from '../../scripts/lib/people-identity-dossier-delta.mjs';
import {IDENTITY_REVIEW_LIMITS} from '../../scripts/lib/people-identity-dossiers.mjs';
import {identityDossierInputs} from '../../scripts/lib/people-identity-seal.mjs';

const [queryFile, registryDirectory, outputFile] = process.argv.slice(2);
const requestBytes = fs.readFileSync(queryFile);
const request = JSON.parse(requestBytes);
assert.equal(request.kind, 'scoped-accepted-registry-query');
assert.equal(request.scope.book, 'jinshu');
assert.equal(request.scope.chapter, '056');
assert.match(request.sourceRevision, /^[a-f0-9]{40}$/);
assert.equal(request.sourceRevision, process.env.EXACT_ACCEPTED_REVISION);
const {postingKeyHashes, proposedCanonicalIds, localPeople} = request;
const validate = (values, pattern, cap) => {
  assert(Array.isArray(values) && values.length > 0 && values.length <= cap);
  const set = new Set(values);
  assert.equal(set.size, values.length);
  assert(values.every(value => typeof value === 'string' && pattern.test(value)));
  return set;
};
const keys = validate(postingKeyHashes, /^sha256:[a-f0-9]{64}$/, 512);
const canonicalIds = validate(proposedCanonicalIds, /^per_[A-Z0-9]+$/, 256);
const locals = validate(localPeople, /^jinshu:056:p\d+$/, 256);
const index = await readIdentityDossierRegistry(registryDirectory, new Map());
try {
  assert.equal(index.provenance.revision, request.sourceRevision);
  assert.equal(index.provenance.identityInputs, identityDossierInputs(process.cwd()));
  assert(!index.chapters.has('jinshu:056'), 'Expected a draft chapter absent from accepted membership');
  for (const id of canonicalIds) assert(!index.canonicalByKnownId.has(id), 'Proposed ID collides with accepted lineage');
  for (const id of locals) assert(!index.localPersonMap.has(id), 'Requested local ID is already accepted');

  const dossierIds = new Set();
  const take = map => [...map].filter(([key]) => keys.has(sha256(key))).map(([key, posting]) => {
    for (const id of posting.ids.slice(0, IDENTITY_REVIEW_LIMITS.maxPostingReadsPerKey)) dossierIds.add(id);
    return [key, posting];
  });
  const postings = take(index.postings);
  const englishUnknownPostings = take(index.englishUnknownPostings);
  assert(dossierIds.size <= 4096);
  const dossiers = [...dossierIds].sort().map(id => {
    const row = index.dossiers.get(id);
    assert(row?.version === index.dossierVersions.get(id));
    return {id, version: row.version, names: row.names, matching: row.matching, localPeople: row.localPeople};
  });
  const result = {
    kind: 'scoped-accepted-registry-projection',
    requestSha256: sha256(requestBytes),
    registryManifestSha256: sha256(fs.readFileSync(path.join(registryDirectory, 'manifest.json'))),
    registryProvenance: index.provenance,
    scope: request.scope,
    verifiedAbsent: { chapter: true, proposedCanonicalIds, localPeople },
    postings, englishUnknownPostings, dossiers, grantsApproval: false,
  };
  const output = JSON.stringify(result) + '\n';
  assert(Buffer.byteLength(output) <= 8 * 1024 * 1024, 'Scoped projection exceeds byte bound');
  fs.writeFileSync(outputFile, output, {flag: 'wx'});
  console.log(JSON.stringify({keys: postings.length, partitions: englishUnknownPostings.length, dossiers: dossiers.length, bytes: Buffer.byteLength(output)}));
} finally {
  index.close();
}
