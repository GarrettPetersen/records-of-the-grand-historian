#!/usr/bin/env node
import fs from 'node:fs';
import { parseArgs } from 'node:util';
import { REPO_ROOT, sha256 } from './lib/people-content.mjs';
import { composeRetrospectiveDateAuditContinuation, prepareRetrospectiveDateAuditContinuation,
  inspectRetrospectiveRetainedWitnesses, reserveFreshRetrospectiveDateReviewer, validateDateAuditScope } from './lib/people-date-audit.mjs';
import { gitIdentitySnapshot } from './lib/people-pinned-identity-source.mjs';

// First seal the preflight. Then pass the exact independent review bytes and a
// coordinator-authored capture from its observed agent and run. The capture
// records schemaVersion, kind, preflightHash, reviewSha256, agentId, runId,
// reviewerName, and recordedAt. The review records schemaVersion, kind,
// preflightHash, verdict, retainUnchangedChecks, summary, and the fresh itemChecks.
// A successful composition stages a native report for the coordinator to record.
// If an earlier chunk lacks its agent ID, write --reserve-fresh-review before
// calling Agent.create. The coordinator observes that new agent creation and
// records freshAgentCreation with provider, method, agentId, observedAt, and
// reservationSha256. Pass the original --reservation file with the review.
const { values, positionals } = parseArgs({ options: {
  book: { type: 'string' }, chapter: { type: 'string' },
  'historical-revision': { type: 'string' }, 'source-revision': { type: 'string' }, out: { type: 'string' },
  'review': { type: 'string' }, 'capture': { type: 'string' },
  'screen-retained-witnesses': { type: 'boolean' },
  'reserve-fresh-review': { type: 'boolean' }, 'reservation': { type: 'string' },
} });
const { book, chapter, out, review, capture, reservation } = values;
const reserve = values['reserve-fresh-review'];
const screen = values['screen-retained-witnesses'];
if (positionals.length || !book || !chapter || !values['historical-revision'] || !values['source-revision'] ||
    Boolean(review) !== Boolean(capture) || (review && !out) || (reserve && (!out || review || screen)) || (screen && review) || (reservation && !review)) {
  throw new Error('Usage: --book BOOK --chapter NNN --historical-revision SHA --source-revision SHA [--out NEW_FILE] [--screen-retained-witnesses | --reserve-fresh-review | --review CAPTURED_BYTES --capture HOST_CAPTURE_JSON [--reservation SEALED_FILE]]');
}
validateDateAuditScope(book, chapter);
const historical = gitIdentitySnapshot(REPO_ROOT, values['historical-revision']);
const current = gitIdentitySnapshot(REPO_ROOT, values['source-revision']);
const extractionFile = `data/people/extractions/${book}/${chapter}.json`;
const input = { book, chapter,
  source: current.json(`data/${book}/${chapter}.json`),
  historicalExtraction: historical.json(extractionFile), currentExtraction: current.json(extractionFile),
  historicalReportBytes: current.read(`data/people/date-audits/${book}/${chapter}.json`),
  loadReferenceChapter: (otherBook, otherChapter) => current.json(`data/${otherBook}/${otherChapter}.json`),
};
let result;
if (review) {
  result = composeRetrospectiveDateAuditContinuation(input, fs.readFileSync(review), JSON.parse(fs.readFileSync(capture)),
    reservation ? fs.readFileSync(reservation) : null);
} else if (screen) {
  result = inspectRetrospectiveRetainedWitnesses(input);
} else if (reserve) {
  result = reserveFreshRetrospectiveDateReviewer(input);
} else {
  const preflight = prepareRetrospectiveDateAuditContinuation(input);
  result = { ...preflight, preflightHash: sha256(JSON.stringify(preflight)) };
}
const receipt = { ...result, historicalRevision: historical.revision, sourceRevision: current.revision };
const body = JSON.stringify(receipt, null, 2) + '\n';
if (out) fs.writeFileSync(out, body, { flag: 'wx', mode: 0o600 });
else process.stdout.write(body);
