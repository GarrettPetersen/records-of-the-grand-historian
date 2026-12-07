import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { DATA_DIR, PEOPLE_DIR, contentUnits, readJson } from './lib/people-content.mjs';
import { buildDateAuditPacketFromData, unresolvedDateAuditItems } from './lib/people-date-audit.mjs';
import { loadProperNounMatcher } from './lib/people-candidates.mjs';
import { loadValidatedPeopleChapter } from './lib/people-validated-chapter.mjs';
import { validateAppliedEditorialDecisions } from './lib/people-editorial-decisions.mjs';

const [statusFile, outputFile] = process.argv.slice(2);
assert(statusFile && outputFile && process.env.GITHUB_SHA);
const live = readJson(statusFile);
assert.equal(live.certificate.projection, 'sha256:a4e45469c786ce0d6a70a15af55e844a59f9ffef54f1541e2515cf702ad01b8c');
const matchReasons = new Set(['missing-independent-person-dossier-review', 'missing-independent-date-audit']);
const config = readJson(path.join(PEOPLE_DIR, 'config.json'));
const seen = new Set(), rows = [];
for (const { book, chapter, reason } of live.publication.holds) {
  if (!matchReasons.has(reason)) continue;
  assert(/^[a-z0-9_-]+$/u.test(book) && /^\d{3}$/u.test(chapter));
  const scope = book + '/' + chapter;
  assert(!seen.has(scope)); seen.add(scope);
  const name = chapter + '.json';
  if (fs.existsSync(path.join(PEOPLE_DIR, 'date-audits', book, name))) continue;
  const raw = readJson(path.join(PEOPLE_DIR, 'extractions', book, name));
  if (raw.run.promptVersion !== config.promptVersion || raw.people.length === 0) continue;
  const source = readJson(path.join(DATA_DIR, book, name));
  const packet = buildDateAuditPacketFromData(book, chapter, source, raw);
  const chineseBytes = contentUnits(source).reduce((sum, unit) => sum + Buffer.byteLength(unit.zh), 0);
  const dateClaims = packet.items.filter(item => item.claimIndex !== undefined).length;
  const peopleWithDateHints = packet.people.filter(person => person.hints.length > 0).length;
  rows.push({ scope, reason, people: packet.people.length, sourceUnits: packet.units.length, chineseBytes,
    packetBytes: Buffer.byteLength(JSON.stringify(packet)), dateClaims, peopleWithDateHints,
    unresolvedItems: unresolvedDateAuditItems(packet).length, dateChecks: packet.items.length,
    hasRetainedIdentityReport: fs.existsSync(path.join(PEOPLE_DIR, 'identity-reviews', book, name)),
    sourceHash: packet.sourceHash, extractionHash: packet.extractionHash });
}
rows.sort((a,b) => a.unresolvedItems - b.unresolvedItems || a.packetBytes - b.packetBytes ||
  a.dateChecks - b.dateChecks || a.scope.localeCompare(b.scope));
const matcher = loadProperNounMatcher();
const allowed = new Set(['PeopleExtractionValidationError', 'EditorialDecisionValidationError']);
let passed = 0, screened = 0;
for (const row of rows) {
  if (passed === 60 || screened === 160) break;
  screened++;
  const [book, chapter] = row.scope.split('/');
  try {
    const { extraction } = loadValidatedPeopleChapter(book, chapter, { properNounMatcher: matcher });
    const file = path.join(PEOPLE_DIR, 'editorial-decisions', book, chapter + '.json');
    if (extraction.translationRepairs.some(repair => repair.status === 'proposed')) {
      row.blocker = 'pending editorial repair';
      continue;
    }
    if (fs.existsSync(file)) validateAppliedEditorialDecisions(readJson(file), extraction);
    else if (extraction.translationRepairs.some(repair => repair.status === 'applied')) {
      row.blocker = 'missing independent applied editorial history';
      continue;
    }
    row.nativeExtractionAndExistingEditorialChecksPassed = true;
    passed++;
  } catch (error) {
    if (!allowed.has(error.name)) throw error;
    row.blocker = String(error.message).split('\n')[0];
  }
}
const count = filter => rows.filter(filter).length;
const result = { sourceCommit: process.env.GITHUB_SHA, liveProjection: live.certificate.projection,
  scopesConsidered: seen.size, eligibleForSizing: rows.length, screened, passed,
  workload: { noExistingDateClaimsOrHints: count(r => !r.dateClaims && !r.peopleWithDateHints),
    atMostTwentyFourKiB: count(r => r.packetBytes <= 24 * 1024),
    atMostFortyEightKiB: count(r => r.packetBytes <= 48 * 1024),
    atMostNinetySixKiB: count(r => r.packetBytes <= 96 * 1024), withRetainedIdentityReport: count(r => r.hasRetainedIdentityReport) },
  scopeNote: 'Sizing only. A clean existing editorial check does not certify complete English coverage. Every date reviewer must read all source units, including chapters with no existing dates. Claims, past recovery, editorial and identity prerequisites must be checked by the coordinator before dispatch.',
  rows };
fs.writeFileSync(outputFile, JSON.stringify(result, null, 2) + '\n', { flag:'wx' });
console.log(JSON.stringify({ eligibleForSizing: rows.length, screened, passed, workload: result.workload }));
