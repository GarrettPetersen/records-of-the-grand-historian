import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { load } from 'cheerio';
import { peopleDigest } from './lib/people-identity-seal.mjs';
import { verifiedInferredScopeBacklinks } from './lib/people-release-web-proof.mjs';
import { planReleaseContributions } from './plan-people-release-contributions.mjs';

const reports = {
  'data/people/identity-reviews/jinshu/032.json': { scope: { book: 'jinshu', chapter: '032' }, reviews: [1] },
  'data/people/identity-reviews/jinshu/056.json': { scope: { book: 'jinshu', chapter: '056' }, reviews: [1, 2] },
};
const files = Object.keys(reports);
const gates = Object.values(reports).map(report => ({ ...report.scope, personCount: 2, identityReview: peopleDigest(report) }));
const status = (targets = gates) => ({ published: true, preview: false,
  certificate: { kind: 'certified-website-people', gates: targets } });
const plan = (targets, builtStatus = status()) => planReleaseContributions(targets, builtStatus, file => reports[file]);

test('reuse a single built website for precisely the changed chapter identity scopes', () => {
  assert.deepEqual(plan([files[1], 'data/jinshu/001.json', files[0], 'data/people/identity-reviews/README.md']),
    [{ book: 'jinshu', chapter: '032' }, { book: 'jinshu', chapter: '056' }]);
  assert.deepEqual(plan(['data/jinshu/001.json'], null), []);
});

test('fail for stale identities, missing or duplicate gates, zero-person results and previews', () => {
  assert.throws(() => plan(files, status([{ ...gates[0], identityReview: 'old' }, gates[1]])), /stale: jinshu\/032/u);
  assert.throws(() => plan(files, status([gates[1]])), /one certified chapter gate: jinshu\/032/u);
  assert.throws(() => plan(files, status([...gates, gates[0]])), /one certified chapter gate: jinshu\/032/u);
  assert.throws(() => plan(files, status([{ ...gates[0], personCount: 0 }, gates[1]])), /nonempty chapter: jinshu\/032/u);
  assert.throws(() => plan(files, { ...status(), preview: true }), /certified production website build/u);
});

function publishedStatus(targets) {
  return { ...status(targets), publication: { mode: 'certified-scope', qualifiedChapters: targets.length,
    publishedNonemptyChapters: targets.filter(gate => gate.personCount > 0).length } };
}

test('first production receipt includes a chapter whose review was merged earlier', () => {
  const zero = { book: 'jinshu', chapter: '099', personCount: 0 };
  const previous = publishedStatus([gates[1], zero]);
  const candidate = publishedStatus([...gates, zero]);
  const read = file => reports[file];
  assert.deepEqual(planReleaseContributions([files[1]], candidate, read, previous),
    [{ book: 'jinshu', chapter: '032' }, { book: 'jinshu', chapter: '056' }]);
  assert.deepEqual(planReleaseContributions([], candidate, read, previous), [{ book: 'jinshu', chapter: '032' }]);
  assert.deepEqual(planReleaseContributions([], candidate, read, candidate), []);
});

test('production comparison includes changed source gates and rejects missing baseline or report evidence', () => {
  const previous = publishedStatus(gates);
  const candidate = publishedStatus([{ ...gates[0], inputFingerprint: peopleDigest('revised') }, gates[1]]);
  const read = file => reports[file];
  assert.deepEqual(planReleaseContributions([], candidate, read, previous), [{ book: 'jinshu', chapter: '032' }]);
  assert.throws(() => planReleaseContributions([], candidate, read, { ...previous, preview: true }), /complete certified production chapter inventory/u);
  assert.throws(() => planReleaseContributions([], candidate, read, publishedStatus([gates[0], gates[0]])), /duplicate certified chapter gate/u);
  const stale = publishedStatus([{ ...gates[0], identityReview: peopleDigest('stale') }, gates[1]]);
  assert.throws(() => planReleaseContributions([], stale, read, previous), /Certified identity report is stale/u);
});

test('production comparison rejects a previously live nonempty chapter disappearing or becoming empty', () => {
  const previous = publishedStatus([gates[0]]);
  const empty = { book: gates[0].book, chapter: gates[0].chapter, personCount: 0 };
  const read = file => reports[file];
  const regression = /Previously live people chapters missing or empty in the protected build: jinshu\/032/u;
  assert.throws(() => planReleaseContributions([], publishedStatus([gates[1]]), read, previous), regression);
  assert.throws(() => planReleaseContributions([], publishedStatus([gates[1], empty]), read, previous), regression);
  assert.deepEqual(planReleaseContributions([], publishedStatus([{ ...gates[0], personCount: 1 }]), read, previous),
    [{ book: 'jinshu', chapter: '032' }]);
});

test('requires resolved passage links for a profile with an inferred citation and no inline mention', () => {
  const scope = 'qingshigao/141';
  const passage = '<article class="person-reference"><p class="person-reference-inference">Reviewed edict attribution</p>' +
    '<a class="person-reference-zh" href="../qingshigao/141.html#zh-s0027">同治元年諭曰</a></article>';
  const anchors = new Map([['zh-s0027', 1]]);
  const required = { required: true };
  assert.equal(verifiedInferredScopeBacklinks(load(passage), scope, anchors, required), 1);
  assert.throws(() => verifiedInferredScopeBacklinks(load(passage), scope, new Map(), required), /Invalid inferred passage link/u);
  assert.throws(() => verifiedInferredScopeBacklinks(load(passage), scope, new Map([['zh-s0027', 2]]), required), /Invalid inferred passage link/u);
  assert.throws(() => verifiedInferredScopeBacklinks(load(passage + passage), scope, anchors, required), /Duplicate inferred passage link/u);
  assert.throws(() => verifiedInferredScopeBacklinks(load(passage.replace('qingshigao/141', 'qingshigao/140')), scope, anchors, required), /Missing inferred passage link/u);
});

test('the release CLI reads the exact committed report even when it exceeds 1 MiB', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'people-release-plan-'));
  t.after(() => fs.rmSync(root, { recursive: true }));
  const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();
  const commit = message => git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-qm', message);
  git('init', '-q');
  git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '--allow-empty', '-qm', 'base');
  const base = git('rev-parse', 'HEAD');
  const report = { ...reports[files[0]], evidence: '史'.repeat(400_000) };
  const reportPath = path.join(root, files[0]);
  fs.mkdirSync(path.dirname(reportPath), { recursive: true });
  fs.writeFileSync(reportPath, JSON.stringify(report));
  git('add', files[0]);
  commit('review');
  const head = git('rev-parse', 'HEAD');
  fs.writeFileSync(reportPath, '{}');

  const statusPath = path.join(root, 'status.json');
  fs.writeFileSync(statusPath, JSON.stringify(status([{ ...gates[0], identityReview: peopleDigest(report) }])));
  const script = fileURLToPath(new URL('./plan-people-release-contributions.mjs', import.meta.url));
  const output = execFileSync(process.execPath, [script, '--base', base, '--head', head, '--status', statusPath],
    { env: { ...process.env, PEOPLE_REPO_ROOT: root }, encoding: 'utf8' });
  assert.deepEqual(JSON.parse(output), [{ book: 'jinshu', chapter: '032' }]);
});
