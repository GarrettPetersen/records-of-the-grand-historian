#!/usr/bin/env node
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { PEOPLE_DIR, readJson } from './lib/people-content.mjs';
import { buildDateAuditPacket } from './lib/people-date-audit.mjs';
import { hasConcreteWesternChronology } from './lib/people-date-values.mjs';

// A reviewer can legitimately cite different evidence. These findings require
// inspection and never change a verdict or create an approval.
export function inspectDateWitnessOverlap(packet, itemChecks) {
  const supported = new Map(itemChecks.filter(check => check.verdict === 'supported').map(check => [check.id, check]));
  const findings = [];
  let checked = 0;
  for (const item of packet.items) {
    const check = supported.get(item.id);
    if (!check || !item.evidence.length || !hasConcreteWesternChronology(item.value)) continue;
    checked++;
    const reviewedUnits = [...new Set(check.evidence.map(({ unit }) => unit))];
    if (reviewedUnits.some(unit => item.evidence.includes(unit))) continue;
    findings.push({ id: item.id, personId: item.personId, claimUnits: item.evidence, reviewedUnits });
  }
  return { checked, findings };
}

function main() {
  const { values: { chapter } } = parseArgs({ options: { chapter: { type: 'string', multiple: true } } });
  if (!chapter?.length || chapter.some(scope => !/^[a-z0-9_-]+\/\d{3}$/u.test(scope))) {
    throw new Error('Usage: --chapter BOOK/NNN [--chapter BOOK/NNN ...]');
  }
  const results = [...new Set(chapter)].map(scope => {
    const packet = buildDateAuditPacket(...scope.split('/'));
    const report = readJson(path.join(PEOPLE_DIR, 'date-audits', scope + '.json'));
    if (report.book !== packet.book || report.chapter !== packet.chapter ||
        report.sourceHash !== packet.sourceHash || report.extractionHash !== packet.extractionHash) {
      throw new Error(`Date report does not match the current source and extraction for ${scope}`);
    }
    return { scope, ...inspectDateWitnessOverlap(packet, report.itemChecks) };
  });
  console.log(JSON.stringify(results, null, 2));
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
