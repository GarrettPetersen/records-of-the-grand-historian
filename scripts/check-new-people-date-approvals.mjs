import { execFileSync } from 'node:child_process';
import { parseArgs } from 'node:util';
import path from 'node:path';
import { REPO_ROOT, readJson } from './lib/people-content.mjs';
import { buildDateAuditPacket, dateAuditReferencesCurrent, validateNewDateAuditReport } from './lib/people-date-audit.mjs';
import { peopleDigest } from './lib/people-identity-seal.mjs';

const git = args => execFileSync('git', args, { cwd: REPO_ROOT, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 });
const { values: { base, 'site-status': siteStatus } } = parseArgs({
  options: { base: { type: 'string' }, 'site-status': { type: 'string' } },
});
if (!/^[a-f0-9]{40}$/u.test(base ?? '') || /^0+$/u.test(base)) {
  throw new Error('An exact approval comparison commit is required');
}

const inputPath = /^data\/(?:(people\/(?:date-audits|extractions|editorial-decisions|identity-reviews))\/)?([a-z0-9_-]+)\/(\d{3})\.json$/u;
const gateField = new Map([
  ['people/date-audits', 'dateAudit'], ['people/extractions', 'extraction'],
  ['people/editorial-decisions', 'editorial'], ['people/identity-reviews', 'identityReview'],
]);
const changed = git(['diff', '--name-only', '-z', '--no-renames', base, 'HEAD', '--', 'data']).split('\0').filter(Boolean);
const scopes = new Map();
if (siteStatus) {
  const status = readJson(path.resolve(REPO_ROOT, siteStatus));
  if (!status.published || status.preview || status.certificate?.kind !== 'certified-website-people' ||
      !Array.isArray(status.certificate.gates) || !status.certificate.gates.length) {
    throw new Error('Expected a certified publication status with chapter gates');
  }
  for (const gate of status.certificate.gates) {
    const key = [gate.book, gate.chapter].join('/');
    if (!/^[a-z0-9_-]+\/\d{3}$/u.test(key) || scopes.has(key)) {
      throw new Error('Invalid or duplicate certified chapter gate: ' + key);
    }
    scopes.set(key, gate);
  }
}
const selected = new Map();
for (const relative of changed) {
  const match = inputPath.exec(relative);
  if (!match) continue;
  const [, kind, book, chapter] = match;
  const key = [book, chapter].join('/');
  if (!siteStatus) {
    if (kind === 'people/date-audits' && git(['ls-tree', 'HEAD', '--', relative])) selected.set(key, [book, chapter]);
    continue;
  }
  const gate = scopes.get(key);
  if (!gate) continue;
  const field = kind ? gateField.get(kind) : 'source';
  const current = git(['ls-tree', 'HEAD', '--', relative]) ? JSON.parse(git(['show', 'HEAD:' + relative])) : null;
  if (gate[field] !== peopleDigest(current)) throw new Error(key + ': site gate does not match HEAD ' + field);
  const prior = git(['ls-tree', base, '--', relative]) ? JSON.parse(git(['show', base + ':' + relative])) : null;
  if (gate[field] !== peopleDigest(prior)) selected.set(key, [book, chapter]);
}
const errors = [];
let checked = 0;
for (const [key, [book, chapter]] of selected) {
  try {
    const relative = path.posix.join('data/people/date-audits', book, chapter + '.json');
    const report = readJson(path.join(REPO_ROOT, relative));
    if (!siteStatus && report.status !== 'audited') continue;
    if (siteStatus && (report.status !== 'audited' || peopleDigest(report) !== scopes.get(key).dateAudit)) {
      throw new Error('Certified chapter requires its exact current date report');
    }
    validateNewDateAuditReport(report, buildDateAuditPacket(book, chapter));
    if (!dateAuditReferencesCurrent(report)) throw new Error('Independent date reference changed or quotation is unsupported');
    checked++;
  } catch (error) {
    errors.push(key + ': ' + error.message);
  }
}
if (errors.length) throw new Error('Changed chronology approvals failed validation:\n' + errors.join('\n'));
console.log('Validated ' + checked + (siteStatus ? ' chronology approvals for changed certified chapters.' : ' changed chronology approvals.'));
