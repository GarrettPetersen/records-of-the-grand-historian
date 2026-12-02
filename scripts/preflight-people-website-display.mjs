import assert from 'node:assert/strict';
import { parseArgs } from 'node:util';
import { scopedPreferredDisplayErrors } from './compile-people-catalog.mjs';
import { loadProperNounMatcher } from './lib/people-candidates.mjs';
import { REPO_ROOT, readJson } from './lib/people-content.mjs';
import { applyEbookPreferredNames } from './lib/people-product-inputs.mjs';
import { peopleDigest } from './lib/people-identity-seal.mjs';
import { pinnedIdentityChapterContext } from './lib/people-pinned-identity-source.mjs';

const { values } = parseArgs({ options: {
  revision: { type: 'string' },
  baseline: { type: 'string' },
  ebook: { type: 'boolean' },
  chapter: { type: 'string', multiple: true },
} });
const scopes = values.chapter ?? [];
assert(/^[0-9a-f]{40}$/u.test(values.revision ?? '') && values.baseline && scopes.length &&
  new Set(scopes).size === scopes.length && scopes.every(scope => /^[a-z0-9_-]+\/\d{3}$/u.test(scope)),
  'Use --revision COMMIT --baseline SITE_STATUS_JSON --chapter BOOK/NNN');
const candidateScopes = new Set(scopes);
const context = pinnedIdentityChapterContext(REPO_ROOT, values.revision);
const { files, json } = context.snapshot;
const matcher = loadProperNounMatcher();
const pathFor = (prefix, scope) => prefix + scope + '.json';
const prefixes = {
  source: 'data/',
  extraction: 'data/people/extractions/',
  editorial: 'data/people/editorial-decisions/',
  dateAudit: 'data/people/date-audits/',
  identityReview: 'data/people/identity-reviews/',
};
const status = readJson(values.baseline);
assert(status.published && status.certificate?.kind === 'certified-website-people' &&
  /^sha256:[a-f0-9]{64}$/u.test(status.certificate.projection), 'Expected a published website certificate');
const gates = new Map(status.certificate.gates.map(gate => [gate.book + '/' + gate.chapter, gate]));
assert.equal(gates.size, status.certificate.gates.length, 'Duplicate baseline gate scope');
const { people: overrides } = json('data/people/curation/overrides.json');

const cache = new Map();
function loadScope(scope) {
  if (cache.has(scope)) return cache.get(scope);
  const [book, chapter] = scope.split('/');
  const plan = json(pathFor(prefixes.identityReview, scope)).plan;
  assert.deepEqual(plan.scope, { book, chapter });
  const { localPeople } = context.load(book, chapter, { properNounMatcher: matcher });
  const assignments = new Map();
  for (const item of plan.cases) for (const id of item.localPeople) {
    assert(localPeople.has(id) && !assignments.has(id), 'Invalid identity case membership for ' + id);
    assignments.set(id, item.canonicalPersonId);
  }
  assert.equal(assignments.size, localPeople.size, 'Incomplete identity case coverage for ' + scope);
  const chapterEvidence = { cases: plan.cases, localPeople, assignments };
  cache.set(scope, chapterEvidence);
  return chapterEvidence;
}

const targets = new Map();
for (const scope of scopes) {
  const chapter = loadScope(scope);
  for (const item of chapter.cases) {
    const id = item.canonicalPersonId;
    if (!Object.hasOwn(overrides, id)) continue;
    const target = targets.get(id) ?? { local: new Set(), protected: new Set() };
    for (const localId of item.localPeople) target.local.add(localId);
    for (const localId of item.canonicalMembership.protectedLocalPeople) target.protected.add(localId);
    targets.set(id, target);
  }
}
const verifiedLive = new Set();
const reports = [];
for (const [id, target] of targets) {
  const members = [];
  const retained = [];
  for (const localId of new Set([...target.local, ...target.protected])) {
    const [book, chapter] = localId.split(':');
    const scope = book + '/' + chapter;
    if (!candidateScopes.has(scope)) {
      const gate = gates.get(scope);
      if (!gate) continue;
      if (!verifiedLive.has(scope)) {
        for (const [field, prefix] of Object.entries(prefixes)) {
          const file = pathFor(prefix, scope);
          const value = files.has(file) ? json(file) : null;
          assert.equal(peopleDigest(value), gate[field], `Candidate changes live ${field} evidence for ${scope}. Include its review scope explicitly.`);
        }
        verifiedLive.add(scope);
      }
      retained.push(localId);
    }
    const { localPeople, assignments } = loadScope(scope);
    assert.equal(assignments.get(localId), id, 'Canonical case changed for ' + localId);
    members.push(localPeople.get(localId));
  }
  reports.push({ canonicalPersonId: id, localPeople: [...target.local], retainedLiveMembers: retained,
    errors: scopedPreferredDisplayErrors(id, members, overrides[id]) });
}
const ebookReports = [];
if (values.ebook) {
  const policy = json('ebooks/people-preferred-names.json');
  for (const scope of scopes) {
    const [book] = scope.split('/');
    const { localPeople, assignments, cases } = loadScope(scope);
    const catalog = { localPersonMap: Object.fromEntries(assignments) };
    let scopedOverrides;
    try {
      scopedOverrides = applyEbookPreferredNames({ localPeople }, catalog, overrides, book, policy);
    } catch (error) {
      ebookReports.push({ scope, errors: [error.message] });
      continue;
    }
    const membersById = new Map();
    for (const item of cases) {
      const members = membersById.get(item.canonicalPersonId) ?? [];
      for (const localId of item.localPeople) members.push(localPeople.get(localId));
      membersById.set(item.canonicalPersonId, members);
    }
    const errors = [...membersById].flatMap(([id, members]) => scopedPreferredDisplayErrors(id, members, scopedOverrides[id] ?? {}));
    ebookReports.push({ scope, people: localPeople.size, errors });
  }
}
console.log(JSON.stringify({ revision: values.revision, baseline: status.certificate.projection, scopes, reports,
  ...(values.ebook ? { ebookReports } : {}) }, null, 2));
if ([...reports, ...ebookReports].some(report => report.errors.length)) process.exitCode = 1;
