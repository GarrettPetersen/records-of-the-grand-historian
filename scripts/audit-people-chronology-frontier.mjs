import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { buildDateAuditPacket, dateAuditReferencesCurrent, validateNewDateAuditReport } from './lib/people-date-audit.mjs';
import { validateSharedDeathWitnesses } from './screen-people-shared-death-witnesses.mjs';

const [inputFile, outputFile] = process.argv.slice(2);
assert(inputFile && outputFile, 'Expected the sealed frontier and output path');
const input = JSON.parse(readFileSync(inputFile));
assert.equal(new Set(input.targets.map(parts => parts.join('/'))).size, input.targets.length);
const rows = [];

for (const [book, chapter] of input.targets) {
  assert(/^[a-z0-9_-]+$/.test(book) && /^\d{3}$/.test(chapter), 'Invalid chapter in sealed frontier');
  const scope = book + '/' + chapter;
  let step = 'audit availability';
  try {
    const report = JSON.parse(readFileSync('data/people/date-audits/' + scope + '.json'));
    assert.equal(report.status, 'audited', 'A current independent date approval is required');
    step = 'native packet';
    const extraction = JSON.parse(readFileSync('data/people/extractions/' + scope + '.json'));
    const packet = buildDateAuditPacket(book, chapter, { extraction });
    step = 'release chronology';
    validateNewDateAuditReport(report, packet);
    step = 'current references';
    assert(dateAuditReferencesCurrent(report), 'Independent date reference changed or quotation is unsupported');
    step = 'shared death witnesses';
    validateSharedDeathWitnesses(extraction, report);
    rows.push({ scope, chronologyGatePassed: true, sourceUnits: packet.units.length,
      people: packet.people.length, dateItems: packet.items.length });
  } catch (error) {
    rows.push({ scope, chronologyGatePassed: false, step, reason: error.message.split('\n')[0] });
  }
}
assert.equal(rows.length, input.targets.length);
const passes = rows.filter(row => row.chronologyGatePassed).length;
console.log(JSON.stringify({ exactBase: input.base, publicProjection: input.projection, checked: rows.length, passes, held: rows.length - passes }));
writeFileSync(outputFile, JSON.stringify({ base: input.base, projection: input.projection,
  inputsSha256: input.publishedStatusSha256, workflow: process.env.GITHUB_RUN_ID, head: process.env.GITHUB_SHA,
  nativePublicationApprovalGranted: false, rows }, null, 2) + '\n');
