#!/usr/bin/env node
import assert from 'node:assert/strict';
import { parseArgs } from 'node:util';
import { REPO_ROOT, readJson } from './lib/people-content.mjs';
import { peopleDigest } from './lib/people-identity-seal.mjs';
import { pinnedIdentityChapterContext } from './lib/people-pinned-identity-source.mjs';
import { applyEbookPreferredNames } from './lib/people-product-inputs.mjs';
import { scopedProductOverrideErrors } from './lib/people-product-override-support.mjs';

const { values: { revision, scope: requested, 'published-baseline': baseline } } = parseArgs({
  options: { revision: { type: 'string' }, scope: { type: 'string', multiple: true }, 'published-baseline': { type: 'string' } },
});
assert(/^[a-f0-9]{40}$/u.test(revision ?? '') && baseline && requested?.length &&
  requested.length === new Set(requested).size && requested.every(scope => /^[a-z0-9_-]+:\d{3}$/u.test(scope)),
  'Usage: node scripts/check-people-product-curation.mjs --revision EXACT_COMMIT --published-baseline SITE_STATUS.json --scope BOOK:NNN [--scope BOOK:NNN ...]');

const context = pinnedIdentityChapterContext(REPO_ROOT, revision);
const status = readJson(baseline);
const gates = status.certificate?.gates;
assert(status.published && !status.preview && status.publication?.mode === 'certified-scope' &&
  status.certificate?.kind === 'certified-website-people' && Array.isArray(gates) &&
  gates.length === status.publication.qualifiedChapters &&
  gates.filter(gate => gate.personCount > 0).length === status.publication.publishedNonemptyChapters,
  'Expected complete published chapter qualification inventory');

const { people: overrides } = context.snapshot.json('data/people/curation/overrides.json');
assert(overrides && typeof overrides === 'object' && !Array.isArray(overrides), 'Invalid product overrides');
const ebookPolicy = context.snapshot.json('ebooks/people-preferred-names.json');
const books = new Map(), groups = new Map(), warnings = [], checkedProducts = [];
const proofPath = (book, chapter) => `data/people/identity-reviews/${book}/${chapter}.json`;
const requestedSet = new Set(requested);

function mappedPeople(book, chapter, cases, current, relevant = null) {
  const prefix = book + ':' + chapter + ':';
  const people = new Map();
  for (const { canonicalPersonId: id, localPeople } of cases) {
    if (relevant && !relevant.has(id)) continue;
    assert(/^per_[A-Z0-9]+$/u.test(id) && Array.isArray(localPeople), 'Invalid scoped identity case');
    for (const local of localPeople.filter(k => k.startsWith(prefix))) {
      assert(current.has(local) && !people.has(local), `Missing or duplicate planned person: ${local}`);
      people.set(local, id);
    }
  }
  if (!relevant) assert.equal(people.size, current.size, `Planned identity coverage changed for ${book}:${chapter}`);
  return people;
}

function addGroupMember(id, person) {
  if (!groups.has(id)) groups.set(id, []);
  groups.get(id).push(person);
}

for (const scope of requested) {
  const [book, chapter] = scope.split(':');
  const current = context.load(book, chapter, {});
  if (!current.localPeople.size) continue;
  const proof = context.snapshot.json(proofPath(book, chapter));
  assert.deepEqual(proof.scope, { book, chapter }, 'Planned identity proof names a different scope');
  const mapping = mappedPeople(book, chapter, proof.plan.cases, current.localPeople);
  for (const [local, id] of mapping) if (overrides[id]) addGroupMember(id, current.localPeople.get(local));
  books.set(scope, { book, current, mapping });
}

const seenPublished = new Set();
const relevant = new Set(groups.keys());
for (const gate of gates) {
  const { book, chapter, personCount } = gate;
  const scope = book + ':' + chapter;
  assert(/^[a-z0-9_-]+:\d{3}$/u.test(scope) && !seenPublished.has(scope) &&
    Number.isSafeInteger(personCount) && personCount >= 0, 'Invalid or duplicate published chapter gate');
  seenPublished.add(scope);
  if (!personCount || requestedSet.has(scope) || !relevant.size) continue;
  const file = proofPath(book, chapter);
  const bytes = context.snapshot.read(file);
  if (![...relevant].some(id => bytes.includes(id))) continue;
  const proof = JSON.parse(bytes);
  if (!proof.plan.cases.some(item => relevant.has(item.canonicalPersonId))) continue;
  assert.deepEqual(proof.scope, { book, chapter });
  assert.equal(peopleDigest(proof), gate.identityReview, `Published identity proof changed: ${scope}`);
  for (const [field, pathname] of [
    ['source', `data/${book}/${chapter}.json`],
    ['extraction', `data/people/extractions/${book}/${chapter}.json`],
    ['editorial', `data/people/editorial-decisions/${book}/${chapter}.json`],
    ['dateAudit', `data/people/date-audits/${book}/${chapter}.json`],
  ]) {
    const optionalEditorial = field === 'editorial' && !context.snapshot.files.has(pathname);
    assert.equal(peopleDigest(optionalEditorial ? null : context.snapshot.json(pathname)), gate[field],
      `Published ${field} changed: ${scope}`);
  }
  const { localPeople } = context.load(book, chapter, {});
  for (const [local, id] of mappedPeople(book, chapter, proof.plan.cases, localPeople, relevant)) {
    addGroupMember(id, localPeople.get(local));
  }
}

function inspect(product, data, applied) {
  const errors = [];
  for (const [id, members] of data) if (applied[id]) errors.push(...scopedProductOverrideErrors(id, members, applied[id]));
  checkedProducts.push({ product, checkedOverrides: [...data.keys()].filter(id => applied[id]).length });
  warnings.push(...errors.map(message => ({ product, message })));
}

inspect('website', groups, overrides);
for (const [scope, { book, current, mapping }] of books) {
  const { localPeople } = current;
  const applied = applyEbookPreferredNames({ localPeople }, { localPersonMap: Object.fromEntries(mapping) }, overrides, book, ebookPolicy);
  const chapterGroups = new Map();
  for (const [local, id] of mapping) {
    if (!applied[id]) continue;
    if (!chapterGroups.has(id)) chapterGroups.set(id, []);
    chapterGroups.get(id).push(localPeople.get(local));
  }
  inspect('ebook:' + scope, chapterGroups, applied);
}

console.log(JSON.stringify({ revision, publishedProjection: status.certificate.projection, checkedProducts, issues: warnings,
  limitation: 'Checks directly keyed overrides with the planned identity memberships and published source proofs. Native compilation and qualification still determine membership, retired IDs, and release approval.' }, null, 2));
if (warnings.length) process.exitCode = 1;
