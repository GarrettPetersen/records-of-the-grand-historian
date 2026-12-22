#!/usr/bin/env node

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { validateNewDateAuditReport } from './lib/people-date-audit.mjs';
import { extractionAuthorAgentIds } from './lib/people-extraction-authorship.mjs';

const utf8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
const digest = bytes => `sha256:${createHash('sha256').update(bytes).digest('hex')}`;
const decode = bytes => JSON.parse(utf8.decode(bytes));

// Expand explicit selections against the exact source page shown to the
// reviewer. This is a transport step before native validation and acceptance.
export function expandDateWitnessSelections(sourceBytes, reviewBytes) {
  const source = Buffer.from(sourceBytes);
  const { witnessSourceSha256, ...review } = decode(Buffer.from(reviewBytes));
  assert.equal(witnessSourceSha256, digest(source), 'Reviewer cited a different source page');
  return expandPageEvidence(decode(source), review);
}

function pageSourceUnits(page) {
  assert(Array.isArray(page.units) && page.units.length, 'Expected the displayed source units');
  const units = new Map();
  for (const row of page.units) {
    const [id, zh] = Array.isArray(row) ? row : [row.id, row.zh];
    assert(typeof id === 'string' && id && typeof zh === 'string' && zh.trim() && !units.has(id),
      'Source page has a missing or duplicate unit');
    units.set(id, zh);
  }
  return units;
}

function expandPageEvidence(page, review) {
  const units = pageSourceUnits(page);
  for (const collection of ['itemChecks', 'personChecks']) {
    assert(Array.isArray(review[collection]), `Missing ${collection}`);
    for (const row of review[collection]) {
      assert(Array.isArray(row.evidence) && row.evidence.length, `Missing evidence for ${row.id}`);
      row.evidence = row.evidence.map(citation => {
        const { unit } = citation;
        const zh = units.get(unit);
        assert(zh, `Unit ${unit} for ${row.id} was not shown to the reviewer`);
        if (citation.visibleUnit === true) {
          assert.deepEqual(Object.keys(citation).sort(), ['unit', 'visibleUnit'], `Ambiguous full-unit selection for ${row.id}`);
          return { unit, quote: zh };
        }
        assert.deepEqual(Object.keys(citation).sort(), ['quote', 'unit'], `Invalid witness selection for ${row.id}`);
        assert(typeof citation.quote === 'string' && citation.quote.trim() && zh.includes(citation.quote),
          `Quotation for ${row.id} is not in its displayed Chinese source unit`);
        return citation;
      });
    }
  }
  return review;
}

// The coordinator supplies exact provider captures with the actor and run IDs
// verified separately. This assembles evidence without creating a judgment.
export function assembleDateReviewPages(packet, finalReview, captures, authorAgentIds) {
  const { reviewer, sourceHash, extractionHash, book, chapter } = finalReview;
  assert(typeof reviewer?.agentId === 'string' && reviewer.agentId.trim(), 'Missing final reviewer actor');
  assert(Array.isArray(authorAgentIds) && authorAgentIds.length &&
    authorAgentIds.every(id => typeof id === 'string' && id.trim() === id && id),
    'Declare the chapter owner and other authors');
  const authors = new Set([...authorAgentIds, ...extractionAuthorAgentIds({ run: packet.extractor })]);
  assert(!authors.has(reviewer.agentId), 'Review actor also authored the candidate');
  assert.deepEqual([book, chapter, sourceHash, extractionHash],
    [packet.book, packet.chapter, packet.sourceHash, packet.extractionHash], 'Stale final review');
  const report = { ...finalReview, reviewedUnits: [], itemChecks: [], personChecks: [], findings: [] };
  for (const key of ['reviewedUnits', 'itemChecks', 'personChecks', 'findings']) {
    assert(!Object.hasOwn(finalReview, key), `${key} must come from captured pages`);
  }
  const expectedUnits = new Map(packet.units.map(({ id, zh }) => [id, zh]));
  const covered = new Set();
  const runs = new Set();
  assert(Array.isArray(captures) && captures.length, 'Missing reviewer page captures');
  for (const capture of captures) {
    const { reviewerAgentId, runId, pageBytes, reviewBytes, pageSha256, rawSha256 } = capture;
    assert.equal(reviewerAgentId, reviewer.agentId, 'Pages must use the same independent reviewer');
    assert(typeof runId === 'string' && runId.trim() && !runs.has(runId), 'Missing or repeated provider run');
    runs.add(runId);
    assert.equal(digest(pageBytes), pageSha256, 'Displayed page bytes changed');
    assert.equal(digest(reviewBytes), rawSha256, 'Raw reviewer return changed');
    const page = decode(pageBytes);
    const review = decode(reviewBytes);
    const scope = `${book}/${chapter}`;
    assert.deepEqual([page.scope, page.sourceHash, page.extractionHash], [scope, sourceHash, extractionHash],
      'Page binds another candidate');
    assert.equal(typeof page.challenge, 'string');
    assert(page.challenge.trim(), 'Missing sealed page challenge');
    assert.deepEqual([review.scope, review.page, review.challenge, review.packetHash],
      [scope, page.page, page.challenge, pageSha256], 'Reviewer returned another page');
    const displayed = pageSourceUnits(page);
    assert(Array.isArray(review.reviewedChineseUnits) && review.reviewedChineseUnits.length === displayed.size,
      'Missing or repeated reviewed unit');
    assert.deepEqual(new Set(review.reviewedChineseUnits), new Set(displayed.keys()), 'Incomplete or foreign page coverage');
    for (const [id, zh] of displayed) {
      assert(!covered.has(id), `Repeated unit ${id} across pages`);
      assert.equal(zh, expectedUnits.get(id), `Stale Chinese source for ${id}`);
      covered.add(id);
    }
    const expanded = expandPageEvidence(page, review);
    assert(Array.isArray(expanded.dateFindings), 'Missing page findings array');
    report.reviewedUnits.push(...expanded.reviewedChineseUnits);
    report.itemChecks.push(...expanded.itemChecks);
    report.personChecks.push(...expanded.personChecks);
    report.findings.push(...expanded.dateFindings);
  }
  assert.equal(covered.size, expectedUnits.size, 'Missing reviewed Chinese units across pages');
  return validateNewDateAuditReport(report, packet);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (process.argv[2] === '--pages') {
    const [packetPath, manifestPath, ...extra] = process.argv.slice(3);
    assert(packetPath && manifestPath && !extra.length,
      'Usage: node scripts/expand-people-date-witness-selections.mjs --pages DATE_PACKET.json CAPTURE_MANIFEST.json');
    const { finalReview, captures, authorAgentIds } = decode(readFileSync(manifestPath));
    const base = dirname(resolve(manifestPath));
    const pages = captures.map(({ pageFile, reviewFile, ...binding }) => ({
      ...binding, pageBytes: readFileSync(resolve(base, pageFile)), reviewBytes: readFileSync(resolve(base, reviewFile)),
    }));
    const report = assembleDateReviewPages(decode(readFileSync(packetPath)), finalReview, pages, authorAgentIds);
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  } else {
    const [source, review, ...extra] = process.argv.slice(2);
    assert(source && review && !extra.length,
      'Usage: node scripts/expand-people-date-witness-selections.mjs DISPLAYED_PAGE.json RAW_REVIEW.json');
    const expanded = expandDateWitnessSelections(readFileSync(source), readFileSync(review));
    process.stdout.write(`${JSON.stringify(expanded, null, 2)}\n`);
  }
}
