#!/usr/bin/env node

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { linkSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { Agent } from '@cursor/sdk';
import { loadDotenv } from './load-dotenv.mjs';
import { REPO_ROOT } from './lib/people-content.mjs';
import { identityArtifactHash } from './lib/people-identity-artifacts.mjs';

const digest = bytes => `sha256:${identityArtifactHash(bytes)}`;
const terminalFailure = new Set(['error', 'cancelled', 'canceled']);
const maxJobs = 12;
const maxConcurrentReads = 4;

function readBoundRun(directory) {
  const read = name => readFileSync(path.join(directory, name));
  const binding = JSON.parse(read('binding.json'));
  const handle = JSON.parse(read('provider-handle.json'));
  const actor = binding.reviewerAgentId ?? binding.actorAgentId ?? binding.agentId;
  assert(/^bc-[0-9a-f-]+$/u.test(actor) && handle.actor === actor &&
    /^run-[0-9a-f-]+$/u.test(handle.runId), 'Cursor handle does not match the sealed actor');
  assert.deepEqual(handle.scope, binding.scope, 'Cursor handle scope differs from the binding');
  assert(typeof binding.challenge === 'string' && binding.challenge.length > 0 &&
    handle.challenge === binding.challenge, 'Cursor handle challenge differs from the binding');
  assert.equal(digest(read('prompt.txt')), binding.promptSha256, 'Prompt differs from the bound bytes');
  if (binding.sourcePacketSha256) {
    assert.equal(digest(read('source-packet.json')), binding.sourcePacketSha256, 'Source packet differs');
    assert.equal(digest(read('transport.json')), binding.transportSha256, 'Transport differs');
  } else {
    assert.equal(digest(read('packet.json')), binding.packetSha256, 'Work packet differs');
  }
  return { directory, scope: handle.scope, actor, runId: handle.runId };
}

function stageExactReturn(directory, bytes) {
  const file = path.join(directory, 'exact-provider-result.txt');
  const temp = path.join(directory, `.cursor-return-${randomUUID()}.tmp`);
  try {
    writeFileSync(temp, bytes, { flag: 'wx', mode: 0o600 });
    try {
      linkSync(temp, file);
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
      assert(readFileSync(file).equals(bytes), 'Existing exact return differs from Cursor bytes');
    }
  } finally {
    rmSync(temp, { force: true });
  }
}

export async function collectPeopleCursorReturns(directories, { stage = false, getRun }) {
  assert(directories.length > 0 && directories.length <= maxJobs, `Supply 1 to ${maxJobs} sealed job directories`);
  const jobs = directories.map(directory => readBoundRun(path.resolve(directory)));
  assert.equal(new Set(jobs.map(job => job.runId)).size, jobs.length, 'The same Cursor run was supplied twice');
  const results = [];
  for (let start = 0; start < jobs.length; start += maxConcurrentReads) {
    const batch = jobs.slice(start, start + maxConcurrentReads);
    const outcomes = await Promise.allSettled(batch.map(async job => {
      const run = await getRun(job);
      assert(run.id === job.runId && run.agentId === job.actor, 'Cursor returned a different run or actor');
      if (run.status === 'running' || terminalFailure.has(run.status)) return { ...job, status: run.status };
      assert.equal(run.status, 'finished', 'Unknown Cursor status');
      assert(typeof run.result === 'string' && run.result.trim(), 'Finished Cursor run has no exact return');
      const bytes = Buffer.from(run.result);
      if (stage) stageExactReturn(job.directory, bytes);
      return { ...job, status: run.status, bytes: bytes.length, rawSha256: digest(bytes), staged: stage };
    }));
    results.push(...outcomes.map((outcome, index) => outcome.status === 'fulfilled' ? outcome.value : {
      ...batch[index], status: 'unverified', error: String(outcome.reason?.message ?? outcome.reason),
    }));
  }
  return results;
}

async function main() {
  const { values } = parseArgs({ options: {
    job: { type: 'string', multiple: true }, stage: { type: 'boolean' },
  } });
  loadDotenv(REPO_ROOT);
  const apiKey = process.env.CURSOR_API_KEY;
  assert(apiKey, 'Cursor cloud API key is unavailable');
  const results = await collectPeopleCursorReturns(values.job ?? [], {
    stage: values.stage,
    async getRun({ actor, runId }) {
      let timeout;
      try {
        return await Promise.race([
          Agent.getRun(runId, { runtime: 'cloud', agentId: actor, apiKey }),
          new Promise((_, reject) => {
            timeout = setTimeout(() => reject(new Error('Cursor run read timed out')), 15000);
          }),
        ]);
      } finally {
        clearTimeout(timeout);
      }
    },
  });
  console.log(JSON.stringify({ results, grantsApproval: false }, null, 2));
  if (results.some(result => result.status === 'unverified' || terminalFailure.has(result.status))) process.exitCode = 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
