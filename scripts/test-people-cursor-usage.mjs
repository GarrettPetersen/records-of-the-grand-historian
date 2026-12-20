import assert from 'node:assert/strict';
import test from 'node:test';
import { reconcileFreshChapterCursorUsage, reconcilePeopleCursorUsage } from './reconcile-people-cursor-usage.mjs';

const agentId = 'bc-00000000-0000-0000-0000-000000000001';
const boundRun = 'run-00000000-0000-0000-0000-000000000001';
const unboundRun = 'run-00000000-0000-0000-0000-000000000002';
const binding = { agentId, runId: boundRun, scopes: ['jinshu/056'], role: 'owner' };
const input = { schemaVersion: 1, runs: [binding] };

test('uses exact usage once per bound run and reports agent-list discrepancies and unbound usage', async () => {
  const requests = [];
  const actual = await reconcilePeopleCursorUsage({ ...input, runs: [binding, binding] }, async (agent, runId) => {
    requests.push([agent, runId]);
    if (runId) return { runs: [{
      runId,
      usage: { totalTokens: 110, inputTokens: 8, outputTokens: 2, cacheReadTokens: 96, cacheWriteTokens: 4 },
      cost: { rawCostCents: 1.4, chargedCents: 0 },
    }] };
    return { runs: [
      { runId: boundRun, usage: { totalTokens: 100, inputTokens: 6, outputTokens: 2, cacheReadTokens: 92, cacheWriteTokens: 0 }, cost: { rawCostCents: 1, chargedCents: 0 } },
      { runId: unboundRun, usage: { totalTokens: 70 } },
    ] };
  });
  assert.deepEqual(requests, [[agentId, undefined], [agentId, boundRun]]);
  assert.deepEqual(actual.totals.totalTokens, { observed: 110, reportedRuns: 1, expectedRuns: 1 });
  assert.equal(actual.totals.cacheWriteTokens.observed, 4);
  assert.equal(actual.scopeTotals[0].totals.rawCostCents.observed, 1.4);
  assert.equal(actual.runs[0].agentListMetrics.totalTokens, 100);
  assert.deepEqual(actual.runs[0].differingMetrics, ['totalTokens', 'inputTokens', 'cacheReadTokens', 'cacheWriteTokens', 'rawCostCents']);
  assert.equal(actual.unattributed[0].runId, unboundRun);
  assert.equal(actual.unattributedTotals.totalTokens.observed, 70);
  assert.equal(actual.includedAllowanceUsed, null);
});

test('leaves missing exact metrics unknown even when the agent list reports a value', async () => {
  const result = await reconcilePeopleCursorUsage(input, async (_agent, runId) => runId
    ? { runs: [{ runId, cost: { chargedCents: 0 } }] }
    : { runs: [{ runId: boundRun, usage: { totalTokens: 100 } }] });
  assert.deepEqual(result.totals.totalTokens, { observed: null, reportedRuns: 0, expectedRuns: 1 });
  assert.equal(result.totals.chargedCents.observed, 0);
  assert.equal(result.runs[0].agentListMetrics.totalTokens, 100);
});

const freshJob = {
  schemaVersion: 1,
  id: 'jinshu-056-fixture',
  book: 'jinshu',
  chapter: '056',
  lane: 'cursor-sdk',
  initialState: 'unstarted-private-draft',
  canonicalExtractionAbsent: true,
  initialCanonicalState: { extractionByteHash: null },
  authors: [agentId],
  ownerAgentId: agentId,
  ownerRunId: boundRun,
  dispatch: { owner: { lane: 'cursor-sdk', state: 'sent', runId: boundRun } },
};

test('fresh chapter usage includes earlier owner runs and a distinct reviewer', async () => {
  const reviewAgentId = 'bc-00000000-0000-0000-0000-000000000004';
  const reviewerRunId = 'run-00000000-0000-0000-0000-000000000003';
  const job = {
    ...freshJob, status: 'published', reviewAgentId, reviewerRunId,
    dispatch: {
      owner: { ...freshJob.dispatch.owner, state: 'returned' },
      reviewer: { lane: 'cursor-sdk', state: 'returned', runId: reviewerRunId },
    },
  };
  const rows = {
    [agentId]: [{ runId: unboundRun }, { runId: boundRun }],
    [reviewAgentId]: [{ runId: reviewerRunId }],
  };
  const requests = [];
  const result = await reconcileFreshChapterCursorUsage(job, async (agent, run) => {
    requests.push([agent, run]);
    return run ? { runs: [{ runId: run, usage: { totalTokens: 100 } }] } : { runs: rows[agent] };
  });
  assert.deepEqual(result.runs.map(row => [row.runId, row.role]), [
    [unboundRun, 'owner'], [boundRun, 'owner'], [reviewerRunId, 'reviewer'],
  ]);
  assert.equal(requests.filter(([, run]) => !run).length, 2);
  assert.deepEqual(result.totals.totalTokens, { observed: 300, reportedRuns: 3, expectedRuns: 3 });
  assert.equal(result.scope, 'jinshu/056');
  assert.equal(result.reviewerDispatched, true);
  assert.deepEqual(result.unreconciledAuthorIds, []);
  assert.equal(result.includedAllowanceUsed, null);
});

test('fresh usage rejects retained jobs and a latest dispatch missing from the provider list', async () => {
  await assert.rejects(reconcileFreshChapterCursorUsage({ ...freshJob, initialState: 'recovery-private-draft' },
    async () => assert.fail('Retained jobs need explicit run bindings')), /sealed canonical absence/);
  await assert.rejects(reconcileFreshChapterCursorUsage(freshJob,
    async () => ({ runs: [{ runId: unboundRun }] })), /has not reported usage for the recorded owner run/);
});

test('fresh usage reports additional authors without charging them to the owner', async () => {
  const childId = 'bc-00000000-0000-0000-0000-000000000005';
  const result = await reconcileFreshChapterCursorUsage({ ...freshJob, authors: [agentId, childId] },
    async (agent, runId) => {
      assert.equal(agent, agentId);
      return runId ? { runs: [{ runId, usage: { totalTokens: 100 } }] } : { runs: [{ runId: boundRun }] };
    });
  assert.deepEqual(result.unreconciledAuthorIds, [childId]);
  assert.equal(result.totals.totalTokens.observed, 100);
});


test('exact usage rejects a response attributed to a different provider run', async () => {
  await assert.rejects(reconcilePeopleCursorUsage(input, async (_agent, runId) => runId
    ? { runs: [{ runId: unboundRun, usage: { totalTokens: 10 } }] }
    : { runs: [{ runId: boundRun }] }), /wrong run/);
});
