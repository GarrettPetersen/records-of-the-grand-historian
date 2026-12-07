import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const { buildDateAuditPacketFromData, validateDateAuditReport } = await import(
  pathToFileURL(resolve('scripts/lib/people-date-audit.mjs')).href
);
const inventory = JSON.parse(readFileSync(process.argv[2], 'utf8'));
function git(...args) {
  return execFileSync('git', args, { maxBuffer: 12 * 1024 * 1024, encoding: 'utf8' }).trim();
}

function inspect(packet, report) {
  const sources = new Map(packet.units.map(unit => [unit.id, unit.zh]));
  const judgments = new Map(report.itemChecks.map(check => [check.id, check.verdict]));
  const anchors = new Map();
  for (const item of packet.items) {
    const year = item.value?.westernYear;
    const sourceDate = item.value?.sourceDate?.text;
    if (year?.precision !== 'year' || !sourceDate) continue;
    for (const unit of item.evidence) {
      const key = JSON.stringify([unit, sourceDate]);
      if (!anchors.has(key)) anchors.set(key, { unit, sourceDate, zh: sources.get(unit), claims: [] });
      anchors.get(key).claims.push({
        id: item.id, personId: item.personId, predicate: item.predicate, year,
        certainty: item.certainty, reviewedVerdict: judgments.get(item.id),
      });
    }
  }
  const conflicts = [...anchors.values()].filter(group =>
    new Set(group.claims.map(({ year }) => `${year.era} ${year.year}`)).size > 1
  );
  return { inspectedGroups: anchors.size, conflicts };
}

const rows = inventory.rows.map(row => {
  const [book, chapter] = row.scope.split('/');
  const files = {
    source: `data/${row.scope}.json`,
    extraction: `data/people/extractions/${row.scope}.json`,
    editorial: `data/people/editorial-decisions/${row.scope}.json`,
    dateAudit: `data/people/date-audits/${row.scope}.json`,
  };
  for (const [key, file] of Object.entries(files)) {
    assert.equal(git('rev-parse', `${inventory.staging}:${file}`), row.inputs[key].staging);
    assert.equal(git('rev-parse', `${inventory.master}:${file}`), row.inputs[key].master);
  }
  const read = file => JSON.parse(git('show', `${inventory.staging}:${file}`));
  const packet = buildDateAuditPacketFromData(book, chapter, read(files.source), read(files.extraction));
  const report = read(files.dateAudit);
  validateDateAuditReport(report, packet);
  assert.equal(report.status, 'audited', `Expected an audited native report for ${row.scope}`);
  return { scope: row.scope, pr: row.pr, sourceHash: packet.sourceHash,
    extractionHash: packet.extractionHash, ...inspect(packet, report) };
});
console.log(JSON.stringify({
  master: inventory.master, staging: inventory.staging, nativeAuditedChapters: rows.length,
  inspectedGroups: rows.reduce((sum, row) => sum + row.inspectedGroups, 0),
  candidatesWithConflicts: rows.filter(row => row.conflicts.length > 0).length, rows,
}, null, 2));
