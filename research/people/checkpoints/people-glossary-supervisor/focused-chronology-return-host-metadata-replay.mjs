import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createHash } from 'node:crypto';
import { prepareDateReturnMetadata } from './scripts/lib/people-date-return-metadata.mjs';
const [frozen] = process.argv.slice(2);
const read = name => fs.readFileSync(frozen + '/' + name + '.json');
const actual = JSON.parse(read('date-report'));
const oldSeal = JSON.parse(read('input-seal'));
const beforeEditorial = JSON.parse(fs.readFileSync('data/people/editorial-decisions/jiuwudaishi/122.json'));
const args = { book: 'jiuwudaishi', chapter: '122', sourceBytes: read('source'), extractionBytes: read('extraction'),
  editorialBytes: read('editorial'), beforeEditorial, report: actual, reviewerAgentId: actual.reviewer.agentId,
  authorAgentIds: oldSeal.reviewer.excludedAuthorAgentIds, sealedAt: oldSeal.sealedAt,
  run: { id: actual.reviewer.runId, agentId: actual.reviewer.agentId, status: 'finished' } };
const previous = prepareDateReturnMetadata(args);
assert.deepEqual(previous.report, actual);
assert.deepEqual(previous.seal, oldSeal);
const report = structuredClone(actual);
for (const field of ['schemaVersion', 'auditVersion', 'book', 'chapter', 'sourceHash', 'extractionHash']) delete report[field];
const compiled = prepareDateReturnMetadata({ ...args, report });
assert.deepEqual(compiled.report, actual);
assert.equal(compiled.seal.dateReportByteHash, 'sha256:' + createHash('sha256').update(JSON.stringify(compiled.report, null, 2) + '\n').digest('hex'));
assert.deepEqual({ ...compiled.seal, dateReportByteHash: oldSeal.dateReportByteHash }, oldSeal);
assert.equal(compiled.approvalGranted, false);
const rejects = [
  { pattern: /finished independent/, alter: a => a.run.status = 'running' },
  { pattern: /finished independent/, alter: a => a.authorAgentIds.push(a.reviewerAgentId) },
  { pattern: /actual independent/, alter: a => a.report.reviewer.runId = 'old-run' },
  { pattern: /disagrees/, alter: a => a.report.sourceHash = 'sha256:stale' },
  { pattern: /current bytes/, alter: a => a.sourceBytes = Buffer.concat([a.sourceBytes, Buffer.from('\n')]) },
  { pattern: /correction or research hold/, alter: a => a.report.status = 'audited' },
  { pattern: /prior editorial/i, alter: a => a.beforeEditorial.reviews ? a.beforeEditorial.reviews.reverse() : a.beforeEditorial.reviewer.agentId = 'stale' },
  { pattern: /referenced chapter text changed/i, alter: a => a.report.references[0].sourceHash = 'sha256:' + '0'.repeat(64) },
];
for (const { pattern, alter } of rejects) {
  const input = { ...args, report: JSON.parse(JSON.stringify(args.report)), beforeEditorial: structuredClone(args.beforeEditorial),
    run: { ...args.run }, authorAgentIds: [...args.authorAgentIds] };
  alter(input);
  assert.throws(() => prepareDateReturnMetadata(input), pattern);
}
console.log(JSON.stringify({exactPriorSeal: true, rebuiltHeaderMatches: true, checksRetained: actual.itemChecks.length,
  personChecksRetained: actual.personChecks.length, citationsRetained: actual.references.length,
  negativeCases: rejects.length, approvalGranted: compiled.approvalGranted}));
