import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'chapter-review-audit-test-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const write = (name, value) => {
    const file = join(dir, name + '.json');
    const bytes = Buffer.from(JSON.stringify(value));
    writeFileSync(file, bytes);
    return { file, sha256: 'sha256:' + createHash('sha256').update(bytes).digest('hex') };
  };
  const pin = write('packet', {
    book: 'jinshu', chapter: '074', sourceHash: 'source-hash', extractionHash: 'extraction-hash',
    units: [{ id: 's0001', zh: '王蘊' }, { id: 's0002', zh: '桓沖' }],
    items: [{ id: 'claim-1' }], people: [{ id: 'p001' }],
  });
  write('job', { book: 'jinshu', chapter: '074', revision: 8, reviewPacketArtifacts: [{ id: 'date', kind: 'native-date-packet' }], artifacts: [{ id: 'date', ...pin }] });
  write('identity-review', {});
  write('editorial', {});
  write('date-report', {});
  const run = () => spawnSync(process.execPath, [fileURLToPath(new URL('audit-people-review-draft.mjs', import.meta.url)), '--job', dir], { encoding: 'utf8' });
  return { write, run };
}

test('diagnoses invalid fields without counting placeholders as accepted evidence', t => {
  const { write, run } = fixture(t);
  write('date-report', {
    sourceHash: 'old-source', reviewedUnits: '["s0001","s0002"]',
    itemChecks: [{ id: 'claim-1', evidence: [{ unit: 's0001', quote: '王韻' }] }, { id: 'claim-1', evidence: [] }],
    personChecks: [{ id: 'p002', evidence: [{ unit: 's0002', quote: '桓沖' }] }],
  });
  write('editorial', { schemaVersion: 3, reviewer: { agentId: 'reviewer', independent: true }, decisions: [
    { repairId: 'r1', decision: 'reject', reason: '', sourceWitness: null },
    { repairId: 'r2', decision: 'accept', after: 'wrong shape', sourceWitness: { source: 'chapter-text', citation: 's0001', excerpt: '王韻' } },
  ] });
  const result = run();
  assert.equal(result.status, 1, result.stderr);
  const report = JSON.parse(result.stdout);
  assert.equal(report.pendingEditorialRows, 1);
  assert.equal(report.approvalGranted, false);
  assert.deepEqual(report.issues.map(issue => issue.issue), [
    'stale-packet-hash', 'expected-array', 'non-verbatim-Chinese-quotation', 'duplicate-id', 'missing-witness', 'unknown-id',
    'unsupported-fields', 'short-reason', 'accept-after-must-be-null', 'non-verbatim-Chinese-quotation',
  ]);
});

test('a clean partial draft retains its explicit remaining row count', t => {
  const { write, run } = fixture(t);
  write('date-report', { reviewedUnits: ['s0001'], itemChecks: [
    { id: 'claim-1', evidence: [{ unit: 's0001', quote: '王蘊' }] },
  ], personChecks: [] });
  const result = run();
  assert.equal(result.status, 0, result.stderr);
  const report = JSON.parse(result.stdout);
  assert.deepEqual(report.counts['date.reviewedUnits'], { saved: 1, expected: 2 });
  assert.deepEqual(report.counts['date.personChecks'], { saved: 0, expected: 1 });
  assert.equal(report.approvalGranted, false);
});

test('a changed packet fails its hash check before any diagnostic can pass', t => {
  const { write, run } = fixture(t);
  write('packet', {});
  const result = run();
  assert.equal(result.status, 1);
  assert.match(result.stderr, /Native date packet changed/);
});

test('reports approvals out of component order with no edit to the draft', t => {
  const { write, run } = fixture(t);
  write('extraction', { schemaVersion: 2, translationRepairs: [[], [], []] });
  const accept = id => ({
    repairId: 'jinshu:074:r' + id, decision: 'accept', reason: 'Independent source judgment', after: null,
  });
  const earlier = { decisions: [accept('0001'), accept('0002')] };
  const later = { decisions: [accept('0003')] };
  write('editorial', { schemaVersion: 4, reviews: [later, earlier] });
  const outOfOrder = run();
  assert.equal(outOfOrder.status, 1, outOfOrder.stderr);
  assert.deepEqual(JSON.parse(outOfOrder.stdout).issues, [
    { field: 'editorial.reviews', id: 'jinshu:074:r0003', issue: 'component-order' },
  ]);
  write('editorial', { schemaVersion: 4, reviews: [earlier, later] });
  const ordered = run();
  assert.equal(ordered.status, 0, ordered.stderr);
});
