import assert from 'node:assert/strict';
import { test } from 'node:test';
import { auditPeopleChapterAccess } from './audit-people-chapter-access.mjs';

const at = seconds => `2026-12-07T00:00:${String(seconds).padStart(2, '0')}Z`;
const read = (seconds, edits = {}) => ({
  at: at(seconds), agentId: 'active-owner', role: 'owner', operation: 'read',
  artifact: 'draft:extraction', pointer: '/claims', revision: 10, offset: 0, ...edits,
});
const journal = (...events) => events.map(event => JSON.stringify(event)).join('\n') + '\n';
const run = (runId, start, end) => ({
  runId, agentId: 'active-owner', role: 'owner', startedAt: at(start), endedAt: at(end),
});

test('counts repeated page attempts only with exact revision, offset, route and agent', () => {
  const report = auditPeopleChapterAccess(journal(
    read(1), read(2), read(3, { offset: 16_000 }), read(4, { revision: 11 }),
    read(5, { agentId: 'retained-owner' }), read(6, { metadataOnly: true }),
    read(7, { revision: undefined, offset: undefined, pointer: '/claims/length' }),
    read(8, { offset: undefined }),
  ));
  assert.deepEqual(report.byRole.owner, {
    calls: 8, reads: 8, metadataReads: 1, rootReads: 0, lengthPointerReads: 1,
    fullReadsWithPageIdentity: 5, fullReadsWithoutPageIdentity: 2,
    repeatedPageAttempts: 1, distinctPageAttempts: 4,
    topRepeatedRoutes: [{ artifact: 'draft:extraction', pointer: '/claims', count: 1 }],
  });
});

test('attributes each attempt to at most one provider run and excludes cross-run repeats', () => {
  const report = auditPeopleChapterAccess(journal(
    read(0), read(1), read(2), read(3, { role: 'reviewer' }), read(4),
  ), [run('second', 2, 4), run('first', 0, 2)]);
  assert.deepEqual(report.byRun.map(({ runId, calls, repeatedPageAttempts }) =>
    [runId, calls, repeatedPageAttempts]), [['first', 2, 1], ['second', 1, 0]]);
  assert.equal(report.byRole.owner.repeatedPageAttempts, 3);
  assert.equal(report.unassignedCalls, 2);
});

test('rejects ambiguous run windows and malformed journal lines', () => {
  assert.throws(() => auditPeopleChapterAccess('', [run('first', 1, 4), run('second', 3, 5)]),
    /Overlapping run windows/u);
  assert.throws(() => auditPeopleChapterAccess(journal(read(1)) + '{\n'), /JSON on line 2/u);
  assert.throws(() => auditPeopleChapterAccess(journal(read(1, { offset: -1 }))), /event on line 1/u);
});

test('reports unknown repetition for a historical journal with no page identity', () => {
  const report = auditPeopleChapterAccess(journal(read(1, { revision: undefined, offset: undefined })));
  assert.equal(report.byRole.owner.fullReadsWithoutPageIdentity, 1);
  assert.equal(report.byRole.owner.repeatedPageAttempts, null);
});

test('measures returned bytes across revision changes without counting rejected or unknown calls', () => {
  const page = { readOutcome: 'returned', responseBytes: 287, textBytes: 90, pageHash: `sha256:${'a'.repeat(64)}` };
  const report = auditPeopleChapterAccess(journal(
    read(1, page), read(2, { ...page, revision: 11 }), read(3, { readOutcome: 'rejected', artifact: undefined }),
    read(4, { readOutcome: 'returned', metadataOnly: true, responseBytes: 120 }), read(5),
  ), [run('first', 1, 2), run('second', 2, 6)]);
  assert.deepEqual(report.byRole.owner.readResponses, {
    returned: 3, rejected: 1, unmeasured: 1, responseBytes: 694, textBytes: 180, repeatedTextBytes: 90,
  });
  assert.deepEqual(report.byRun.map(row => row.readResponses.repeatedTextBytes), [0, 0]);
  assert.throws(() => auditPeopleChapterAccess(journal(read(1, { ...page, responseBytes: 1 }))), /Invalid access journal event/);
});

test('distinguishes exact pointer batches from each other and from root reads', () => {
  const pointers = ['/claims/1', '/claims/2'];
  const report = auditPeopleChapterAccess(journal(
    read(1, { pointer: undefined, pointers }),
    read(2, { pointer: undefined, pointers: ['/claims/3'] }),
    read(3, { pointer: undefined, pointers }),
    read(4, { pointer: undefined }),
  ));
  assert.equal(report.byRole.owner.rootReads, 1);
  assert.equal(report.byRole.owner.distinctPageAttempts, 3);
  assert.deepEqual(report.byRole.owner.topRepeatedRoutes, [{ artifact: 'draft:extraction', pointers, count: 1 }]);
});
