import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { parseArgs } from 'node:util';
import { REPO_ROOT, readJson } from './lib/people-content.mjs';
import { memberContract } from './lib/people-identity-dossiers.mjs';
import { peopleDigest } from './lib/people-identity-seal.mjs';
import { semanticIdentitySourceFingerprint } from './lib/people-identity-semantic-source.mjs';
import { pinnedIdentityChapterContext } from './lib/people-pinned-identity-source.mjs';
import { localNameKeys } from './lib/people-resolution.mjs';

const { values: { base, revision, 'published-baseline': baseline } } = parseArgs({
  options: { base: { type: 'string' }, revision: { type: 'string' }, 'published-baseline': { type: 'string' } },
});
const exactCommit = /^[a-f0-9]{40}$/u;
assert(exactCommit.test(base ?? '') && exactCommit.test(revision ?? '') && baseline,
  'Usage: node scripts/check-people-published-member-continuity.mjs --base SHA --revision SHA --published-baseline SITE_STATUS.json');
const previous = pinnedIdentityChapterContext(REPO_ROOT, base);
const current = pinnedIdentityChapterContext(REPO_ROOT, revision);
const status = readJson(baseline);
const gates = status.certificate?.gates;
assert(status.published && !status.preview && status.publication?.mode === 'certified-scope' &&
  status.certificate?.kind === 'certified-website-people' && Array.isArray(gates) &&
  gates.length === status.publication.qualifiedChapters &&
  gates.filter(gate => gate.personCount > 0).length === status.publication.publishedNonemptyChapters,
  'Expected complete published chapter qualification inventory');

const git = args => execFileSync('git', args, { cwd: REPO_ROOT, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });
const changedPaths = git(['diff', '--name-only', '--no-renames', '-z', base, revision, '--', 'data'])
  .split('\0').filter(Boolean);
const chapterPath = /^data\/(?:people\/extractions\/)?((?!people\/)[a-z0-9_-]+)\/(\d{3})\.json$/u;
const changedScopes = new Map();
for (const file of changedPaths) {
  const match = chapterPath.exec(file);
  if (match) changedScopes.set(match[1] + ':' + match[2], [match[1], match[2]]);
}

const proofPrefix = 'data/people/identity-reviews/';
function findReferencingProofs() {
  if (!changedScopes.size) return new Set();
  const patterns = [...changedScopes.keys()].flatMap(scope => ['-e', scope + ':']);
  try {
    const matches = git(['grep', '-l', '-F', '-z', ...patterns, base, '--', proofPrefix]);
    return new Set(matches.split('\0').filter(Boolean).map(entry => entry.slice(base.length + 1)));
  } catch (error) {
    if (error.status === 1 && !error.stdout && !error.stderr) return new Set();
    throw error;
  }
}
const referencingProofs = findReferencingProofs();
const changesByScope = new Map();
function memberChanges(scope) {
  if (changesByScope.has(scope)) return changesByScope.get(scope);
  const [book, chapter] = changedScopes.get(scope);
  const old = previous.load(book, chapter, { strictAliasDispositions: false });
  const extraction = `data/people/extractions/${book}/${chapter}.json`;
  const source = `data/${book}/${chapter}.json`;
  const next = current.snapshot.files.has(extraction) && current.snapshot.files.has(source)
    ? current.load(book, chapter, { strictAliasDispositions: false })
    : null;
  const changed = { sources: new Set(), anchorVersions: new Set() };
  for (const [id, member] of old.localPeople) {
    const updated = next?.localPeople.get(id);
    if (!updated || semanticIdentitySourceFingerprint(member, old.packet) !==
        semanticIdentitySourceFingerprint(updated, next.packet)) {
      changed.sources.add(id);
    }
    if (!updated || peopleDigest(memberContract(member, localNameKeys(member))) !==
        peopleDigest(memberContract(updated, localNameKeys(updated)))) {
      changed.anchorVersions.add(id);
    }
  }
  changesByScope.set(scope, changed);
  return changed;
}

const findings = [];
const seen = new Set();
for (const { book, chapter, personCount, identityReview } of gates) {
  const scope = book + ':' + chapter;
  assert(/^[a-z0-9_-]+:\d{3}$/u.test(scope) && !seen.has(scope) &&
    Number.isSafeInteger(personCount) && personCount >= 0, 'Invalid or duplicate published chapter gate');
  seen.add(scope);
  const path = `${proofPrefix}${book}/${chapter}.json`;
  if (!personCount || !referencingProofs.has(path)) continue;
  const old = previous.snapshot.json(path);
  assert.equal(peopleDigest(old), identityReview, `Base identity proof differs from published gate: ${scope}`);
  assert.deepEqual(old.scope, { book, chapter }, `Invalid base identity scope: ${scope}`);
  const cases = [];
  for (const row of old.plan.cases) {
    const { anchorLocalId, protectedLocalPeople } = row.canonicalMembership;
    assert(Array.isArray(protectedLocalPeople), `Missing protected canonical members: ${row.id}`);
    const affectedMembers = protectedLocalPeople.filter(id => {
      const memberScope = id.split(':').slice(0, 2).join(':');
      return changedScopes.has(memberScope) && memberChanges(memberScope).sources.has(id);
    });
    const anchorScope = anchorLocalId.split(':').slice(0, 2).join(':');
    const changedAnchor = changedScopes.has(anchorScope) && memberChanges(anchorScope).anchorVersions.has(anchorLocalId)
      ? anchorLocalId : null;
    if (affectedMembers.length || changedAnchor) {
      cases.push({ caseId: row.id, localPeople: row.localPeople, affectedMembers, changedAnchor });
    }
  }
  if (!cases.length) continue;
  const proof = !current.snapshot.files.has(path) ? 'missing'
    : peopleDigest(current.snapshot.json(path)) === identityReview ? 'unchanged' : 'updated';
  findings.push({ scope, proof, cases });
}

console.log(JSON.stringify({
  base, revision, publishedGates: seen.size, changedSourceScopes: [...changedScopes.keys()], findings,
  limitation: 'Screens published protected members and anchor contracts. Updated proofs still require exact native continuity validation.',
}, null, 2));
if (findings.some(finding => finding.proof !== 'updated')) process.exitCode = 1;
