import { execFileSync } from 'node:child_process';
import { parseArgs } from 'node:util';
import path from 'node:path';
import { PEOPLE_DIR, REPO_ROOT, readJson } from './lib/people-content.mjs';
import { buildDateAuditPacket, dateAuditReferencesCurrent, validateNewDateAuditReport } from './lib/people-date-audit.mjs';
import { validateSharedDeathWitnesses } from './screen-people-shared-death-witnesses.mjs';

const { values: { base } } = parseArgs({ options: { base: { type: 'string' } } });
if (!/^[a-f0-9]{40}$/u.test(base ?? '') || /^0+$/u.test(base)) {
  throw new Error('An exact approval comparison commit is required');
}
const changed = execFileSync('git', ['diff', '--name-only', '-z', '--no-renames', '--diff-filter=AM',
  base, 'HEAD', '--', 'data/people/date-audits'], { cwd: REPO_ROOT, encoding: 'utf8' });
const errors = [];
let checked = 0;
for (const relative of changed.split('\0').filter(Boolean)) {
  const match = /^data\/people\/date-audits\/([a-z0-9_-]+)\/(\d{3})\.json$/u.exec(relative);
  if (!match) continue;
  const [, book, chapter] = match;
  const report = readJson(path.join(REPO_ROOT, relative));
  if (report.status !== 'audited') continue;
  try {
    const extraction = readJson(path.join(PEOPLE_DIR, 'extractions', book, `${chapter}.json`));
    validateNewDateAuditReport(report, buildDateAuditPacket(book, chapter, { extraction }));
    if (!dateAuditReferencesCurrent(report)) throw new Error('Independent date reference changed or quotation is unsupported');
    validateSharedDeathWitnesses(extraction, report);
    checked++;
  } catch (error) {
    errors.push(`${book}/${chapter}: ${error.message}`);
  }
}
if (errors.length) throw new Error(`Changed chronology approvals failed validation:\n${errors.join('\n')}`);
console.log(`Validated ${checked} changed chronology approvals.`);
