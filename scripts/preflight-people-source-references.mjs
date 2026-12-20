import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { loadProperNounMatcher } from './lib/people-candidates.mjs';
import { REPO_ROOT } from './lib/people-content.mjs';
import { reviewedInferredSourceReferences } from './lib/people-inferred-source-references.mjs';
import { pinnedIdentityChapterContext } from './lib/people-pinned-identity-source.mjs';

function selectedReviews(bundle) {
  const rows = new Map();
  function record(row) {
    assert(row?.verdict === 'approve' && !rows.has(row.caseId), 'Expected one selected approval per identity case');
    rows.set(row.caseId, row);
  }
  if (bundle.kind === 'chapter-identity-review') {
    for (const row of bundle.report.reviews) record(row);
  } else {
    assert.equal(bundle.kind, 'chapter-identity-review-composition');
    const components = new Map(bundle.components.map(component => [component.id, JSON.parse(component.reportText)]));
    for (const { componentId, caseIds } of bundle.selections) {
      const reviews = new Map(components.get(componentId).reviews.map(row => [row.caseId, row]));
      for (const caseId of caseIds) record(reviews.get(caseId));
    }
  }
  return rows;
}

export function inspectPublicationReferences(scope, bundle, own) {
  const [book, chapter] = scope.split('/');
  assert.deepEqual(bundle.plan.scope, { book, chapter });
  const rows = selectedReviews(bundle);
  const cases = bundle.plan.cases;
  assert.equal(rows.size, cases.length, 'Incomplete selected identity reviews for ' + scope);
  const assigned = new Set();
  const findings = [];
  let reviewedInferred = 0;
  for (const { id: caseId, canonicalPersonId, localPeople } of cases) {
    const row = rows.get(caseId);
    assert.equal(row?.canonicalPersonId, canonicalPersonId, 'Case review does not match the selected canonical ID');
    const members = localPeople.map(id => {
      const member = own.localPeople.get(id);
      assert(member && !assigned.has(id), 'Missing or duplicate source person ' + id);
      assigned.add(id);
      return member;
    });
    if (members.some(member => member.mentions.length)) continue;
    // This is a projection diagnostic. Full native proof validation and the
    // protected site build still establish whether the review is current.
    const corpus = { chapters: [own], localPeople: own.localPeople };
    const retained = [{ caseId, canonicalPersonId, localPeople,
      sourceWitnesses: row.sourceWitnesses, unresolvedIdentity: row.unresolvedIdentity }];
    const inferred = reviewedInferredSourceReferences(members, corpus, canonicalPersonId,
      [{ scope: { book, chapter }, retained }]);
    if (inferred.length) reviewedInferred++;
    else findings.push({ canonicalPersonId, localPeople,
      names: members.map(member => member.preferredNameSuggestion),
      reason: 'No direct mention or renderable reviewed reference for standalone chapter publication' });
  }
  assert.equal(assigned.size, own.localPeople.size, 'Incomplete source person coverage for ' + scope);
  return { scope, people: assigned.size, reviewedInferred, findings };
}

function main() {
  const { values } = parseArgs({ options: {
    revision: { type: 'string' },
    base: { type: 'string' },
    chapter: { type: 'string', multiple: true },
  } });
  const git = args => execFileSync('git', args, { cwd: REPO_ROOT, encoding: 'utf8' });
  const hash = /^[0-9a-f]{40}$/u;
  assert(values.revision === undefined || hash.test(values.revision), 'Use an exact --revision commit');
  const revision = values.revision ?? git(['rev-parse', 'HEAD']).trim();
  const identityPath = 'data/people/identity-reviews/';
  const scopePattern = /^[a-z0-9_-]+\/\d{3}$/u;
  assert(Boolean(values.base) !== Boolean(values.chapter), 'Use --base COMMIT or explicit --chapter BOOK/NNN');
  let scopes = values.chapter;
  if (values.base) {
    assert(hash.test(values.base) && !/^0+$/u.test(values.base), 'Use an exact --base commit');
    scopes = git(['diff', '--name-only', '--no-renames', '--diff-filter=AM', '-z', values.base, revision, '--', identityPath])
      .split('\0').filter(file => file.endsWith('.json')).map(file => file.slice(identityPath.length, -'.json'.length));
  }
  assert(scopes.every(scope => scopePattern.test(scope)) && new Set(scopes).size === scopes.length,
    'Expected distinct identity review scopes');
  if (!scopes.length) {
    console.log('No added or modified chapter identity reviews to check for publication references.');
    return 0;
  }

  const pinned = pinnedIdentityChapterContext(REPO_ROOT, revision);
  const properNounMatcher = loadProperNounMatcher();
  const reports = scopes.map(scope => {
    const [book, chapter] = scope.split('/');
    const bundle = pinned.snapshot.json(identityPath + scope + '.json');
    const own = pinned.load(book, chapter, { properNounMatcher });
    return inspectPublicationReferences(scope, bundle, own);
  });
  console.log(JSON.stringify({ revision, reports }, null, 2));
  return reports.some(report => report.findings.length) ? 1 : 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = main();
}
