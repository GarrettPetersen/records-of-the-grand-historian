#!/usr/bin/env node
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { pathToFileURL } from 'node:url';

const hash = bytes => 'sha256:' + createHash('sha256').update(bytes).digest('hex');
const parse = bytes => JSON.parse(bytes);

async function audit(dir) {
  const reads = new Map();
  const read = file => {
    const bytes = readFileSync(file);
    reads.set(file, hash(bytes));
    return parse(bytes);
  };
  const draft = name => read(resolve(dir, name + '.json'));
  const job = draft('job');
  const packetRef = job.reviewPacketArtifacts?.find(item => item.kind === 'native-date-packet');
  const seal = job.artifacts.find(item => item.id === packetRef?.id);
  if (!seal) throw new Error('Missing sealed native date packet');
  const packetFile = resolve(seal.file);
  const packet = read(packetFile);
  if (reads.get(packetFile) !== seal.sha256) throw new Error('Native date packet changed');
  if (packet.book !== job.book || packet.chapter !== job.chapter) throw new Error('Native date packet scope differs from the job');

  const report = draft('date-report');
  const identity = draft('identity-review');
  const editorial = draft('editorial');
  const issues = [];
  const counts = {};
  const units = new Map(packet.units.map(row => [row.id, row.zh]));

  function checkRows(label, rows, expectedIds) {
    if (rows === undefined) return;
    if (!Array.isArray(rows)) {
      issues.push({ field: label, issue: 'expected-array' });
      return;
    }
    const seen = new Set();
    for (const row of rows) {
      if (!row || typeof row.id !== 'string') {
        issues.push({ field: label, issue: 'missing-row-id' });
        continue;
      }
      if (seen.has(row.id)) issues.push({ field: label, id: row.id, issue: 'duplicate-id' });
      if (expectedIds && !expectedIds.has(row.id)) issues.push({ field: label, id: row.id, issue: 'unknown-id' });
      for (const witness of Array.isArray(row.evidence) ? row.evidence : []) {
        if (typeof witness?.quote !== 'string' || !witness.quote.trim() || !units.get(witness.unit)?.includes(witness.quote)) {
          issues.push({ field: label, id: row.id, unit: witness?.unit, issue: 'non-verbatim-Chinese-quotation' });
        }
      }
      if (!Array.isArray(row.evidence) || !row.evidence.length) issues.push({ field: label, id: row.id, issue: 'missing-witness' });
      seen.add(row.id);
    }
    counts[label] = { saved: rows.length, expected: expectedIds?.size ?? null };
  }

  for (const [label, document] of [['date', report], ['identity', identity]]) {
    for (const key of ['sourceHash', 'extractionHash']) {
      if (document[key] !== undefined && document[key] !== packet[key]) {
        issues.push({ field: label + '.' + key, issue: 'stale-packet-hash' });
      }
    }
  }
  if (Object.keys(report).length) {
    if (!Array.isArray(report.reviewedUnits)) {
      issues.push({ field: 'date.reviewedUnits', issue: 'expected-array' });
    } else {
      const ids = new Set(report.reviewedUnits);
      if (ids.size !== report.reviewedUnits.length) issues.push({ field: 'date.reviewedUnits', issue: 'duplicate-id' });
      for (const id of ids) if (!units.has(id)) issues.push({ field: 'date.reviewedUnits', id, issue: 'unknown-id' });
      counts['date.reviewedUnits'] = { saved: report.reviewedUnits.length, expected: units.size };
    }
    checkRows('date.itemChecks', report.itemChecks, new Set(packet.items.map(row => row.id)));
    checkRows('date.personChecks', report.personChecks, new Set(packet.people.map(row => row.id)));
  }
  for (const section of ['unitChecks', 'personChecks', 'nameClaimChecks', 'familyRelationshipChecks', 'mentionChecks', 'candidateChecks', 'collectiveOccurrenceChecks']) {
    checkRows('identity.' + section, identity[section], section === 'unitChecks' ? new Set(units.keys()) : null);
  }
  if (identity.coverage?.candidateDispositions !== undefined) {
    const native = draft('native-validation');
    const source = resolve(dir, 'source.json');
    const extraction = resolve(dir, 'extraction.json');
    read(source);
    read(extraction);
    if (native.passed && native.sourceSha256 === reads.get(source) && native.extractionSha256 === reads.get(extraction)) {
      const expected = native.stats.dispositions;
      if (identity.coverage.candidateDispositions !== expected) {
        issues.push({ field: 'identity.coverage.candidateDispositions', issue: 'count-mismatch', actual: identity.coverage.candidateDispositions, expected });
      }
    }
  }
  const components = editorial.schemaVersion === 4 ? editorial.reviews : [editorial];
  let pendingEditorialRows = 0;
  const editorialOrder = new Map();
  for (const [index, component] of components.entries()) {
    const unexpected = Object.keys(component.reviewer ?? {}).filter(key => !['kind', 'name', 'model', 'agentId', 'runId', 'completedAt'].includes(key));
    if (unexpected.length) issues.push({ field: 'editorial.reviewer', issue: 'unsupported-fields', fields: unexpected });
    for (const decision of component.decisions ?? []) {
      if (decision.decision === 'reject' && !decision.reason && !decision.sourceWitness) pendingEditorialRows++;
      if (!['accept', 'revise'].includes(decision.decision)) continue;
      if (editorialOrder.has(decision.repairId)) issues.push({ field: 'editorial.decisions', id: decision.repairId, issue: 'duplicate-approval' });
      editorialOrder.set(decision.repairId, index);
      if (typeof decision.reason !== 'string' || decision.reason.trim().length < 10) {
        issues.push({ field: 'editorial.decisions', id: decision.repairId, issue: 'short-reason' });
      }
      if (decision.decision === 'accept' && decision.after !== null) issues.push({ field: 'editorial.decisions', id: decision.repairId, issue: 'accept-after-must-be-null' });
      const witness = decision.sourceWitness;
      if (witness?.source === 'chapter-text' && (typeof witness.excerpt !== 'string' || !witness.excerpt.trim() || !units.get(witness.citation)?.includes(witness.excerpt))) {
        issues.push({ field: 'editorial.decisions', id: decision.repairId, unit: witness.citation, issue: 'non-verbatim-Chinese-quotation' });
      }
    }
  }
  if (editorialOrder.size && components.length > 1) {
    const extraction = draft('extraction');
    if (extraction.schemaVersion !== 2) throw new Error('Editorial component order requires a compact extraction');
    let previous = -1;
    for (const row of extraction.translationRepairs.keys()) {
      const id = job.book + ':' + job.chapter + ':r' + String(row + 1).padStart(4, '0');
      const component = editorialOrder.get(id);
      if (component === undefined) continue;
      if (component < previous) issues.push({ field: 'editorial.reviews', id, issue: 'component-order' });
      previous = component;
    }
  }
  for (const [file, expected] of reads) {
    if (hash(readFileSync(file)) !== expected) throw new Error('Job inputs changed during audit; rerun on the new revision');
  }
  return { scope: job.book + '/' + job.chapter, revision: job.revision, counts, pendingEditorialRows, issues, approvalGranted: false };
}

const { values } = parseArgs({ options: { job: { type: 'string' }, help: { type: 'boolean' } } });
if (values.help) {
  console.log('Usage: node scripts/audit-people-review-draft.mjs --job JOB_DIRECTORY');
  console.log('Read-only checks on partial review drafts. Missing review rows remain unapproved.');
} else {
  if (!values.job) throw new Error('--job JOB_DIRECTORY is required');
  const report = await audit(resolve(values.job));
  console.log(JSON.stringify(report, null, 2));
  if (report.issues.length) process.exitCode = 1;
}
