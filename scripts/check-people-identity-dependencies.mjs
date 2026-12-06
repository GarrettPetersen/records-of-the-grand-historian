#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { chapterPath, extractionPath, readJson, REPO_ROOT } from './lib/people-content.mjs';
import { identitySourceEvidenceFingerprint, legacyIdentitySourceDependencyMatches } from './lib/people-chapter-identity.mjs';
import { loadValidatedPeopleChapter } from './lib/people-validated-chapter.mjs';

const sourcePath = /^data\/(?:people\/extractions\/)?([a-z0-9_-]+)\/(\d{3})\.json$/u;
const reviewPath = /^data\/people\/identity-reviews\/([a-z0-9_-]+)\/(\d{3})\.json$/u;
const scopePattern = /^[a-z0-9_-]+:\d{3}$/u;

export function changedIdentitySourceScopes(files) {
  return new Set(files.flatMap(file => {
    const match = sourcePath.exec(file);
    return match ? [`${match[1]}:${match[2]}`] : [];
  }));
}

// Inspect the exact fingerprints that legacy proofs captured. Current
// composition and full release validation remain the authority on approval.
export function inspectLegacyIdentityDependencies(scopes, reviewFiles, readReview, loadChapter) {
  const sources = new Map(), fingerprints = new Map(), findings = [];
  let comparisons = 0;
  for (const file of reviewFiles) {
    const match = reviewPath.exec(file);
    if (!match) continue;
    const [, book, chapter] = match, reviewScope = `${book}:${chapter}`;
    const bundle = readReview(file);
    if (bundle.kind === 'chapter-identity-review-composition') continue;
    if (bundle.kind !== 'chapter-identity-review' || bundle.scope?.book !== book || bundle.scope?.chapter !== chapter ||
        !Array.isArray(bundle.receipt?.sourcePeople)) throw new Error(`Malformed legacy identity proof ${file}`);
    for (const { localId, fingerprint } of bundle.receipt.sourcePeople) {
      const sourceScope = localId.split(':').slice(0, 2).join(':');
      if (sourceScope === reviewScope || !scopes.has(sourceScope)) continue;
      if (!sources.has(sourceScope)) sources.set(sourceScope, loadChapter(...sourceScope.split(':')));
      const source = sources.get(sourceScope);
      if (!fingerprints.has(localId)) {
        const person = source?.localPeople.get(localId);
        fingerprints.set(localId, person ? identitySourceEvidenceFingerprint(person, source.packet) : null);
      }
      comparisons++;
      const currentFingerprint = fingerprints.get(localId);
      const mentionIds = bundle.historicalExternalMentionIds?.find(row => row.localId === localId)?.ids;
      const claimIds = bundle.historicalExternalClaimIds?.find(row => row.localId === localId)?.ids;
      const person = source?.localPeople.get(localId);
      const captured = (mentionIds !== undefined || claimIds !== undefined) && person
        ? legacyIdentitySourceDependencyMatches(person, source.packet, fingerprint, mentionIds, claimIds)
        : currentFingerprint === fingerprint;
      if (!captured) findings.push({ file, localId, originalFingerprint: fingerprint, currentFingerprint });
    }
  }
  return { comparisons, findings };
}

function main() {
  const { values: { base, chapter, strict } } = parseArgs({ options: {
    base: { type: 'string' }, chapter: { type: 'string', multiple: true }, strict: { type: 'boolean' },
  } });
  if (base === undefined ? !chapter?.length || chapter.some(scope => !scopePattern.test(scope)) :
    chapter !== undefined || !/^(?!0{40}$)[a-f0-9]{40}$/u.test(base)) {
    throw new Error('Usage: --base FULL_GIT_SHA or --chapter BOOK:NNN [--chapter BOOK:NNN ...] [--strict]');
  }
  const gitPaths = args => execFileSync('git', args, { cwd: REPO_ROOT, encoding: 'utf8' }).split('\0').filter(Boolean);
  const scopes = base === undefined ? new Set(chapter) : changedIdentitySourceScopes(
    gitPaths(['diff', '--name-only', '--no-renames', '-z', base, 'HEAD', '--', 'data']));
  const reviewFiles = scopes.size ? gitPaths(['ls-files', '-z', '--', 'data/people/identity-reviews']) : [];
  const result = inspectLegacyIdentityDependencies(scopes, reviewFiles,
    file => readJson(path.join(REPO_ROOT, file)), (book, number) => {
      if (!fs.existsSync(chapterPath(book, number)) || !fs.existsSync(extractionPath(book, number))) return null;
      return loadValidatedPeopleChapter(book, number, { strictAliasDispositions: false });
    });
  for (const { file, localId, currentFingerprint } of result.findings) {
    const detail = currentFingerprint === null ? 'missing current source person' : 'changed captured source fingerprint';
    const message = `${file}: ${localId} has a ${detail}. Check the retained proof before a full build.`;
    console.log(process.env.GITHUB_ACTIONS === 'true' ? `::warning file=${file}::${message}` : message);
  }
  console.log(`Checked ${result.comparisons} external legacy identity dependencies across ${scopes.size} changed source chapters. Found ${result.findings.length} discrepancies.`);
  if (strict && result.findings.length) process.exitCode = 1;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
