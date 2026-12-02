import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { peopleDigest } from './lib/people-identity-seal.mjs';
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
