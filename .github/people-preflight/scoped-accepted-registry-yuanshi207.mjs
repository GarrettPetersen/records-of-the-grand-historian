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
assert.equal(request.scope.book, 'yuanshi');
assert.equal(request.scope.chapter, '207');
assert.match(request.sourceRevision, /^[a-f0-9]{40}$/);
assert.equal(request.sourceRevision, process.env.EXACT_ACCEPTED_REVISION);
const {postingKeyHashes, localPeople} = request;
const validate = (values, pattern, cap) => {
  assert(Array.isArray(values) && values.length > 0 && values.length <= cap);
  const set = new Set(values);
  assert.equal(set.size, values.length);
  assert(values.every(value => typeof value === 'string' && pattern.test(value)));
  return set;
};
const keys = validate(postingKeyHashes, /^sha256:[a-f0-9]{64}$/, 512);
const locals = validate(localPeople, /^yuanshi:207:p\d+$/, 256);
const index = await readIdentityDossierRegistry(registryDirectory, new Map());
try {
  assert.equal(index.provenance.revision, request.sourceRevision);
  assert.equal(index.provenance.identityInputs, identityDossierInputs(process.cwd()));
  const scopeKey = 'yuanshi:207';
  const chapter = index.chapters.get(scopeKey);
  assert(chapter instanceof Map);
  assert.deepEqual([...chapter.values()].flat().sort(), [...locals].sort());
  const subjectIds = new Set(chapter.keys());
  const subjects = [...subjectIds].map(id => {
    const dossier = index.dossiers.get(id);
    assert(dossier?.version === index.dossierVersions.get(id));
    for (const name of dossier.names) if (name.blocking) keys.add(sha256(name.key));
    return dossier;
  });
  const dossierIds = new Set(subjectIds);
  const postingMemberIds = new Set(subjectIds);
  const take = map => [...map].filter(([key]) => keys.has(sha256(key))).map(([key, posting]) => {
    for (const id of posting.ids) postingMemberIds.add(id);
    for (const id of posting.ids.filter(id=>!subjectIds.has(id)).slice(0,IDENTITY_REVIEW_LIMITS.maxPostingReadsPerKey)) dossierIds.add(id);
    return [key, posting];
  });
  const postings = take(index.postings);
  const englishUnknownPostings = take(index.englishUnknownPostings);
  assert(dossierIds.size <= 4096);
  const dossierHeaders = [...dossierIds].filter(id=>!subjectIds.has(id)).sort().map(id => {
    const row = index.dossiers.get(id);
    assert(row?.version === index.dossierVersions.get(id));
    return {id, version: row.version, names: row.names, matching: row.matching, localPeople: row.localPeople};
  });
  const memberIds = new Set(subjects.flatMap(dossier=>dossier.localPeople));
  const membership = [...memberIds].sort().map(id=>[id,index.localPersonMap.get(id),index.memberVersions.get(id)]);
  assert(membership.every(([,canonical,version])=>subjectIds.has(canonical)&&version));
  const result = {
    kind: 'scoped-accepted-registry-projection',
    requestSha256: sha256(requestBytes),
    registryManifestSha256: sha256(fs.readFileSync(path.join(registryDirectory, 'manifest.json'))),
    registryProvenance: index.provenance,
    scope: request.scope,
    chapter:[...chapter],
    membership,
    lineage:[...index.canonicalByKnownId].filter(([,id])=>subjectIds.has(id)),
    postings, englishUnknownPostings, subjects, dossierHeaders,
    dossierVersions:[...postingMemberIds].sort().map(id=>[id,index.dossierVersions.get(id)]),
    grantsApproval: false,
  };
  const output = JSON.stringify(result) + '\n';
  assert(Buffer.byteLength(output) <= 8 * 1024 * 1024, 'Scoped projection exceeds byte bound');
  fs.writeFileSync(outputFile, output, {flag: 'wx'});
  console.log(JSON.stringify({keys: postings.length, partitions: englishUnknownPostings.length, dossiers: dossierIds.size, bytes: Buffer.byteLength(output)}));
} finally {
  index.close();
}
