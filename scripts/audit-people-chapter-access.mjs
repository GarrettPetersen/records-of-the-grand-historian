#!/usr/bin/env node
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const roles = ['owner', 'reviewer'];

function newTally() {
  return { calls: 0, reads: 0, metadataReads: 0, rootReads: 0,
    lengthPointerReads: 0, fullReadsWithPageIdentity: 0, fullReadsWithoutPageIdentity: 0,
    repeatedPageAttempts: 0, repeatedRoutes: new Map(), pages: new Set(),
    returned: 0, rejected: 0, responseBytes: 0, textBytes: 0,
    repeatedTextBytes: 0, returnedPages: new Set() };
}

function tallyAccess(tally, event) {
  tally.calls++;
  if (event.operation !== 'read') return;
  tally.reads++;
  const selection = event.pointers ?? event.pointer ?? '';
  if (event.readOutcome === 'returned') {
    tally.returned++;
    tally.responseBytes += event.responseBytes;
    if (event.pageHash) {
      tally.textBytes += event.textBytes;
      const page = JSON.stringify([event.agentId, event.artifact, selection, event.offset, event.pageHash]);
      if (tally.returnedPages.has(page)) tally.repeatedTextBytes += event.textBytes;
      tally.returnedPages.add(page);
    }
  } else if (event.readOutcome === 'rejected') tally.rejected++;
  if (event.pointer?.endsWith('/length')) tally.lengthPointerReads++;
  if (event.metadataOnly === true) {
    tally.metadataReads++;
    return;
  }
  if (selection === '') tally.rootReads++;
  if (!Number.isSafeInteger(event.revision) || !Number.isSafeInteger(event.offset) || !event.agentId || !event.artifact) {
    tally.fullReadsWithoutPageIdentity++;
    return;
  }
  tally.fullReadsWithPageIdentity++;
  const key = JSON.stringify([event.agentId, event.revision, event.artifact, selection, event.offset]);
  if (tally.pages.has(key)) {
    tally.repeatedPageAttempts++;
    const route = JSON.stringify([event.artifact, selection]);
    tally.repeatedRoutes.set(route, (tally.repeatedRoutes.get(route) ?? 0) + 1);
  }
  tally.pages.add(key);
}

function summarize({ pages, repeatedRoutes, returned, rejected, responseBytes, textBytes, repeatedTextBytes, returnedPages, ...counts }) {
  const pageIdentityAvailable = counts.fullReadsWithPageIdentity > 0;
  return { ...counts,
    ...(returned + rejected ? { readResponses: { returned, rejected, unmeasured: counts.reads - returned - rejected,
      responseBytes, textBytes, repeatedTextBytes } } : {}),
    repeatedPageAttempts: pageIdentityAvailable ? counts.repeatedPageAttempts : null,
    distinctPageAttempts: pageIdentityAvailable ? pages.size : null,
    topRepeatedRoutes: [...repeatedRoutes].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .slice(0, 12).map(([route, count]) => {
        const [artifact, selection] = JSON.parse(route);
        return { artifact, ...(Array.isArray(selection) ? { pointers: selection } : { pointer: selection }), count };
      }) };
}

function validReadResponse(event) {
  const { readOutcome, responseBytes, textBytes, pageHash } = event;
  if (readOutcome === undefined || readOutcome === 'rejected') {
    return responseBytes === undefined && textBytes === undefined && pageHash === undefined;
  }
  if (readOutcome !== 'returned' || !Number.isSafeInteger(responseBytes) || responseBytes < 1) return false;
  if (event.metadataOnly === true) return textBytes === undefined && pageHash === undefined;
  return Number.isSafeInteger(textBytes) && textBytes >= 0 && textBytes <= responseBytes &&
    /^sha256:[0-9a-f]{64}$/u.test(pageHash ?? '');
}

function readWindows(input) {
  if (!Array.isArray(input)) throw new Error('Expected an array of run windows');
  const ids = new Set();
  const byActor = new Map();
  for (const { runId, agentId, role, startedAt, endedAt } of input) {
    const start = Date.parse(startedAt), end = Date.parse(endedAt);
    if (!runId || ids.has(runId) || !agentId || !roles.includes(role) ||
        !Number.isFinite(start) || !Number.isFinite(end) || end <= start) {
      throw new Error('Expected unique run IDs, agent IDs, roles, and finite, increasing run times');
    }
    ids.add(runId);
    const actor = JSON.stringify([agentId, role]);
    const windows = byActor.get(actor) ?? [];
    windows.push({ runId, agentId, role, startedAt, endedAt, start, end, tally: newTally() });
    byActor.set(actor, windows);
  }
  for (const windows of byActor.values()) {
    windows.sort((a, b) => a.start - b.start);
    if (windows.some((window, i) => i > 0 && window.start < windows[i - 1].end)) {
      throw new Error(`Overlapping run windows for ${windows[0].agentId} / ${windows[0].role}`);
    }
  }
  return byActor;
}

export function auditPeopleChapterAccess(journal, runWindows = []) {
  const windowsByActor = readWindows(runWindows);
  const roleTallies = new Map(roles.map(role => [role, newTally()]));
  let unassignedCalls = 0;
  const lines = journal.split(/\r?\n/u);
  if (lines.at(-1) === '') lines.pop();
  for (const [index, line] of lines.entries()) {
    let event;
    try {
      event = JSON.parse(line);
    } catch {
      throw new Error(`Invalid access journal JSON on line ${index + 1}`);
    }
    const at = Date.parse(event?.at);
    if (!Number.isFinite(at) || !roleTallies.has(event.role) ||
        typeof event.operation !== 'string' || !event.operation ||
        (event.operation === 'read' && (((typeof event.artifact !== 'string' || !event.artifact) && event.readOutcome !== 'rejected') ||
          !validReadResponse(event) ||
          (event.pointer !== undefined && typeof event.pointer !== 'string') ||
          (event.revision !== undefined && (!Number.isSafeInteger(event.revision) || event.revision < 0)) ||
          (event.offset !== undefined && (!Number.isSafeInteger(event.offset) || event.offset < 0))))) {
      throw new Error(`Invalid access journal event on line ${index + 1}`);
    }
    tallyAccess(roleTallies.get(event.role), event);
    const actor = JSON.stringify([event.agentId, event.role]);
    const window = windowsByActor.get(actor)?.find(w => w.start <= at && at < w.end);
    if (window) tallyAccess(window.tally, event);
    else unassignedCalls++;
  }
  return {
    scope: 'One chapter journal. Counts describe attempts. Response bytes measure host return values when recorded, before provider transport.',
    byRole: Object.fromEntries([...roleTallies].map(([role, tally]) => [role, summarize(tally)])),
    byRun: [...windowsByActor.values()].flat().map(({ start, end, tally, ...window }) =>
      ({ ...window, ...summarize(tally) })),
    unassignedCalls,
  };
}

async function main(args) {
  if (args.length < 1 || args.length > 2) {
    throw new Error('Usage: node scripts/audit-people-chapter-access.mjs ACCESS.jsonl [RUN-WINDOWS.json]');
  }
  const [journalFile, windowsFile] = args;
  const journal = await readFile(journalFile, 'utf8');
  const windows = windowsFile ? JSON.parse(await readFile(windowsFile, 'utf8')) : [];
  console.log(JSON.stringify(auditPeopleChapterAccess(journal, windows), null, 2));
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).catch(error => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
