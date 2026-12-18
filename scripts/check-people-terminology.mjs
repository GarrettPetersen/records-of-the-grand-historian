import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { contentUnits, readJson, REPO_ROOT } from './lib/people-content.mjs';

const MEMORIAL_HEADING = /^(?:附[錄录]\s*[:：]?\s*)?[進进]《?[^。；：]{1,24}史》?表[。]?$/u;
const TABLE_TRANSLATION = /\b(?:memorial table|table (?:presenting|on the presentation)|history of (?:the )?[\w -]+ table)\b/iu;
const ESTABLISH_OFFICE = /[開开]府[儀仪]同三司/u;
const GRAND_PRECEPTOR = /\bGrand Preceptor\b/iu;
const PRECEPTOR_SOURCE = /太[師师]|大[師师]/u;
const SCOPE = /^([a-z0-9_-]+):(\d{3})$/u;
const CHAPTER_FILE = /^data\/(?:people\/extractions\/)?([a-z0-9_-]+)\/(\d{3})\.json$/u;
const IDENTITY_FILE = /^data\/people\/identity-reviews\/([a-z0-9_-]+)\/(\d{3})\.json$/u;

export function terminologyFindings(chapter, extraction) {
  const findings = new Map();
  const checkHeading = (location, zh, en) => {
    if (MEMORIAL_HEADING.test(zh?.trim()) && TABLE_TRANSLATION.test(en)) {
      findings.set(location + ' memorial-genre', '表 in this presentation heading means a memorial. Check the English heading against the source.');
    }
  };

  checkHeading('meta.title.en', chapter.meta?.title?.zh, chapter.meta?.title?.en);
  for (const unit of contentUnits(chapter)) {
    for (const [field, english] of [['idiomatic', unit.en], ['literal', unit.literal]]) {
      const location = unit.id + ' ' + field;
      checkHeading(location, unit.zh, english);
      if (ESTABLISH_OFFICE.test(unit.zh) && !PRECEPTOR_SOURCE.test(unit.zh) && GRAND_PRECEPTOR.test(english)) {
        findings.set(location + ' office-rank', 'Grand Preceptor has no title witness here. Check the rendering of 開府儀同三司.');
      }
    }
  }

  const occurrenceCounts = new Map();
  for (const claim of extraction?.claims ?? []) {
    const [person, predicate, value, , evidence] = Array.isArray(claim)
      ? claim
      : [claim.subject, claim.predicate, claim.value, claim.certainty, claim.evidence];
    if (predicate === 'office' && ESTABLISH_OFFICE.test(value?.label?.zh) &&
        !PRECEPTOR_SOURCE.test(value.label.zh) && GRAND_PRECEPTOR.test(value.label.en)) {
      const location = [person, ...(evidence ?? [])].join(' ');
      const occurrence = (occurrenceCounts.get(location) ?? 0) + 1;
      occurrenceCounts.set(location, occurrence);
      findings.set('extraction office ' + location + ' #' + occurrence + ' office-rank',
        'The office label pairs 開府儀同三司 with Grand Preceptor. Check the claim against the source.');
    }
  }
  return findings;
}

export function newTerminologyFindings(current, previous) {
  return [...current].filter(([location]) => !previous.has(location));
}

function git(args) {
  return execFileSync('git', args, { cwd: REPO_ROOT, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 });
}

function loadPair(scope, read, { requireChapter = false } = {}) {
  const relative = scope.replace(':', '/') + '.json';
  const chapter = read('data/' + relative);
  const extraction = read('data/people/extractions/' + relative);
  if (!chapter && (extraction || requireChapter)) throw new Error('Missing chapter source for ' + scope);
  return chapter ? terminologyFindings(chapter, extraction) : new Map();
}

function committedJson(revision, file) {
  const entry = git(['ls-tree', '--name-only', revision, '--', file]);
  return entry ? JSON.parse(git(['show', revision + ':' + file])) : null;
}

function changedScopes(base, filter, pattern) {
  return git(['diff', '--name-only', '-z', '--no-renames', '--diff-filter=' + filter, base, 'HEAD', '--', 'data'])
    .split('\0')
    .map((file) => pattern.exec(file))
    .filter(Boolean)
    .map(([, book, chapter]) => book + ':' + chapter);
}

function main() {
  const { values: { base, chapter } } = parseArgs({
    options: { base: { type: 'string' }, chapter: { type: 'string' } },
  });
  if (Boolean(base) === Boolean(chapter) || (chapter && !SCOPE.test(chapter)) ||
      (base && (!/^[a-f0-9]{40}$/u.test(base) || /^0+$/u.test(base)))) {
    throw new Error('Use --chapter BOOK:NNN or --base FULL_GIT_SHA');
  }
  const newIdentity = new Set(base ? changedScopes(base, 'A', IDENTITY_FILE) : []);
  const scopes = chapter ? [chapter] : [...new Set([...changedScopes(base, 'AM', CHAPTER_FILE), ...newIdentity])].sort();
  let count = 0;
  for (const scope of scopes) {
    const current = loadPair(scope, base ? (file) => committedJson('HEAD', file) : (file) => {
      const location = path.join(REPO_ROOT, file);
      return existsSync(location) ? readJson(location) : null;
    }, { requireChapter: true });
    const previous = base && !newIdentity.has(scope) ? loadPair(scope, (file) => committedJson(base, file)) : new Map();
    const findings = newTerminologyFindings(current, previous);
    for (const [location, message] of findings) {
      console.error(scope + ' ' + location + ' — ' + message);
      count++;
    }
  }
  console.log('Checked ' + scopes.length + ' chapter(s) for known terminology problems. Findings: ' + count + '.');
  if (count) process.exitCode = 1;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
