#!/usr/bin/env node
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readJson, REPO_ROOT } from './lib/people-content.mjs';
import { peopleDigest } from './lib/people-identity-seal.mjs';

const identityDirectory = 'data/people/identity-reviews/';
const identityPath = /^data\/people\/identity-reviews\/([a-z0-9_-]+)\/(\d{3})\.json$/u;

function certifiedInventory(status) {
  const { published, preview, certificate, publication } = status;
  assert(published === true && preview === false && certificate?.kind === 'certified-website-people' &&
    publication?.mode === 'certified-scope' && Array.isArray(certificate.gates) &&
    certificate.gates.length === publication.qualifiedChapters,
  'Expected a complete certified production chapter inventory');
  const gates = new Map();
  let nonempty = 0;
  for (const gate of certificate.gates) {
    const file = `${identityDirectory}${gate.book}/${gate.chapter}.json`;
    assert(identityPath.test(file) && !gates.has(file) && Number.isSafeInteger(gate.personCount) && gate.personCount >= 0,
      `Malformed or duplicate certified chapter gate: ${file}`);
    if (gate.personCount > 0) {
      assert(/^sha256:[a-f0-9]{64}$/u.test(gate.identityReview), `Missing certified identity review: ${file}`);
      nonempty++;
    }
    gates.set(file, gate);
  }
  assert.equal(nonempty, publication.publishedNonemptyChapters, 'Incomplete certified nonempty chapter inventory');
  return gates;
}

export function planReleaseContributions(files, builtStatus, readIdentityReport, publishedBaseline) {
  const selected = new Set(files.filter(file => identityPath.test(file)));
  if (publishedBaseline !== undefined) {
    const live = certifiedInventory(publishedBaseline);
    const candidate = certifiedInventory(builtStatus);
    const lost = [...live].flatMap(([file, gate]) => {
      if (gate.personCount === 0 || (candidate.get(file)?.personCount ?? 0) > 0) return [];
      return [`${gate.book}/${gate.chapter}`];
    }).sort();
    if (lost.length > 0) {
      const holds = new Map((builtStatus.certificate.holds ?? []).map(({ book, chapter, reason }) => [`${book}/${chapter}`, reason]));
      const details = lost.map(scope => `${scope} (${holds.get(scope) ?? 'no qualification hold recorded'})`);
      assert.fail(`Previously live people chapters missing or empty in the protected build: ${details.join(', ')}`);
    }
    for (const [file, gate] of candidate) {
      const previous = live.get(file);
      if (gate.personCount > 0 && (!previous || peopleDigest(previous) !== peopleDigest(gate))) selected.add(file);
    }
  }
  const targets = [...selected].map(file => ({ file, match: file.match(identityPath) }));
  if (!targets.length) return [];
  const { published, preview, certificate } = builtStatus;
  assert(published === true && preview === false && certificate?.kind === 'certified-website-people',
    'Changed identity reports require a certified production website build');

  const gates = Map.groupBy(certificate.gates, ({ book, chapter }) => `${book}/${chapter}`);
  return targets.sort((a, b) => a.file.localeCompare(b.file)).map(({ file, match: [, book, chapter] }) => {
    const scope = `${book}/${chapter}`;
    const matchingGates = gates.get(scope);
    assert.equal(matchingGates?.length, 1, `Changed identity report requires one certified chapter gate: ${scope}`);
    const [gate] = matchingGates;
    assert(Number.isSafeInteger(gate.personCount) && gate.personCount > 0,
      `Changed identity report requires a nonempty chapter: ${scope}`);
    assert.equal(gate.identityReview, peopleDigest(readIdentityReport(file)), `Certified identity report is stale: ${scope}`);
    return { book, chapter };
  });
}

function main(args) {
  const [baseFlag, base, headFlag, head, statusFlag, statusPath, baselineFlag, baselinePath] = args;
  const revision = /^(?!0{40}$)[a-f0-9]{40}$/u;
  assert((args.length === 6 || (args.length === 8 && baselineFlag === '--published-baseline' && baselinePath)) &&
    baseFlag === '--base' && revision.test(base) && headFlag === '--head' && revision.test(head) && statusFlag === '--status' && statusPath,
  'Usage: --base FULL_GIT_SHA --head FULL_GIT_SHA --status BUILT_SITE_STATUS.json [--published-baseline LIVE_STATUS.json]');
  const git = (gitArgs, maxBuffer = 1024 * 1024) => {
    const result = spawnSync('git', gitArgs, { cwd: REPO_ROOT, encoding: 'utf8', maxBuffer });
    assert(!result.error && result.status === 0,
      `git ${gitArgs.join(' ')} failed: ${result.error?.message ?? result.stderr.trim()}`);
    return result.stdout;
  };
  const files = git(['diff', '--name-only', '--diff-filter=AM', '--no-renames', '-z', base, head, '--', identityDirectory])
    .split('\0').filter(Boolean);
  const readIdentityReport = file => {
    const object = `${head}:${file}`;
    const bytes = Number(git(['cat-file', '-s', object]).trim());
    assert(Number.isSafeInteger(bytes) && bytes > 0, `Invalid report size: ${file}`);
    return JSON.parse(git(['cat-file', 'blob', object], bytes));
  };
  const scopes = baselinePath || files.some(file => identityPath.test(file))
    ? planReleaseContributions(files, readJson(statusPath), readIdentityReport, baselinePath ? readJson(baselinePath) : undefined)
    : [];
  console.log(JSON.stringify(scopes));
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main(process.argv.slice(2));
