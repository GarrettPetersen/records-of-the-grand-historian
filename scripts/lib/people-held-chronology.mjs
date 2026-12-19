import assert from 'node:assert/strict';
import { isDeepStrictEqual } from 'node:util';
import { exactSpanAt, sha256 } from './people-content.mjs';
import {
  dateAuditItems, dateAuditReferencesCurrent, inspectDateAuditRecoveryScope, validateDateAuditReport, validateNewDateAuditReport,
} from './people-date-audit.mjs';
import { applyDateRepairProposal } from './people-date-workflow.mjs';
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

function assertExactEnglishRepairs(previous, current, beforeInput, afterInput, priorRepairs, currentRepairs) {
  const { chapterFingerprint: oldFingerprint, unitDigests: oldDigests, ...originalInput } = beforeInput;
  const { chapterFingerprint: newFingerprint, unitDigests: newDigests, ...candidateInput } = afterInput;
  assert.deepEqual(candidateInput, originalInput, 'Extraction scanner or source coverage changed');
  assert(Array.isArray(priorRepairs) && Array.isArray(currentRepairs) && currentRepairs.length > priorRepairs.length,
    'English-only chronology composition requires appended editorial repairs');
  assert.deepEqual(currentRepairs.slice(0, priorRepairs.length), priorRepairs, 'Existing editorial repair accounting changed');
  const expected = structuredClone(previous.units);
  const byUnit = byId(expected);
  for (const [id, field, from, to, , , status] of currentRepairs.slice(priorRepairs.length)) {
    const unit = byUnit.get(id);
    assert(unit && ['literal', 'idiomatic'].includes(field) && status === 'applied' &&
      typeof to === 'string' && to.trim() && from !== to, 'Expected an exact applied English text repair');
    const key = field === 'idiomatic' ? 'en' : 'literal';
    assert.equal(unit[key], from, `English repair does not match the prior source at ${id}`);
    unit[key] = to;
  }
  assert.deepEqual(current.units, expected, 'Candidate source differs from the exact applied English repairs');
  return new Set(currentRepairs.slice(priorRepairs.length).map(([id]) => id));
}

function assertEnglishEditorialTransition(previous, current, before, after) {
  assert.equal(before.schemaVersion, 2, 'English-only chronology composition requires compact extraction');
  const { input: beforeInput, translationRepairs: priorRepairs, ...original } = before;
  const { input: afterInput, translationRepairs: currentRepairs, ...candidate } = after;
  assert.deepEqual(candidate, original, 'English-only chronology composition preserves every claim, person and compact occurrence');
  assertExactEnglishRepairs(previous, current, beforeInput, afterInput, priorRepairs, currentRepairs);
  for (const packet of [previous, current]) {
    assert.equal(packet.sourceHash, sha256(JSON.stringify(packet.units)), 'Source units differ from their seal');
    assert.deepEqual({ items: packet.items, people: packet.people }, dateAuditItems(before),
      'Chronology packet differs from the unchanged extraction claims');
  }
  assert.deepEqual(current.unitPeople, previous.unitPeople, 'Unit-to-person membership changed');
  assert.deepEqual(occurrenceInventory(previous, before), occurrenceInventory(current, after),
    'An English correction changed a compact occurrence');
}

function scopedChecks(previous, current, checks, changedUnits, affectedPeople, previousIds = new Map(), weakChecks = new Set()) {
  const old = byId(previous);
  const report = byId(checks);
  const output = { retained: [], review: [], retired: [] };
  const currentIds = new Set(current.map(row => previousIds.get(row.id) ?? row.id));
  const withoutOrdinal = ({ id, claimIndex, ...row }) => row;
  for (const row of current) {
    const previousId = previousIds.get(row.id) ?? row.id;
    const before = old.get(previousId);
    const check = report.get(previousId);
    const affected = weakChecks.has(previousId) || affectedPeople.has(row.personId ?? row.id) ||
      [...(row.evidence ?? []), ...(check?.evidence ?? []).map(ref => ref.unit)].some(id => changedUnits.has(id));
    const unchanged = before && (previousIds.has(row.id) ? same(withoutOrdinal(before), withoutOrdinal(row)) : same(before, row));
    output[check?.verdict === 'supported' && unchanged && !affected ? 'retained' : 'review'].push(row.id);
  }
  for (const row of previous) {
    if (!currentIds.has(row.id)) output.retired.push(row.id);
  }
  return output;
}

// This continuation withdraws a spurious person whose only evidence is in the
// independently reviewed English repair. All surviving graph and date rows
// must be reproduced by the exact withdrawal. The reviewer still judges it.
function replaySourcePersonWithdrawal(previous, current, before, after, withdrawal) {
  assert.deepEqual(Object.keys(withdrawal).sort(), ['afterExtractionHash', 'beforeExtractionHash', 'personId', 'scope']);
  assert.deepEqual(withdrawal.scope, { book: before.book, chapter: before.chapter });
  assert.equal(withdrawal.beforeExtractionHash, previous.extractionHash);
  assert.equal(withdrawal.afterExtractionHash, current.extractionHash);
  assert.equal(before.schemaVersion, 2, 'Person withdrawal requires a compact extraction');
  const { personId } = withdrawal;
  const originalPerson = before.people.find(row => row[0] === personId);
  assert(originalPerson, 'Withdrawn person is absent from the historical extraction');
  const modifiedUnits = assertExactEnglishRepairs(previous, current, before.input, after.input,
    before.translationRepairs, after.translationRepairs);
  const candidate = structuredClone(before);
  candidate.input = after.input;
  candidate.translationRepairs = after.translationRepairs;
  const subjects = new Set([personId]);
  const withdraw = (unitIds) => {
    assert(unitIds.length && unitIds.every(id => modifiedUnits.has(id)),
      'Withdrawn person has evidence beyond the independently repaired source units');
  };
  for (const person of candidate.people) {
    const related = person[4]?.r;
    if (person[0] === personId) {
      withdraw([...person[5], ...person[6]].flatMap(row => row[2]));
    } else if (related?.includes(personId)) {
      person[4].r = related.filter(id => id !== personId);
      subjects.add(person[0]);
    }
  }
  candidate.people = candidate.people.filter(row => row[0] !== personId);
  candidate.surfaces = candidate.surfaces.filter(([id, , , , groups]) => {
    if (id !== personId) return true;
    withdraw(groups.map(([unitId]) => unitId));
    return false;
  });
  const previousIds = new Map();
  candidate.claims = candidate.claims.filter(([id, , value, , evidence], index) => {
    if (id === personId || value?.personId === personId) {
      withdraw(evidence);
      subjects.add(id);
      return false;
    }
    previousIds.set(`claim-${previousIds.size + 1}`, `claim-${index + 1}`);
    return true;
  });
  assert.deepEqual(after, candidate, 'Candidate differs from the exact isolated person withdrawal');
  for (const [packet, extraction] of [[previous, before], [current, after]]) {
    assert.deepEqual({ items: packet.items, people: packet.people }, dateAuditItems(extraction),
      'Chronology packet differs from the bound extraction');
    assert.equal(packet.sourceHash, sha256(JSON.stringify(packet.units)), 'Source units differ from their seal');
  }
  const beforeMentions = occurrenceInventory(previous, before);
  const afterMentions = occurrenceInventory(current, after);
  const retained = [...beforeMentions].filter(key => JSON.parse(key)[0] !== personId);
  assert(afterMentions.size === retained.length && retained.every(key => afterMentions.has(key)),
    'Withdrawing one person cannot alter another person’s occurrences');
  return { subjects, previousIds };
}

// The host supplies exact proposed source-curation operations. Replaying them
// does not approve any change. A surviving author's review must cover all
// affected people, including those tied to a changed unit.
export function replayFocusedChronologyCuration(before, curation) {
  assert.deepEqual(curation.scope, { book: before.book, chapter: before.chapter }, 'Source curation chapter differs');
  assert.equal(curation.beforeExtractionHash, sha256(JSON.stringify(before)), 'Source curation baseline differs');
  assert(Array.isArray(curation.claims) && Array.isArray(curation.removedOccurrences) &&
    Array.isArray(curation.changedActiveHints), 'Exact source curation operations required');
  const candidate = structuredClone(before);
  const subjects = new Set(), removedPositions = new Set(), edited = new Set();
  for (const { ordinalBeforeEdit, before: original, after } of curation.claims) {
    const index = ordinalBeforeEdit - 1;
    assert(Number.isSafeInteger(ordinalBeforeEdit) && index >= 0 && !edited.has(index) &&
      Array.isArray(original) && same(candidate.claims[index], original), 'Missing, duplicate, or stale source claim edit');
    edited.add(index);
    subjects.add(original[0]);
    if (after === null) removedPositions.add(index);
    else {
      assert(Array.isArray(after) && after.length === 5 && same(after.slice(0, 2), original.slice(0, 2)),
        'Source curation cannot substitute a different claim owner or predicate');
      candidate.claims[index] = structuredClone(after);
    }
  }
  candidate.claims = candidate.claims.filter((_, index) => !removedPositions.has(index));
  for (const id of curation.changedActiveHints) {
    const person = candidate.people.find(row => row[0] === id);
    assert(person?.[4]?.a?.length && subjects.has(id), 'Active-hint withdrawal must accompany an exact source claim correction');
    person[4].a = [];
  }
  for (const occurrence of curation.removedOccurrences) {
    const [id, kind, language, label, locations] = occurrence;
    assert(Array.isArray(locations) && locations.length, 'Expected exact source locations to remove');
    const index = candidate.surfaces.findIndex(row => same(row.slice(0, 4), [id, kind, language, label]) &&
      locations.every(location => row[4].some(value => same(value, location))));
    assert(index >= 0 && Array.isArray(locations) && locations.length, 'Missing source occurrence to remove');
    const row = candidate.surfaces[index];
    for (const location of locations) {
      const position = row[4].findIndex(value => same(value, location));
      assert(position >= 0, 'Source occurrence is missing or already removed');
      row[4].splice(position, 1);
    }
    if (!row[4].length) candidate.surfaces.splice(index, 1);
    subjects.add(id);
  }
  assert.equal(curation.afterExtractionHash, sha256(JSON.stringify(candidate)), 'Replayed source curation differs from its candidate seal');
  const previousIds = new Map();
  let ordinal = 1;
  for (let index = 0; index < before.claims.length; index++) {
    if (removedPositions.has(index)) continue;
    previousIds.set(`claim-${ordinal++}`, `claim-${index + 1}`);
  }
  return { candidate, subjects, previousIds };
}

function sourceAttestationRepairScope(previous, current, before, after, proposal) {
  assert.deepEqual(current.units, previous.units, 'An attestation repair requires exact source units');
  assert.equal(previous.sourceHash, sha256(JSON.stringify(previous.units)), 'Source units differ from their seal');
  assert.equal(current.sourceHash, previous.sourceHash);
  assert.equal(proposal.book, previous.book);
  assert.equal(proposal.chapter, previous.chapter);
  assert(Array.isArray(proposal.changes) && proposal.changes.some(change => ['replace', 'date-context'].includes(change.kind)),
    'An exact source-bound date repair is required');
  const subjects = new Set();
  const datedSubjects = new Set();
  const unitIds = new Set(current.units.map(unit => unit.id));
  const originalItems = byId(previous.items);
  const dated = [];
  let expandedEvidence = false;
  function recordDated(id, person, value) {
    const dateWording = value?.sourceDate?.text;
    const datedKeys = ['westernYear', 'westernInterval', 'westernBounds'];
    if (typeof dateWording !== 'string' || !dateWording.trim() ||
        datedKeys.filter(key => Object.hasOwn(value, key)).length !== 1 || Object.keys(value).length !== 2) return false;
    datedSubjects.add(person);
    dated.push({ id, sourceDate: dateWording });
    return true;
  }
  for (const change of proposal.changes) {
    if (change.kind === 'hints') continue;
    if (change.kind === 'date-context') {
      const item = originalItems.get(change.id);
      assert(item?.value.dateContext && recordDated(change.id, item.personId, change.after),
        'A contextual date correction requires an existing dated event and a source-bound date');
      subjects.add(item.personId);
      continue;
    }
    const [person, predicate, , certainty, evidence] = change.before ?? [];
    const [afterPerson, afterPredicate, value, afterCertainty, afterEvidence] = change.after ?? [];
    const undated = value?.undatedSourceAttestation === true && typeof value.event === 'string' &&
      value.event.trim().length >= 20 && Object.keys(value).length === 2;
    const boundedDate = recordDated(change.id, person, value);
    assert(change.kind === 'replace' && predicate === 'attestation' && afterPredicate === predicate && afterPerson === person &&
      (certainty === afterCertainty || (undated && afterCertainty === 'explicit' &&
        ['strongly-inferred', 'explicit-event-contextual-date'].includes(certainty))) &&
      Array.isArray(evidence) && evidence.length && Array.isArray(afterEvidence) &&
      new Set(afterEvidence).size === afterEvidence.length && afterEvidence.every(unit => unitIds.has(unit)) &&
      evidence.every(unit => afterEvidence.includes(unit)) && (undated || boundedDate),
    'Only source-bound attestation repairs retaining the original evidence may preserve prior checks');
    if (!same(evidence, afterEvidence)) expandedEvidence = true;
    subjects.add(person);
  }
  for (const change of proposal.changes.filter(row => row.kind === 'hints')) {
    assert(subjects.has(change.personId), 'A hint correction must accompany a source-bound repair for the same person');
    assert(!change.after?.length || datedSubjects.has(change.personId),
      'A replacement hint requires a dated repair for the same person');
  }
  assert.deepEqual(after, applyDateRepairProposal(before, proposal, previous), 'Candidate differs from the exact attestation repair proposal');
  for (const [packet, extraction] of [[previous, before], [current, after]]) {
    const native = dateAuditItems(extraction);
    assert.deepEqual(packet.items, native.items, 'Date items differ from their extraction');
    assert.deepEqual(packet.people, native.people, 'Date people differ from their extraction');
  }
  return { subjects, dated, expandedEvidence };
}

function replayFamilyChronologyCuration(previous, current, before, after, curation,
  result = replayFocusedChronologyCuration(before, curation)) {
  assert.deepEqual(current.units, previous.units, 'Family-only curation requires exact source units');
  assert.equal(previous.sourceHash, sha256(JSON.stringify(previous.units)), 'Source units differ from their seal');
  assert.equal(current.sourceHash, previous.sourceHash, 'Family-only curation cannot change the source seal');
  assert(curation.claims.length && !curation.removedOccurrences.length && !curation.changedActiveHints.length,
    'Family-only curation requires exact relation changes with the same mentions and hints');
  assert.deepEqual(after, result.candidate, 'Candidate differs from the exact family curation');
  for (const edit of curation.claims) {
    for (const row of [edit.before, edit.after].filter(Boolean)) {
      assert.equal(row[1], 'family-relationship', 'Family-only curation cannot edit a different predicate');
      const relation = row[2];
      for (const id of [relation.personId, ...(relation.intermediaryPersonIds ?? [])]) {
        if (id) result.subjects.add(id);
      }
    }
  }
  for (const [packet, extraction] of [[previous, before], [current, after]]) {
    assert.deepEqual({ items: packet.items, people: packet.people }, dateAuditItems(extraction),
      'Chronology packet differs from the exact extraction');
  }
  assert.deepEqual(current.people, previous.people, 'Family-only curation cannot change date subjects or hints');
  const oldItems = byId(previous.items);
  const withoutOrdinal = ({ id, claimIndex, ...row }) => row;
  const carried = current.items.map(row => {
    const old = oldItems.get(result.previousIds.get(row.id) ?? row.id);
    assert(old, 'Family-only curation cannot add a date item');
    assert.deepEqual(withoutOrdinal(row), withoutOrdinal(old), 'Family-only curation cannot change a date item');
    return old.id;
  });
  assert.deepEqual(sorted(carried), sorted(previous.items.map(row => row.id)),
    'Family-only curation cannot remove or duplicate a date item');
  return result;
}

function replayCombinedSourceChronology(previous, current, before, after, proposal, curation, withdrawal) {
  const withExtraction = extraction => ({
    ...previous, ...dateAuditItems(extraction), extractionHash: sha256(JSON.stringify(extraction)),
  });
  const dateOnly = applyDateRepairProposal(before, proposal, previous);
  const datedPacket = withExtraction(dateOnly);
  const repair = sourceAttestationRepairScope(previous, datedPacket, before, dateOnly, proposal);
  assert.equal(dateOnly.claims.length, before.claims.length, 'The attestation repair changed claim positions');

  const graph = replayFocusedChronologyCuration(dateOnly, curation);
  const curatedPacket = withExtraction(graph.candidate);
  replayFamilyChronologyCuration(datedPacket, curatedPacket, dateOnly, graph.candidate, curation, graph);
  const removal = replaySourcePersonWithdrawal(curatedPacket, current, graph.candidate, after, withdrawal);
  assert(!after.claims.some(([, , value]) => value?.intermediaryPersonIds?.includes(withdrawal.personId)),
    'A surviving family claim still uses the withdrawn person');

  const previousIds = new Map([...removal.previousIds].map(([id, intermediateId]) => {
    assert(graph.previousIds.has(intermediateId), 'A date item lost its original claim position');
    return [id, graph.previousIds.get(intermediateId)];
  }));
  const currentIds = new Map([...previousIds].map(([id, originalId]) => [originalId, id]));
  const dateWitnessRequirements = repair.dated.map(({ id: originalId, sourceDate }) => {
    const id = currentIds.get(originalId);
    const item = current.items.find(row => row.id === id);
    assert.equal((item?.value.dateContext ?? item?.value)?.sourceDate?.text, sourceDate,
      'A source withdrawal retired or rewrote a repaired date');
    return { id, sourceDate };
  });
  return {
    previousIds, dateWitnessRequirements, subjects: [...repair.subjects, ...graph.subjects, ...removal.subjects],
  };
}

// Preserve prior dates when withdrawing a synthesized name from a person
// already attested by an exact local title. Dates and occurrences stay fixed.
function replayTitleNameCorrection(previous, current, before, after, correction) {
  assert.deepEqual(correction.scope, { book: previous.book, chapter: previous.chapter });
  assert.equal(correction.beforeExtractionHash, previous.extractionHash);
  assert.equal(correction.afterExtractionHash, current.extractionHash);
  assert.equal(before.schemaVersion, 2);
  assert.deepEqual(current.units, previous.units, 'Title-name correction requires exact unchanged source units');
  assert.equal(current.sourceHash, previous.sourceHash);
  assert.equal(previous.sourceHash, sha256(JSON.stringify(previous.units)), 'Source units differ from their seal');
  assert.deepEqual(current.unitPeople, previous.unitPeople, 'Title-name correction preserves occurrence membership');
  assert(Array.isArray(correction.edits) && correction.edits.length, 'Exact title-name changes are required');
  const units = byId(previous.units);
  const candidate = structuredClone(before);
  const subjects = new Set(), evidenceUnits = new Set();
  for (const { personId, before: original, after: replacement } of correction.edits) {
    assert(!subjects.has(personId), 'Duplicate title-name change');
    const index = candidate.people.findIndex(row => row[0] === personId);
    assert(index >= 0 && same(candidate.people[index], original), 'Title-name change has a stale person row');
    const [ , [ , title ], , , , originalNames] = original;
    const replacementNames = replacement[5];
    assert(typeof title === 'string' && title.trim() &&
      Array.isArray(replacementNames) && replacementNames.length === originalNames.length - 1,
    'A title must survive the removal of exactly one name claim');
    const removed = originalNames.filter(name => !replacementNames.some(retained => same(name, retained)));
    assert.equal(removed.length, 1, 'The original name claim to withdraw must be unique');
    const [{ kind, zh }, , removedEvidence] = removed[0];
    assert(kind === 'descriptive-kinship' && typeof zh === 'string' && zh.trim() &&
      zh !== title && removedEvidence.length,
    'Only a synthesized descriptive kinship label may be withdrawn');
    const expected = structuredClone(original);
    expected[1][0] = replacement[1][0];
    expected[5] = originalNames.filter(name => !same(name, removed[0]));
    assert(typeof expected[1][0] === 'string' && expected[1][0].trim(), 'A local English description is required');
    assert.deepEqual(replacement, expected, 'Title-name correction cannot change unrelated metadata or claims');
    for (const id of removedEvidence) {
      const unit = units.get(id);
      assert(unit?.zh.includes(title) && !unit.zh.includes(zh), 'Exact source does not support the proposed label withdrawal');
      assert(replacementNames.some(([name, certainty, evidence]) =>
        name.kind === 'title' && name.zh === title && certainty === 'explicit' && evidence.includes(id)),
      'The retained explicit title must cite each affected unit');
      assert(before.surfaces.some(([person, mention, language, text, groups]) =>
        person === personId && mention === 'title-reference' && language === 'zh' && text === title &&
        groups.some(([unitId, positions]) => unitId === id && positions.length)),
      'The written title must be a retained occurrence for this person');
      evidenceUnits.add(id);
    }
    candidate.people[index] = structuredClone(replacement);
    subjects.add(personId);
  }
  assert.deepEqual(after, candidate, 'Candidate differs from the exact title-name correction');
  assert.deepEqual(current.items, previous.items, 'Title-name correction cannot change a date item');
  for (const [packet, extraction] of [[previous, before], [current, after]]) {
    assert.deepEqual({ items: packet.items, people: packet.people }, dateAuditItems(extraction),
      'Chronology packet differs from its extraction');
    occurrenceInventory(packet, extraction);
  }
  return { subjects, evidenceUnits };
}

export function prepareHeldChronologyReview({
  previous, current, previousExtraction, currentExtraction, historicalReportBytes, dataDir, dateRepairProposal, sourceCuration, sourceWithdrawal, sourceTitleCorrection, englishEditorialRepair = false,
}) {
  const historical = JSON.parse(historicalReportBytes);
  const alreadyAudited = historical.status === 'audited';
  const weakWitnesses = alreadyAudited ? inspectDateAuditRecoveryScope(historical, previous) : [];
  const unchangedInputs = same([previous.sourceHash, previous.extractionHash], [current.sourceHash, current.extractionHash]);
  const witnessesOnly = weakWitnesses.length > 0 && unchangedInputs &&
    !dateRepairProposal && !sourceCuration && !sourceWithdrawal && !sourceTitleCorrection && !englishEditorialRepair;
  let reviewMode = 'held-chronology';
  let repairSubjects = [];
  let dateWitnessRequirements = [];
  let previousItemIds = new Map();
  let titleEvidenceUnits = [];
  assert(!sourceTitleCorrection || (alreadyAudited && !dateRepairProposal && !sourceCuration &&
    !sourceWithdrawal && !englishEditorialRepair), 'Title-name correction requires an approved, isolated chronology transition');
  assert(!sourceCuration || alreadyAudited, 'Source curation requires an approved chronology report');
  assert(!englishEditorialRepair || (alreadyAudited && !dateRepairProposal && !sourceCuration),
    'English-only chronology recovery requires an approved report and isolated English repairs');
  const combinedSourceRepair = Boolean(dateRepairProposal && sourceCuration && sourceWithdrawal);
  assert(!sourceWithdrawal || (alreadyAudited && !englishEditorialRepair &&
    (combinedSourceRepair || (!dateRepairProposal && !sourceCuration))),
  'Person withdrawal requires an approved chronology report and an exact source correction');
  if (alreadyAudited) {
    if (witnessesOnly) {
      assert.deepEqual(currentExtraction, previousExtraction, 'Witness recovery requires the same exact extraction');
      assert.deepEqual(current, previous, 'Witness recovery requires the same exact chronology packet');
      reviewMode = 'witness-recovery-chronology';
    } else if (combinedSourceRepair) {
      const transition = replayCombinedSourceChronology(previous, current, previousExtraction, currentExtraction,
        dateRepairProposal, sourceCuration, sourceWithdrawal);
      previousItemIds = transition.previousIds;
      repairSubjects = transition.subjects;
      dateWitnessRequirements = transition.dateWitnessRequirements;
      reviewMode = 'combined-source-chronology';
    } else if (dateRepairProposal) {
      if (sourceCuration) {
        const dateOnly = applyDateRepairProposal(previousExtraction, dateRepairProposal, previous);
        const intermediate = { ...current, ...dateAuditItems(dateOnly) };
        const repair = sourceAttestationRepairScope(previous, intermediate, previousExtraction, dateOnly, dateRepairProposal);
        const curation = replayFocusedChronologyCuration(dateOnly, sourceCuration);
        assert.deepEqual(currentExtraction, curation.candidate, 'Candidate differs from the exact source curation');
        assert.deepEqual({ items: current.items, people: current.people }, dateAuditItems(currentExtraction),
          'Current chronology rows differ from the candidate extraction');
        assert.equal(previousExtraction.claims.length, dateOnly.claims.length, 'The date repair changed claim positions before source curation');
        previousItemIds = curation.previousIds;
        const currentItemIds = new Map([...previousItemIds].map(([id, original]) => [original, id]));
        const itemsById = byId(current.items);
        dateWitnessRequirements = repair.dated.map(({ id, sourceDate }) => {
          const currentId = currentItemIds.get(id);
          const row = itemsById.get(currentId);
          assert(row?.value, 'A source edit retired a repaired date');
          assert.equal((row.value.dateContext ?? row.value).sourceDate?.text, sourceDate, 'Source curation changed repaired date wording');
          return { id: currentId, sourceDate };
        });
        repairSubjects = [...repair.subjects, ...curation.subjects];
        reviewMode = 'source-curation-chronology';
      } else {
        const repair = sourceAttestationRepairScope(previous, current, previousExtraction, currentExtraction, dateRepairProposal);
        reviewMode = repair.dated.length || repair.expandedEvidence ? 'attestation-chronology' : 'undated-attestation-chronology';
        repairSubjects = repair.subjects;
        dateWitnessRequirements = repair.dated;
      }
    } else if (sourceCuration) {
      const result = replayFamilyChronologyCuration(previous, current, previousExtraction, currentExtraction, sourceCuration);
      previousItemIds = result.previousIds;
      repairSubjects = [...result.subjects];
      reviewMode = 'source-curation-chronology';
    } else if (sourceWithdrawal) {
      const result = replaySourcePersonWithdrawal(previous, current, previousExtraction, currentExtraction, sourceWithdrawal);
      repairSubjects = [...result.subjects];
      previousItemIds = result.previousIds;
      reviewMode = 'source-withdrawal-chronology';
    } else if (sourceTitleCorrection) {
      const { subjects, evidenceUnits } = replayTitleNameCorrection(previous, current, previousExtraction,
        currentExtraction, sourceTitleCorrection);
      repairSubjects = [...subjects];
      titleEvidenceUnits = [...evidenceUnits];
      reviewMode = 'source-title-chronology';
    } else if (englishEditorialRepair) {
      reviewMode = 'english-editorial-chronology';
      assertEnglishEditorialTransition(previous, current, previousExtraction, currentExtraction);
    } else {
      reviewMode = 'mention-occurrence-chronology';
      assertMentionOccurrenceTransition(previous, current, previousExtraction, currentExtraction);
    }
  } else {
    assert(!dateRepairProposal, 'An already approved chronology report is required for an undated attestation repair');
    validateDateAuditReport(historical, previous);
    assert.equal(historical.status, 'needs-revision', 'A retained and reviewed chronology draft is required');
    assert(typeof historical.reviewer?.agentId === 'string' && historical.reviewer.agentId,
      'An identified retained independent reviewer is required');
  }
  assert(dateAuditReferencesCurrent(historical, { dataDir }), 'Historical chronology references changed');
  assert.equal(current.book, previous.book);
  assert.equal(current.chapter, previous.chapter);
  assert.deepEqual(current.units.map(({ id, zh }) => [id, zh]), previous.units.map(({ id, zh }) => [id, zh]),
    'Focused preservation requires the exact Chinese chapter and unit inventory');
  assert(!unchangedInputs || witnessesOnly, 'Current chronology inputs did not change');

  const previousUnits = byId(previous.units);
  const previousMentions = mentionsByUnit(previous, previousExtraction);
  const currentMentions = mentionsByUnit(current, currentExtraction);
  const changedUnits = new Set(current.units.filter(row =>
    !same(previousUnits.get(row.id), row) ||
    !same(sorted(previousMentions.get(row.id) ?? []), sorted(currentMentions.get(row.id) ?? []))).map(row => row.id));
  const affectedPeople = new Set([...changedUnits].flatMap(id =>
    [...(previous.unitPeople[id] ?? []), ...(current.unitPeople[id] ?? [])]));
  for (const person of repairSubjects) affectedPeople.add(person);
  const previousPeople = byId(previous.people);
  for (const person of current.people) {
    if (!same(previousPeople.get(person.id), person)) affectedPeople.add(person.id);
  }

  const weakPersonChecks = new Set(), weakItemChecks = new Set(), weakWitnessOwners = new Set();
  for (const finding of weakWitnesses) {
    const checks = finding.subject === 'people' ? weakPersonChecks : weakItemChecks;
    for (const {checkId, personId} of finding.checks) {
      checks.add(checkId);
      weakWitnessOwners.add(personId);
    }
  }
  const items = scopedChecks(previous.items, current.items, historical.itemChecks, changedUnits, affectedPeople, previousItemIds, weakItemChecks);
  const people = scopedChecks(previous.people, current.people, historical.personChecks, changedUnits, affectedPeople, new Map(), weakPersonChecks);
  if (alreadyAudited) {
    for (const unit of titleEvidenceUnits) changedUnits.add(unit);
    for (const [unit, ids] of Object.entries(current.unitPeople)) {
      if (ids.some(id => weakWitnessOwners.has(id))) changedUnits.add(unit);
    }
    const itemIds = new Set(items.review);
    const originalItemIds = new Set(items.review.map(id => previousItemIds.get(id) ?? id));
    const personIds = new Set(people.review);
    for (const item of current.items.filter(row => itemIds.has(row.id))) {
      for (const unit of item.evidence) changedUnits.add(unit);
    }
    const focusedChecks = [...historical.itemChecks.filter(row => originalItemIds.has(row.id)),
      ...historical.personChecks.filter(row => personIds.has(row.id))];
    for (const check of focusedChecks) {
      for (const { unit } of check.evidence) changedUnits.add(unit);
    }
  }
  const reviewedUnits = new Set(historical.reviewedUnits);
  return {
    schemaVersion: 1,
    kind: `${reviewMode}-review-preflight`,
    scope: { book: current.book, chapter: current.chapter },
    historicalReportSha256: sha256(historicalReportBytes), retainedReviewerAgentId: historical.reviewer.agentId ?? null,
    historical: { sourceHash: previous.sourceHash, extractionHash: previous.extractionHash },
    candidate: { sourceHash: current.sourceHash, extractionHash: current.extractionHash },
    unitsToReview: current.units.filter(row => changedUnits.has(row.id) || !reviewedUnits.has(row.id)).map(row => row.id),
    items, people,
    ...((sourceCuration || sourceWithdrawal) ? {
      ...(sourceCuration ? { sourceCurationSha256: sha256(encode(sourceCuration)) } : {}),
      ...(sourceWithdrawal ? { sourceWithdrawalSha256: sha256(encode(sourceWithdrawal)) } : {}),
      ...(combinedSourceRepair ? { dateRepairProposalSha256: sha256(encode(dateRepairProposal)) } : {}),
      reboundItems: items.retained.flatMap(id => {
        const previousId = previousItemIds.get(id);
        return previousId && previousId !== id ? [{ id, previousId }] : [];
      }),
    } : {}),
    ...(sourceTitleCorrection ? { sourceTitleCorrectionSha256: sha256(encode(sourceTitleCorrection)) } : {}),
    ...(dateWitnessRequirements.length ? { dateWitnessRequirements } : {}),
    grantsDateApproval: false,
  };
}

function mergeChecks(scope, original, reviewed, current, rebounds = []) {
  assert(Array.isArray(reviewed), 'Focused independent check rows are required');
  assert.deepEqual(sorted(reviewed.map(row => row.id)), sorted(scope.review), 'Changed chronology scope is incomplete or expanded');
  const prior = byId(original);
  const fresh = byId(reviewed);
  const retained = new Set(scope.retained);
  const previousIds = new Map(rebounds.map(row => [row.id, row.previousId]));
  return current.map(row => {
    if (!retained.has(row.id)) return fresh.get(row.id);
    const previousId = previousIds.get(row.id);
    return previousId ? { ...prior.get(previousId), id: row.id } : prior.get(row.id);
  });
}

export const heldChronologyPreflightHash = preflight => sha256(encode(preflight));

export function composeHeldChronologyReview(input, reviewBytes, capture) {
  const preflight = prepareHeldChronologyReview(input);
  const historical = JSON.parse(input.historicalReportBytes);
  const reviewSha256 = sha256(reviewBytes);
  const review = JSON.parse(reviewBytes);
  const alreadyAudited = historical.status === 'audited';
  const reviewMode = preflight.kind.slice(0, -'-review-preflight'.length);
  assert.equal(capture?.kind, `verified-${reviewMode}-review-capture`);
  assert.equal(capture.reviewSha256, reviewSha256);
  if (alreadyAudited) {
    assert(typeof capture.agentId === 'string' && capture.agentId.trim(), 'An actual independent reviewer ID is required');
    assert(typeof capture.reviewerName === 'string' && capture.reviewerName.trim(), 'An actual independent reviewer name is required');
  } else {
    assert.equal(capture.agentId, preflight.retainedReviewerAgentId);
  }
  assert(typeof capture.runId === 'string' && capture.runId && capture.runId !== historical.reviewer.runId,
    'A new exact retained reviewer run is required');
  assert(Date.parse(capture.recordedAt) > Date.parse(historical.reviewedAt), 'Current reviewer return is not newer than the hold');
  assert(Array.isArray(input.authorAgentIds) && input.authorAgentIds.length &&
    input.authorAgentIds.every(id => typeof id === 'string' && id.trim()), 'Exact curation author identities are required');
  const authors = new Set([...input.authorAgentIds, ...extractionAuthorAgentIds(input.previousExtraction),
    ...extractionAuthorAgentIds(input.currentExtraction)]);
  assert(!authors.has(capture.agentId), 'The retained reviewer must be independent of all candidate authors');
  assert.equal(review.kind, `${reviewMode}-independent-review`);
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
  const normalize = text => String(text ?? '').normalize('NFKC').replace(/[\p{P}\p{Z}\s]/gu, '');
  for (const { id, sourceDate } of preflight.dateWitnessRequirements ?? []) {
    const item = current.items.find(row => row.id === id);
    const check = review.itemChecks?.find(row => row.id === id);
    const localQuotes = (check?.evidence ?? []).filter(witness => item.evidence.includes(witness.unit)).map(witness => witness.quote);
    const quotes = [...localQuotes, ...(review.additionalReferences ?? []).map(reference => reference.quote)];
    const wording = normalize(sourceDate);
    assert(wording && quotes.some(quote => normalize(quote).includes(wording)), `Missing new source-date witness for ${id}`);
  }
  const report = {
    ...historical,
    status: 'audited', reviewedAt: capture.recordedAt,
    reviewer: alreadyAudited
      ? { name: capture.reviewerName, agentId: capture.agentId, runId: capture.runId, independentOfExtractor: true }
      : { ...historical.reviewer, agentId: capture.agentId, runId: capture.runId },
    sourceHash: current.sourceHash, extractionHash: current.extractionHash,
    reviewedUnits: current.units.map(row => row.id), summary: review.summary,
    itemChecks: mergeChecks(preflight.items, historical.itemChecks, review.itemChecks, current.items, preflight.reboundItems),
    personChecks: mergeChecks(preflight.people, historical.personChecks, review.personChecks, current.people),
    findings: [], references: [...historical.references, ...(review.additionalReferences ?? [])],
  };
  validateNewDateAuditReport(report, current);
  assert(dateAuditReferencesCurrent(report, { dataDir: input.dataDir }), 'Current chronology reference differs from its witness');
  return { report, receipt: {
    kind: `staged-${reviewMode}-composition`,
    preflightSha256: review.preflightSha256,
    historicalReportSha256: preflight.historicalReportSha256, reviewSha256,
    reviewerAgentId: capture.agentId, reviewerRunId: capture.runId, reportSha256: sha256(encode(report)),
    publicationApproval: false,
  } };
}
