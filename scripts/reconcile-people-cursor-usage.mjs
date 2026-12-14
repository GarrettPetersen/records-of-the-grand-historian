#!/usr/bin/env node
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadDotenv } from './load-dotenv.mjs';

const metricNames = [
  'totalTokens', 'inputTokens', 'outputTokens', 'cacheReadTokens', 'cacheWriteTokens',
  'rawCostCents', 'chargedCents',
];
const uuid = '[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}';
const agentPattern = new RegExp(`^bc-${uuid}$`, 'u');
const runPattern = new RegExp(`^run-${uuid}$`, 'u');

function bindingsFrom(input) {
  if (input?.schemaVersion !== 1 || !Array.isArray(input.runs) || !input.runs.length) {
    throw new Error('Expected schemaVersion 1 and a nonempty runs array');
  }
  const bindings = new Map();
  for (const { agentId, runId, scopes, role } of input.runs) {
    if (!agentPattern.test(agentId) || !runPattern.test(runId) || !['owner', 'reviewer'].includes(role)
      || !Array.isArray(scopes) || !scopes.length || scopes.some(scope => !/^[a-z0-9_]+\/\d{3}$/u.test(scope))) {
      throw new Error('Every run needs a Cursor agent ID, run ID, role, and chapter scopes');
    }
    const binding = { agentId, runId, scopes: [...new Set(scopes)].sort(), role };
    const existing = bindings.get(runId);
    if (existing && JSON.stringify(existing) !== JSON.stringify(binding)) {
      throw new Error(`Conflicting scope, role, or agent for ${runId}`);
    }
    bindings.set(runId, binding);
  }
  return [...bindings.values()];
}

function aggregate(runs) {
  return Object.fromEntries(metricNames.map(name => {
    const reported = runs.map(run => run.metrics?.[name]).filter(Number.isFinite);
    return [name, {
      observed: reported.length ? reported.reduce((sum, value) => sum + value, 0) : null,
      reportedRuns: reported.length,
      expectedRuns: runs.length,
    }];
  }));
}

function usageMetrics(row, runId) {
  if (!row) return null;
  return Object.fromEntries(metricNames.map(name => {
    const value = (name.endsWith('Tokens') ? row.usage : row.cost)?.[name];
    if (value != null && (!Number.isFinite(value) || value < 0)) {
      throw new Error(`Invalid ${name} for ${runId}`);
    }
    return [name, value ?? null];
  }));
}

function exactRunMetrics(response, runId) {
  if (response == null) return null;
  if (!Array.isArray(response.runs)) throw new Error(`Exact usage response has no run binding for ${runId}`);
  if (!response.runs.length) return null;
  if (response.runs.length !== 1 || response.runs[0].runId !== runId) {
    throw new Error(`Exact usage response identifies the wrong run for ${runId}`);
  }
  const metrics = usageMetrics(response.runs[0], runId);
  const totals = usageMetrics(response, runId);
  for (const name of metricNames) {
    if (metrics[name] !== null && totals[name] !== null && metrics[name] !== totals[name]) {
      throw new Error(`Conflicting exact ${name} for ${runId}`);
    }
  }
  return metrics;
}

export async function reconcilePeopleCursorUsage(input, getUsage) {
  const bindings = bindingsFrom(input);
  const byAgent = Map.groupBy(bindings, binding => binding.agentId);
  const reports = [];
  for (const [agentId, assigned] of byAgent) {
    const provider = await getUsage(agentId);
    if (!Array.isArray(provider?.runs)) throw new Error(`Missing provider usage list for ${agentId}`);
    const usageByRun = new Map();
    for (const row of provider.runs) {
      if (!runPattern.test(row.runId) || usageByRun.has(row.runId)) {
        throw new Error(`Invalid or duplicate provider run ID for ${agentId}`);
      }
      usageByRun.set(row.runId, row);
    }
    const runs = [];
    for (const binding of assigned) {
      const { runId } = binding;
      const exact = await getUsage(agentId, runId);
      const metrics = exactRunMetrics(exact, runId);
      const agentListMetrics = usageMetrics(usageByRun.get(runId), runId);
      const differingMetrics = metrics && agentListMetrics
        ? metricNames.filter(name => metrics[name] !== agentListMetrics[name]) : [];
      runs.push({ ...binding, metrics, agentListMetrics, differingMetrics });
    }
    const assignedIds = new Set(assigned.map(binding => binding.runId));
    const unattributed = [...usageByRun.keys()].filter(id => !assignedIds.has(id));
    reports.push({ runs, unattributed: unattributed.map(runId => ({
      agentId, runId, metrics: usageMetrics(usageByRun.get(runId), runId),
    })) });
  }
  const runs = reports.flatMap(report => report.runs);
  const unattributed = reports.flatMap(report => report.unattributed);
  const assignedRuns = new Map(runs.map(run => [run.runId, run]));
  const unattributedIds = new Set();
  for (const run of unattributed) {
    if (assignedRuns.has(run.runId) || unattributedIds.has(run.runId)) {
      throw new Error(`Provider run appeared under multiple agents: ${run.runId}`);
    }
    unattributedIds.add(run.runId);
  }
  const groups = Map.groupBy(runs, run => run.scopes.join(','));
  return {
    schemaVersion: 1,
    observedAt: new Date().toISOString(),
    totals: aggregate(runs),
    scopeTotals: [...groups.values()].map(group => ({ scopes: group[0].scopes, totals: aggregate(group) })),
    runs,
    unattributed,
    unattributedTotals: aggregate(unattributed),
    includedAllowanceUsed: null,
  };
}

export async function reconcileFreshChapterCursorUsage(job, getUsage) {
  const scope = `${job?.book}/${job?.chapter}`;
  if (job?.schemaVersion !== 1 || job.lane !== 'cursor-sdk' ||
      job.initialState !== 'unstarted-private-draft' || job.canonicalExtractionAbsent !== true ||
      job.initialCanonicalState?.extractionByteHash !== null ||
      !/^[a-z0-9_]+\/\d{3}$/u.test(scope) || typeof job.id !== 'string' ||
      !job.id.startsWith(scope.replace('/', '-') + '-')) {
    throw new Error('Expected a fresh Cursor chapter job with sealed canonical absence');
  }
  if (!Array.isArray(job.authors) || !job.authors.includes(job.ownerAgentId) ||
      (job.reviewAgentId && job.authors.includes(job.reviewAgentId))) {
    throw new Error('Fresh chapter job lacks distinct owner and independent reviewer provenance');
  }

  const agents = [['owner', job.ownerAgentId]];
  if (job.reviewAgentId) agents.push(['reviewer', job.reviewAgentId]);
  const snapshots = new Map();
  const runs = [];
  for (const [role, agentId] of agents) {
    const dispatch = job.dispatch?.[role];
    const currentRun = job[role + 'RunId'];
    if (!agentPattern.test(agentId) || dispatch?.lane !== 'cursor-sdk' || !['sent', 'returned'].includes(dispatch.state) ||
        dispatch.runId !== currentRun || !runPattern.test(currentRun)) {
      throw new Error(`Missing exact Cursor dispatch receipt for the fresh chapter ${role}`);
    }
    const snapshot = await getUsage(agentId);
    if (!Array.isArray(snapshot?.runs) || !snapshot.runs.some(row => row.runId === currentRun)) {
      throw new Error(`Cursor has not reported usage for the recorded ${role} run ${currentRun}`);
    }
    snapshots.set(agentId, snapshot);
    for (const { runId } of snapshot.runs) runs.push({ agentId, runId, role, scopes: [scope] });
  }
  const receipt = await reconcilePeopleCursorUsage({ schemaVersion: 1, runs },
    (agentId, runId) => runId ? getUsage(agentId, runId) : snapshots.get(agentId));
  const unreconciledAuthorIds = [...new Set(job.authors.filter(id => id !== job.ownerAgentId))];
  return { ...receipt, freshChapterJob: job.id, scope, reviewerDispatched: Boolean(job.reviewAgentId),
    unreconciledAuthorIds };
}

async function main(args) {
  const usage = `Usage: node scripts/reconcile-people-cursor-usage.mjs BINDINGS.json
       node scripts/reconcile-people-cursor-usage.mjs --fresh-job JOB.json
Run from the repository root using the coordinator's CURSOR_API_KEY. Outputs JSON to stdout.
Input: {"schemaVersion":1,"runs":[{"agentId":"bc-<UUID>","runId":"run-<UUID>","scopes":["jinshu/053"],"role":"reviewer"}]}
For shared or retained agents, record exact run IDs and all chapter scopes at dispatch.
For a genuinely fresh job, reconcile its dedicated owner and reviewer agents. Additional recorded authors stay explicitly unreconciled until their provider run attribution is proven.
Each scope total groups runs with that exact scope set. Multi-chapter runs stay shared.
Bound totals use exact run responses. Agent-wide rows locate unattributed runs and expose discrepancies with the exact response.
Missing run metrics remain unknown. Charges do not measure included allowance consumption.`;
  if (args.length === 1 && args[0] === '--help') return console.log(usage);
  const fresh = args.length === 2 && args[0] === '--fresh-job';
  if (!fresh && args.length !== 1) throw new Error(usage);
  const input = JSON.parse(await readFile(fresh ? args[1] : args[0], 'utf8'));
  loadDotenv(process.cwd());
  const apiKey = process.env.CURSOR_API_KEY;
  if (!apiKey) throw new Error('CURSOR_API_KEY is required');
  const { Agent } = await import('@cursor/sdk');
  const getUsage = async (agentId, runId) => {
    try {
      return await Agent.getUsage(agentId, { runtime: 'cloud', apiKey, ...(runId ? { runId } : {}) });
    } catch {
      throw new Error(`Cursor usage read failed for ${agentId}${runId ? ` / ${runId}` : ''}`);
    }
  };
  const audit = fresh ? reconcileFreshChapterCursorUsage : reconcilePeopleCursorUsage;
  const receipt = await audit(input, getUsage);
  console.log(JSON.stringify(receipt, null, 2));
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).catch(error => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
