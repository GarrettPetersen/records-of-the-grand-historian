import assert from 'node:assert/strict';
import { isDeepStrictEqual } from 'node:util';
import { exactSpanAt, sha256 } from './people-content.mjs';
import {
  dateAuditItems, dateAuditReferencesCurrent, validateDateAuditReport, validateNewDateAuditReport,
} from './people-date-audit.mjs';
import { extractionAuthorAgentIds } from './people-extraction-authorship.mjs';

const encode = value => JSON.stringify(value, null, 2) + '\n';
const byId = rows => new Map(rows.map(row => [row.id, row]));
const same = isDeepStrictEqual;
const sorted = values => [...values].sort();

function mentionsByUnit(packet, extraction) {
  assert.equal(sha256(JSON.stringify(extraction)), packet.extractionHash, 'Extraction differs from the date packet');
  assert.equal(extraction.schemaVersion, 2, 'Held chronology composition requires compact mention occurrences');
  const indexed = new Map();
  const listedPeople = new Map(packet.units.map(({ id }) => [id, new Set()]));
  for (const [person, kind, language, text, units] of extraction.surfaces) {
    for (const [unit, occurrences] of units) {
      assert(listedPeople.has(unit), 'Mention points outside the chapter');
      listedPeople.get(unit).add(person);
      if (!indexed.has(unit)) indexed.set(unit, []);
      indexed.get(unit).push(JSON.stringify([person, kind, language, text, sorted(occurrences)]));
    }
  }
  for (const [unit, people] of listedPeople) {
    assert.deepEqual(sorted(people), sorted(packet.unitPeople[unit] ?? []), 'Date packet mention inventory differs');
  }
  return indexed;
}


function occurrenceInventory(packet, extraction) {
  const units = byId(packet.units);
  const occurrences = new Set();
  for (const [person, kind, language, label, groups] of extraction.surfaces) {
    assert(['zh', 'en'].includes(language), 'Occurrence has unsupported language');
    for (const [unitId, positions] of groups) {
      const unit = units.get(unitId);
      assert(unit, 'Mention points outside the chapter');
      for (const position of positions) {
        const key = JSON.stringify([person, kind, language, label, unitId, position]);
        assert(!occurrences.has(key), 'Duplicate mention occurrence');
        exactSpanAt(unit[language], label, position);
        occurrences.add(key);
      }
    }
  }
  return occurrences;
}

function assertMentionOccurrenceTransition(previous, current, before, after) {
  assert.deepEqual(current.units, previous.units, 'Mention-only composition requires exact source units');
  assert.equal(sha256(JSON.stringify(previous.units)), previous.sourceHash, 'Source units differ from their seal');
  assert.equal(current.sourceHash, previous.sourceHash);
  const { surfaces: beforeSurfaces, ...original } = before;
  const { surfaces: afterSurfaces, ...candidate } = after;
  assert.deepEqual(candidate, original, 'Only compact mention surfaces may change');
  const native = dateAuditItems(before);
  for (const key of ['items', 'people']) {
    assert.deepEqual(previous[key], native[key], 'Historical date packet differs from its extraction');
    assert.deepEqual(current[key], native[key], 'Current chronology dependency changed: ' + key);
  }
  assert.deepEqual(current.unitPeople, previous.unitPeople, 'Unit-to-person membership changed');
  const priorMentions = occurrenceInventory(previous, { surfaces: beforeSurfaces });
  const actualMentions = occurrenceInventory(current, { surfaces: afterSurfaces });
  assert(actualMentions.size > priorMentions.size && [...priorMentions].every(key => actualMentions.has(key)),
    'Mention-only composition requires occurrence additions with every prior occurrence retained');
}

function scopedChecks(previous, current, checks, changedUnits, affectedPeople) {
  const old = byId(previous);
  const report = byId(checks);
  const output = { retained: [], review: [], retired: [] };
  const currentIds = new Set(current.map(row => row.id));
  for (const row of current) {
    const check = report.get(row.id);
    const affected = affectedPeople.has(row.personId ?? row.id) ||
      [...(row.evidence ?? []), ...(check?.evidence ?? []).map(ref => ref.unit)].some(id => changedUnits.has(id));
    output[check?.verdict === 'supported' && same(old.get(row.id), row) && !affected ? 'retained' : 'review'].push(row.id);
  }
  for (const row of previous) {
    if (!currentIds.has(row.id)) output.retired.push(row.id);
  }
  return output;
}

function compositeReviewerIds(reviewer) {
  const workers = reviewer.workers;
  assert(Array.isArray(workers) && workers.length > 1 && workers.every(worker =>
    typeof worker?.agentId === 'string' && worker.agentId && worker.agentId.trim() === worker.agentId &&
    typeof worker.name === 'string' && worker.name.trim() && worker.independentOfExtractor === true &&
    (worker.actualAgentId === undefined || worker.actualAgentId === worker.agentId)),
  'Identified independent workers are required for a composite chronology report');
  const ids = workers.map(worker => worker.agentId);
  assert.equal(new Set(ids).size, ids.length, 'Duplicate historical chronology reviewer identities');
  return sorted(ids);
}

export function prepareHeldChronologyReview({
  previous, current, previousExtraction, currentExtraction, historicalReportBytes, dataDir,
}) {
  const historical = JSON.parse(historicalReportBytes);
  const isOccurrenceOnly = historical.status === 'audited';
  let historicalReviewerAgentIds;
  if (isOccurrenceOnly) {
    validateNewDateAuditReport(historical, previous);
    assertMentionOccurrenceTransition(previous, current, previousExtraction, currentExtraction);
  } else {
    validateDateAuditReport(historical, previous);
    assert.equal(historical.status, 'needs-revision', 'A retained and reviewed chronology draft is required');
    if (historical.reviewer.agentId === undefined) {
      historicalReviewerAgentIds = compositeReviewerIds(historical.reviewer);
      const originalAuthors = new Set(extractionAuthorAgentIds(previousExtraction));
      assert(historicalReviewerAgentIds.every(id => !originalAuthors.has(id)),
        'A historical chronology reviewer matches the original extraction author');
    } else {
      assert(typeof historical.reviewer.agentId === 'string' && historical.reviewer.agentId.trim(),
        'An identified retained independent reviewer is required');
    }
  }
  assert(dateAuditReferencesCurrent(historical, { dataDir }), 'Historical chronology references changed');
  assert.equal(current.book, previous.book);
  assert.equal(current.chapter, previous.chapter);
  assert.deepEqual(current.units.map(({ id, zh }) => [id, zh]), previous.units.map(({ id, zh }) => [id, zh]),
    'Focused preservation requires the exact Chinese chapter and unit inventory');
  assert(!same([previous.sourceHash, previous.extractionHash], [current.sourceHash, current.extractionHash]),
    'Current chronology inputs did not change');

  const previousUnits = byId(previous.units);
  const previousMentions = mentionsByUnit(previous, previousExtraction);
  const currentMentions = mentionsByUnit(current, currentExtraction);
  const changedUnits = new Set(current.units.filter(row =>
    !same(previousUnits.get(row.id), row) ||
    !same(sorted(previousMentions.get(row.id) ?? []), sorted(currentMentions.get(row.id) ?? []))).map(row => row.id));
  const affectedPeople = new Set([...changedUnits].flatMap(id =>
    [...(previous.unitPeople[id] ?? []), ...(current.unitPeople[id] ?? [])]));
  const previousPeople = byId(previous.people);
  for (const person of current.people) {
    if (!same(previousPeople.get(person.id), person)) affectedPeople.add(person.id);
  }

  const items = scopedChecks(previous.items, current.items, historical.itemChecks, changedUnits, affectedPeople);
  const people = scopedChecks(previous.people, current.people, historical.personChecks, changedUnits, affectedPeople);
  if (isOccurrenceOnly || historicalReviewerAgentIds) {
    const itemIds = new Set(items.review);
    const personIds = new Set(people.review);
    for (const item of current.items.filter(row => itemIds.has(row.id))) {
      for (const unit of item.evidence) changedUnits.add(unit);
    }
    const focusedChecks = [...historical.itemChecks.filter(row => itemIds.has(row.id)),
      ...historical.personChecks.filter(row => personIds.has(row.id))];
    for (const check of focusedChecks) {
      for (const { unit } of check.evidence) changedUnits.add(unit);
    }
  }
  const reviewedUnits = new Set(historical.reviewedUnits);
  return {
    schemaVersion: 1,
    kind: isOccurrenceOnly ? 'mention-occurrence-chronology-review-preflight' : 'held-chronology-review-preflight',
    scope: { book: current.book, chapter: current.chapter },
    historicalReportSha256: sha256(historicalReportBytes), retainedReviewerAgentId: historical.reviewer.agentId ?? null,
    ...(historicalReviewerAgentIds && { historicalReviewerAgentIds }),
    historical: { sourceHash: previous.sourceHash, extractionHash: previous.extractionHash },
    candidate: { sourceHash: current.sourceHash, extractionHash: current.extractionHash },
    unitsToReview: current.units.filter(row => changedUnits.has(row.id) || !reviewedUnits.has(row.id)).map(row => row.id),
    items, people,
    grantsDateApproval: false,
  };
}

function mergeChecks(scope, original, reviewed, current) {
  assert(Array.isArray(reviewed), 'Focused independent check rows are required');
  assert.deepEqual(sorted(reviewed.map(row => row.id)), sorted(scope.review), 'Changed chronology scope is incomplete or expanded');
  const prior = byId(original);
  const fresh = byId(reviewed);
  const retained = new Set(scope.retained);
  return current.map(row => retained.has(row.id) ? prior.get(row.id) : fresh.get(row.id));
}

export const heldChronologyPreflightHash = preflight => sha256(encode(preflight));

export function composeHeldChronologyReview(input, reviewBytes, capture) {
  const preflight = prepareHeldChronologyReview(input);
  const historical = JSON.parse(input.historicalReportBytes);
  const reviewSha256 = sha256(reviewBytes);
  const review = JSON.parse(reviewBytes);
  const isOccurrenceOnly = historical.status === 'audited';
  assert.equal(capture?.kind, isOccurrenceOnly
    ? 'verified-mention-occurrence-chronology-review-capture' : 'verified-held-chronology-review-capture');
  assert.equal(capture.reviewSha256, reviewSha256);
  const composite = preflight.historicalReviewerAgentIds !== undefined;
  if (isOccurrenceOnly || composite) {
    assert(typeof capture.agentId === 'string' && capture.agentId.trim(), 'An actual independent reviewer ID is required');
    assert(typeof capture.reviewerName === 'string' && capture.reviewerName.trim(), 'An actual independent reviewer name is required');
  } else {
    assert.equal(capture.agentId, preflight.retainedReviewerAgentId);
  }
  assert(typeof capture.runId === 'string' && capture.runId && capture.runId !== historical.reviewer.runId,
    'A new exact retained reviewer run is required');
  if (composite) {
    assert.equal(capture.agentId, capture.agentId.trim(), 'An exact independent reviewer ID is required');
    assert(historical.reviewer.workers.every(worker => worker.runId !== capture.runId),
      'A new run must differ from every historical composite reviewer run');
  }
  assert(Date.parse(capture.recordedAt) > Date.parse(historical.reviewedAt), 'Current reviewer return is not newer than the hold');
  assert(Array.isArray(input.authorAgentIds) && input.authorAgentIds.length &&
    input.authorAgentIds.every(id => typeof id === 'string' && id.trim()), 'Exact curation author identities are required');
  const authors = new Set([...input.authorAgentIds, ...extractionAuthorAgentIds(input.previousExtraction),
    ...extractionAuthorAgentIds(input.currentExtraction)]);
  assert(!authors.has(capture.agentId), 'The retained reviewer must be independent of all candidate authors');
  assert.equal(review.kind, isOccurrenceOnly
    ? 'mention-occurrence-chronology-independent-review' : 'held-chronology-independent-review');
  assert.equal(review.schemaVersion, 1);
  assert.equal(review.preflightSha256, heldChronologyPreflightHash(preflight));
  assert.equal(review.verdict, 'approved');
  assert.equal(review.reaffirmUnchangedSupportedChecks, true);
  assert(review.additionalReferences === undefined || Array.isArray(review.additionalReferences),
    'Additional references must be explicit rows');
  assert.deepEqual(sorted(review.reviewedUnitIds), sorted(preflight.unitsToReview), 'Independent source review scope differs');
  assert.deepEqual(sorted(review.retiredItemIds), sorted(preflight.items.retired), 'Retired item checks not accounted for');
  assert.deepEqual(sorted(review.retiredPersonIds), sorted(preflight.people.retired), 'Retired person checks not accounted for');

  const current = input.current;
  const report = {
    ...historical,
    status: 'audited', reviewedAt: capture.recordedAt,
    reviewer: isOccurrenceOnly
      ? { name: capture.reviewerName, agentId: capture.agentId, runId: capture.runId, independentOfExtractor: true }
      : { ...historical.reviewer, ...(composite && { name: capture.reviewerName }),
        agentId: capture.agentId, runId: capture.runId },
    sourceHash: current.sourceHash, extractionHash: current.extractionHash,
    reviewedUnits: current.units.map(row => row.id), summary: review.summary,
    itemChecks: mergeChecks(preflight.items, historical.itemChecks, review.itemChecks, current.items),
    personChecks: mergeChecks(preflight.people, historical.personChecks, review.personChecks, current.people),
    findings: [], references: [...historical.references, ...(review.additionalReferences ?? [])],
  };
  validateNewDateAuditReport(report, current);
  assert(dateAuditReferencesCurrent(report, { dataDir: input.dataDir }), 'Current chronology reference differs from its witness');
  return { report, receipt: {
    kind: isOccurrenceOnly ? 'staged-mention-occurrence-chronology-composition' : 'staged-held-chronology-composition',
    preflightSha256: review.preflightSha256,
    historicalReportSha256: preflight.historicalReportSha256, reviewSha256,
    reviewerAgentId: capture.agentId, reviewerRunId: capture.runId, reportSha256: sha256(encode(report)),
    publicationApproval: false,
  } };
}
