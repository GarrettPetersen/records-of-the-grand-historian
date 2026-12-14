import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';

const bindingKeys = ['scope', 'challenge', 'witnessSourceSha256', 'sourceHash', 'extractionHash'];
const hash = bytes => `sha256:${createHash('sha256').update(bytes).digest('hex')}`;
const utf8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

function requireSameMembers(actual, expected, label) {
  assert.equal(actual.length, expected.size, label);
  assert.deepEqual(new Set(actual), expected, label);
}

// Normalize only the representation of a verified provider response. Keep
// proposal decisions, source-unit judgments, and new repair proposals separate.
export function validateEditorialSliceReturn({ qualification, terminal, pageBytes, rawBytes, proposals }) {
  assert.equal(terminal.providerStatus, 'finished', 'The provider run is incomplete');
  assert(typeof terminal.runId === 'string' && terminal.runId.trim(), 'Missing exact provider run');
  const reviewerAgentId = terminal.reviewerAgentId;
  assert(typeof reviewerAgentId === 'string' && reviewerAgentId.trim(), 'Missing independent reviewer actor');
  assert(Array.isArray(qualification.authors) && qualification.authors.length &&
    !qualification.authors.includes(reviewerAgentId), 'Reviewer must be independent of the declared authors');
  assert.equal(hash(rawBytes), terminal.rawSha256, 'Raw provider response changed');
  assert.equal(hash(pageBytes), qualification.witnessSourceSha256, 'Displayed evidence changed');
  const page = JSON.parse(utf8.decode(pageBytes));
  assert.equal(page.scope, qualification.scope, 'Displayed page scope mismatch');
  assert(Array.isArray(page.rows) && page.rows.length, 'Displayed page is empty');
  const units = new Map();
  for (const [id, zh, en, literal] of page.rows) {
    assert(typeof id === 'string' && id && !units.has(id) && [zh, en, literal].every(x => typeof x === 'string'),
      'Invalid or duplicate displayed unit');
    units.set(id, { zh, idiomatic: en, literal });
  }
  const content = utf8.decode(rawBytes).split('</think>').at(-1).trim();
  const json = content.match(/^\x60{3}(?:json)?\s*\n([\s\S]*?)\n\x60{3}$/u)?.[1] ?? content;
  const returned = JSON.parse(json);
  const binding = returned.binding ?? returned;
  for (const key of bindingKeys) {
    assert(typeof qualification[key] === 'string' && qualification[key].trim(), `Missing sealed ${key}`);
    assert.equal(binding[key], qualification[key], `Reviewer returned another ${key}`);
    if (Object.hasOwn(returned, key)) assert.equal(returned[key], qualification[key], `Conflicting ${key} bindings`);
  }
  assert(Array.isArray(returned.reviewedBilingualUnits), 'Missing bilingual unit coverage');
  requireSameMembers(returned.reviewedBilingualUnits, new Set(units.keys()), 'Invalid bilingual unit coverage');
  assert(Array.isArray(proposals) && proposals.length, 'Missing declared English proposals');
  const proposalUnits = new Map();
  for (const proposal of proposals) {
    assert(typeof proposal.id === 'string' && proposal.id && !proposalUnits.has(proposal.id) &&
      !units.has(proposal.id) && units.has(proposal.unit?.id), 'Invalid or duplicate editorial proposal');
    proposalUnits.set(proposal.id, proposal.unit.id);
  }
  assert(Array.isArray(returned.editorialDecisions), 'Missing editorial decisions');
  const decisions = [];
  const unitJudgments = [];
  for (const row of returned.editorialDecisions) {
    const proposalUnit = proposalUnits.get(row.id);
    const expectedUnit = proposalUnit ?? row.id;
    const evidence = units.get(expectedUnit);
    assert(evidence && row.witness?.unit === expectedUnit, `Undisplayed editorial decision ${row.id}`);
    assert(['approve', 'revise', 'reject'].includes(row.verdict) &&
      typeof row.reason === 'string' && row.reason.trim().length >= 20, `Invalid editorial decision ${row.id}`);
    if (row.witness.visibleUnit === true) {
      assert.deepEqual(Object.keys(row.witness).sort(), ['unit', 'visibleUnit'], 'Ambiguous whole-unit witness');
      assert(evidence.zh.trim(), 'Empty Chinese evidence');
    } else {
      assert(typeof row.witness.quote === 'string' && row.witness.quote.trim() &&
        evidence.zh.includes(row.witness.quote), `Missing exact Chinese witness for ${row.id}`);
    }
    if (proposalUnit && row.verdict === 'revise') assert(row.after?.trim(), `Missing replacement for ${row.id}`);
    (proposalUnit ? decisions : unitJudgments).push(row);
  }
  requireSameMembers(decisions.map(row => row.id), new Set(proposalUnits.keys()), 'Missing or duplicate proposal decisions');
  assert.equal(new Set(unitJudgments.map(row => row.id)).size, unitJudgments.length, 'Duplicate unit judgments');
  assert(Array.isArray(returned.supplementalEnglish), 'Missing supplemental proposals');
  const fields = new Set();
  for (const row of returned.supplementalEnglish) {
    const field = `${row.unitId}:${row.field}`;
    assert(['idiomatic', 'literal'].includes(row.field) && units.has(row.unitId) && !fields.has(field),
      `Invalid or duplicate supplemental field ${field}`);
    fields.add(field);
    assert.equal(row.before, units.get(row.unitId)[row.field], `Supplemental before-value mismatch for ${field}`);
    assert(row.after?.trim() && row.after !== row.before && row.reason?.trim().length >= 20,
      `Incomplete repair for ${field}`);
  }
  assert(Array.isArray(returned.findings) && returned.findings.every(row =>
    units.has(row.unitId) && typeof row.problem === 'string' && row.problem.trim().length >= 10),
  'Invalid or out-of-scope findings');
  return {
    reviewerAgentId, runId: terminal.runId, rawSha256: terminal.rawSha256, ownedUnits: [...units.keys()],
    decisions, unitJudgments, supplementalEnglish: returned.supplementalEnglish, findings: returned.findings,
    chapterApproval: false,
  };
}
