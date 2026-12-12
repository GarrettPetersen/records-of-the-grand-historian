#!/usr/bin/env node
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { buildPeopleExtractionPacket } from './build-people-extraction-packet.mjs';
import { DATA_DIR, REPO_ROOT, readJson } from './lib/people-content.mjs';
import { combinedDatePacket } from './lib/people-combined-curation-review.mjs';
import { validateDateAuditScope } from './lib/people-date-audit.mjs';
import { validateAppliedEditorialDecisions } from './lib/people-editorial-decisions.mjs';
import { composeHeldChronologyReview, heldChronologyPreflightHash, prepareHeldChronologyReview } from './lib/people-held-chronology.mjs';
import { gitIdentitySnapshot } from './lib/people-pinned-identity-source.mjs';
import { validateCompactPeopleExtraction } from './validate-people-extraction.mjs';

const { values, positionals } = parseArgs({ options: {
  book: { type: 'string' }, chapter: { type: 'string' }, revision: { type: 'string' },
  source: { type: 'string' }, extraction: { type: 'string' }, editorial: { type: 'string' },
  review: { type: 'string' }, capture: { type: 'string' }, author: { type: 'string', multiple: true },
  'occurrence-additions': { type: 'boolean' },
} });
const { book, chapter, revision, source, extraction, editorial, review, capture, author = [] } = values;
assert(!positionals.length && book && chapter && revision && source && extraction && editorial &&
  Boolean(review) === Boolean(capture) && (!review || author.length),
  'Usage: --book BOOK --chapter NNN --revision FULL_SHA --source JSON --extraction JSON --editorial JSON [--occurrence-additions] [--review JSON --capture JSON --author AGENT_ID ...]');
validateDateAuditScope(book, chapter);
const snapshot = gitIdentitySnapshot(REPO_ROOT, revision);
const scope = `${book}/${chapter}`;
const previousSource = snapshot.json(`data/${scope}.json`);
const previousExtraction = snapshot.json(`data/people/extractions/${scope}.json`);
const historicalReportBytes = snapshot.read(`data/people/date-audits/${scope}.json`);
const currentSource = readJson(source);
const currentExtraction = readJson(extraction);
const extractionPacket = buildPeopleExtractionPacket(book, chapter, { chapterData: currentSource });
const { normalized } = validateCompactPeopleExtraction(currentExtraction, extractionPacket, { strictAliasDispositions: true });
validateAppliedEditorialDecisions(readJson(editorial), normalized);

const reviewBytes = review ? fs.readFileSync(review) : null;
const references = [...JSON.parse(historicalReportBytes).references, ...(reviewBytes ? JSON.parse(reviewBytes).additionalReferences ?? [] : [])];
for (const reference of references.filter(row => row.kind === 'chapter')) {
  validateDateAuditScope(reference.book, reference.chapter);
  const file = `${reference.book}/${reference.chapter}.json`;
  assert.deepEqual(fs.readFileSync(path.join(DATA_DIR, file)), snapshot.read(`data/${file}`), `Host reference differs from pinned source: ${file}`);
}
const input = { previous: combinedDatePacket(book, chapter, previousSource, previousExtraction),
  current: combinedDatePacket(book, chapter, currentSource, currentExtraction),
  previousExtraction, currentExtraction, historicalReportBytes, englishEditorialRepair: true,
  englishOccurrenceAdditions: values['occurrence-additions'], authorAgentIds: author };
const result = reviewBytes ? composeHeldChronologyReview(input, reviewBytes, readJson(capture)) : prepareHeldChronologyReview(input);
const output = reviewBytes ? result : { ...result, preflightSha256: heldChronologyPreflightHash(result) };
console.log(JSON.stringify({ ...output, sourceRevision: snapshot.revision }, null, 2));
