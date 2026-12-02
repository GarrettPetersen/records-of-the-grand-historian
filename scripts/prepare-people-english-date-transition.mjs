#!/usr/bin/env node
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { pathToFileURL } from 'node:url';
import { contentUnits, readJson, sha256 } from './lib/people-content.mjs';
import { applyTranslationRepairs } from './lib/people-translation-repairs.mjs';
import { combinedDatePacket } from './lib/people-combined-curation-review.mjs';
import { dateAuditReferencesCurrent, validateDateAuditReport } from './lib/people-date-audit.mjs';
import { extractionAuthorAgentIds } from './lib/people-extraction-authorship.mjs';

export function serializeEnglishDateTransition(document) {
  return JSON.stringify(document, null, 2) + '\n';
}

// Scope the independent review of a materialized English repair. The former
// audit keeps its original pins. This preflight never records a new approval.
export function prepareEnglishDateTransition({
  book, chapter, beforeSource, beforeExtraction, beforeReportBytes, source, candidate, repairs,
}) {
  const previous = combinedDatePacket(book, chapter, beforeSource, beforeExtraction);
  const historical = JSON.parse(beforeReportBytes);
  validateDateAuditReport(historical, previous);
  assert.equal(historical.status, 'audited', 'An approved prior chronology report is required');
  assert(dateAuditReferencesCurrent(historical), 'Prior chronology references changed');
  assert(Array.isArray(repairs) && repairs.length, 'Exact proposed English repairs are required');
  const units = new Map(contentUnits(beforeSource).map(unit => [unit.id, unit]));
  const exactRepairs = repairs.map((repair, index) => {
    assert.equal(repair.book, book, 'Repair is outside the target book');
    assert.equal(repair.chapter, chapter, 'Repair is outside the target chapter');
    assert(['idiomatic', 'literal'].includes(repair.field), 'Repair must target an English field');
    const unit = units.get(repair.unitId);
    assert(unit, 'Repair references an unknown source unit');
    const key = repair.field === 'idiomatic' ? 'en' : 'literal';
    assert.equal(repair.before, unit[key], 'Repair before-value does not match the current English field');
    assert(typeof repair.after === 'string' && repair.after.trim() && repair.after !== repair.before,
      'Repair must supply a changed, nonempty English field');
    const { id, kind, blockIndex, collection, itemIndex } = unit;
    return { ...repair, id: 'transition-' + index, status: 'proposed', unit: { id, kind, blockIndex, collection, itemIndex } };
  });
  const applied = applyTranslationRepairs(beforeSource, exactRepairs);
  assert.deepEqual(source, applied.chapter, 'The materialized source must replay from the exact English repairs');
  const after = combinedDatePacket(book, chapter, source, candidate);
  assert.notEqual(previous.sourceHash, after.sourceHash, 'No English source change found');
  assert.deepEqual(candidate.run, beforeExtraction.run, 'Original extraction provenance changed');
  for (const field of ['items', 'people']) {
    assert.deepEqual(after[field], previous[field], 'Chronology dependency changed: ' + field);
  }
  // Compact serialization can reorder surface rows without moving a person to
  // another source unit. Compare membership independently of that row order.
  const sortedUnitPeople = packet => Object.fromEntries(Object.entries(packet.unitPeople)
    .map(([id, people]) => [id, [...people].sort()]));
  assert.deepEqual(sortedUnitPeople(after), sortedUnitPeople(previous), 'Chronology dependency changed: unitPeople');
  const targetUnits = after.units.filter(unit => applied.changedUnits.has(unit.id));
  const previousUnits = new Map(previous.units.map(unit => [unit.id, unit]));
  const affectedPeople = new Set(targetUnits.flatMap(unit => after.unitPeople[unit.id]));
  const touchesChangedUnit = check => check.evidence.some(citation => applied.changedUnits.has(citation.unit));
  const affectedItems = new Set(after.items.filter(item => affectedPeople.has(item.personId) ||
    item.evidence.some(id => applied.changedUnits.has(id))).map(item => item.id));
  const itemChecks = historical.itemChecks.filter(check => affectedItems.has(check.id) || touchesChangedUnit(check));
  const personChecks = historical.personChecks.filter(check => affectedPeople.has(check.id) || touchesChangedUnit(check));
  return {
    schemaVersion: 1, kind: 'english-only-date-transition-preflight', scope: { book, chapter },
    historicalReportSha256: sha256(beforeReportBytes),
    prior: { sourceHash: previous.sourceHash, extractionHash: previous.extractionHash, reviewer: historical.reviewer },
    candidate: { sourceHash: after.sourceHash, extractionHash: after.extractionHash },
    preserved: { chineseUnits: after.units.length, dateItems: after.items.length, people: after.people.length },
    editedUnits: targetUnits.map(({ id, zh, en, literal }) => {
      const prior = previousUnits.get(id);
      return { id, zh, before: { idiomatic: prior.en, literal: prior.literal }, after: { idiomatic: en, literal } };
    }),
    checkItemIds: itemChecks.map(check => check.id),
    checkPersonIds: personChecks.map(check => check.id),
    focusedChecks: { itemChecks, personChecks },
    needsIndependentReview: true, grantsDateApproval: false,
  };
}

// Construct staged native output only from an actual captured independent
// review of the exact preflight. Callers still run normal publication gates.
export function composeEnglishDateTransition(input, reviewBytes, capture) {
  const preflight = prepareEnglishDateTransition(input);
  const preflightHash = sha256(serializeEnglishDateTransition(preflight));
  const reviewSha256 = sha256(reviewBytes);
  const review = JSON.parse(reviewBytes);
  const historical = JSON.parse(input.beforeReportBytes);
  assert.equal(capture?.kind, 'captured-independent-english-date-transition');
  assert.equal(capture.schemaVersion, 1);
  assert.equal(capture.preflightHash, preflightHash);
  assert.equal(capture.reviewSha256, reviewSha256);
  for (const key of ['agentId', 'runId', 'reviewerName']) {
    assert(typeof capture[key] === 'string' && capture[key].trim(), 'Missing actual review capture ' + key);
  }
  assert(Date.parse(capture.recordedAt) > Date.parse(historical.reviewedAt), 'Newer independent review capture required');
  assert(Array.isArray(input.authorAgentIds) && input.authorAgentIds.length &&
    input.authorAgentIds.every(id => typeof id === 'string' && id.trim()), 'Exact curation author identities are required');
  const authors = new Set([...input.authorAgentIds, ...extractionAuthorAgentIds(input.beforeExtraction),
    ...extractionAuthorAgentIds(input.candidate)]);
  assert(!authors.has(capture.agentId), 'The focused reviewer must be independent of all authors');
  assert.equal(review.kind, 'english-only-date-transition-review');
  assert.equal(review.schemaVersion, 1);
  assert.equal(review.preflightHash, preflightHash);
  assert.equal(review.verdict, 'approved');
  assert.equal(review.retainUnchangedChecks, true);
  assert([review.reviewedUnitIds, review.reviewedItemIds, review.reviewedPersonIds].every(Array.isArray),
    'Focused review must explicitly list reviewed units, date items and people');
  const priorUnits = new Set(historical.reviewedUnits);
  const reviewedUnits = new Set(review.reviewedUnitIds);
  assert(reviewedUnits.size === review.reviewedUnitIds.length &&
    [...reviewedUnits].every(id => priorUnits.has(id)) &&
    preflight.editedUnits.every(unit => reviewedUnits.has(unit.id)),
    'Focused review must cover every edited unit. Contextual units must be within the original approved chapter.');
  assert.deepEqual([...review.reviewedItemIds].sort(), [...preflight.checkItemIds].sort());
  assert.deepEqual([...review.reviewedPersonIds].sort(), [...preflight.checkPersonIds].sort());
  const packet = combinedDatePacket(input.book, input.chapter, input.source, input.candidate);
  const report = {
    ...historical, sourceHash: packet.sourceHash, extractionHash: packet.extractionHash,
    reviewer: { name: capture.reviewerName, agentId: capture.agentId, independentOfExtractor: true },
    reviewedAt: capture.recordedAt, summary: review.summary,
  };
  validateDateAuditReport(report, packet);
  return { schemaVersion: 1, kind: 'staged-english-only-date-transition', report,
    receipt: { preflightHash, reviewSha256, historicalReportSha256: preflight.historicalReportSha256,
      reviewerAgentId: capture.agentId, runId: capture.runId, reportHash: sha256(serializeEnglishDateTransition(report)), canonicalWrites: 0 } };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [input, output, review, capture, ...extra] = process.argv.slice(2);
  assert(input && output && Boolean(review) === Boolean(capture) && !extra.length,
    'Usage: prepare-people-english-date-transition.mjs SPEC.json NEW_OUTPUT.json [REVIEW.json CAPTURE.json]');
  const spec = readJson(input);
  const keys = ['beforeSource', 'beforeExtraction', 'source', 'candidate', 'repairs'];
  const loaded = Object.fromEntries(keys.map(key => [key, readJson(spec[key])]));
  const artifacts = { ...spec, ...loaded, beforeReportBytes: fs.readFileSync(spec.beforeReport) };
  const result = review ? composeEnglishDateTransition(artifacts, fs.readFileSync(review), readJson(capture)) : prepareEnglishDateTransition(artifacts);
  fs.writeFileSync(output, serializeEnglishDateTransition(result), { flag: 'wx' });
}
