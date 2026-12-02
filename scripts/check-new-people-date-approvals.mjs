import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { REPO_ROOT, readJson } from './lib/people-content.mjs';
import { buildDateAuditPacket, dateAuditReferencesCurrent, validateNewDateAuditReport } from './lib/people-date-audit.mjs';

function chapterDateApprovalTargets(changedReports, installedIdentityReviews) {
  const targets = new Map();
  for (const [files, pattern, requireApproval] of [
    [changedReports, /^data\/people\/date-audits\/([a-z0-9_-]+)\/(\d{3})\.json$/u, false],
    [installedIdentityReviews, /^data\/people\/identity-reviews\/([a-z0-9_-]+)\/(\d{3})\.json$/u, true],
  ]) {
    for (const file of files) {
      const match = pattern.exec(file);
      if (!match) continue;
      const [, book, chapter] = match;
      targets.set(book + '/' + chapter, { book, chapter, requireApproval });
    }
  }
  return [...targets.values()];
}

function checkChapterDateApprovals(targets) {
  const errors = [];
  let checked = 0;
  for (const { book, chapter, requireApproval } of targets) {
    try {
      const report = readJson(path.join(REPO_ROOT, 'data', 'people', 'date-audits', book, chapter + '.json'));
      if (report.status !== 'audited') {
        if (requireApproval) throw new Error('A new identity review requires a current independent date approval');
        continue;
      }
      validateNewDateAuditReport(report, buildDateAuditPacket(book, chapter));
      if (!dateAuditReferencesCurrent(report)) throw new Error('Independent date reference changed or quotation is unsupported');
      checked++;
    } catch (error) {
      errors.push(book + '/' + chapter + ': ' + error.message);
    }
  }
  if (errors.length) throw new Error('Release chronology approvals failed validation:\n' + errors.join('\n'));
  return checked;
}

function main() {
  const { values: { base } } = parseArgs({ options: { base: { type: 'string' } } });
  if (!/^[a-f0-9]{40}$/u.test(base ?? '') || /^0+$/u.test(base)) {
    throw new Error('An exact approval comparison commit is required');
  }
  const changed = (folder, filter) => execFileSync('git', ['diff', '--name-only', '-z', '--no-renames',
    '--diff-filter=' + filter, base, 'HEAD', '--', folder], { cwd: REPO_ROOT, encoding: 'utf8' }).split('\0').filter(Boolean);
  const targets = chapterDateApprovalTargets(
    changed('data/people/date-audits', 'AM'), changed('data/people/identity-reviews', 'A'));
  console.log('Validated ' + checkChapterDateApprovals(targets) + ' release chronology approvals.');
}

main();
