import assert from 'node:assert/strict';
import { parseArgs } from 'node:util';
import { readFileSync } from 'node:fs';
import { scopedProductOverrideErrors } from './lib/people-product-override-support.mjs';
import { peopleDigest } from './lib/people-identity-seal.mjs';
import { loadProperNounMatcher } from './lib/people-candidates.mjs';
import { REPO_ROOT } from './lib/people-content.mjs';
import { gitIdentitySnapshot, pinnedIdentityChapterContext } from './lib/people-pinned-identity-source.mjs';

const { values } = parseArgs({ options: {
  revision: { type: 'string' },
  plan: { type: 'string' },
  'overrides-revision': { type: 'string' },
  chapter: { type: 'string', multiple: true },
} });
const scopes = values.chapter ?? [];
assert(scopes.length > 0 && new Set(scopes).size === scopes.length &&
  scopes.every(scope => /^[a-z0-9_-]+\/\d{3}$/u.test(scope)),
  'Use --revision COMMIT --chapter BOOK/NNN for each distinct scope');

assert(!values.plan || scopes.length === 1, '--plan requires exactly one chapter');
const suppliedPlan = values.plan ? JSON.parse(readFileSync(values.plan, 'utf8')) : null;
const context = pinnedIdentityChapterContext(REPO_ROOT, values.revision);
const overridesRevision = values['overrides-revision'] ?? values.revision;
const displaySnapshot = overridesRevision === values.revision ? context.snapshot : gitIdentitySnapshot(REPO_ROOT, overridesRevision);
const { people: overrides } = displaySnapshot.json('data/people/curation/overrides.json');
const properNounMatcher = loadProperNounMatcher();
const reports = scopes.map(scope => {
  const [book, chapter] = scope.split('/');
  const { localPeople } = context.load(book, chapter, { properNounMatcher });
  const plan = values.plan ? suppliedPlan : context.snapshot.json(`data/people/identity-reviews/${scope}.json`).plan;
  if (values.plan) {
    const { fingerprint, ...body } = plan;
    assert(plan.schemaVersion === 1 && plan.kind === 'chapter-identity-dossier-review' &&
      peopleDigest(body) === fingerprint, 'Invalid sealed identity plan');
  }
  assert.deepEqual(plan.scope, { book, chapter }, `Wrong identity plan scope for ${scope}`);
  assert.deepEqual(plan.inputs, context.inputs(book, chapter), `Stale identity plan inputs for ${scope}`);

  const membersById = new Map();
  const assigned = new Set();
  for (const { canonicalPersonId, localPeople: localIds } of plan.cases) {
    const members = membersById.get(canonicalPersonId) ?? [];
    for (const localId of localIds) {
      assert(localPeople.has(localId) && !assigned.has(localId), `Invalid chapter identity plan member ${localId}`);
      members.push(localPeople.get(localId));
      assigned.add(localId);
    }
    membersById.set(canonicalPersonId, members);
  }
  assert.equal(assigned.size, localPeople.size, `Incomplete identity plan coverage for ${scope}`);

  const findings = [...membersById]
    .filter(([id]) => Object.hasOwn(overrides, id))
    .flatMap(([id, members]) => scopedProductOverrideErrors(id, members, overrides[id]));
  return { scope, people: assigned.size, findings };
});

console.log(JSON.stringify({ revision: values.revision, overridesRevision, check: 'direct-canonical-display', assignmentSource: values.plan ? 'sealed-plan' : 'recorded-identity', reports }, null, 2));
if (reports.some(report => report.findings.length)) process.exitCode = 1;
