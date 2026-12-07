import assert from 'node:assert/strict';
import fs from 'node:fs';
import { performance } from 'node:perf_hooks';
import { loadValidatedResolutionDocuments, visitValidatedPeopleCorpus } from './lib/people-corpus.mjs';
import { assertRemotePeopleGeneration } from './lib/people-generation-policy.mjs';
import { resolveAcceptedPeopleClusters } from './lib/people-resolution.mjs';

const output = process.argv[2];
assert(output && process.env.GITHUB_SHA);
assertRemotePeopleGeneration('Full-corpus read schedule measurement');
const members = new Map(), bytesByMember = new Map(), scopes = new Set();
const started = performance.now();
visitValidatedPeopleCorpus(({ extraction, localPeople }) => {
  scopes.add(extraction.book + ':' + extraction.chapter);
  for (const [id, person] of localPeople) {
    members.set(id, { localId: id, claims: person.claims.filter(claim => ['same-person', 'different-person'].includes(claim.predicate)) });
    bytesByMember.set(id, Buffer.byteLength(JSON.stringify(person)));
  }
});
const indexed = performance.now();
const resolution = loadValidatedResolutionDocuments(members);
const { clusters, metrics } = resolveAcceptedPeopleClusters(members, resolution);
assert.equal(metrics.localPeople, members.size);
const resolved = performance.now();
const scopeOf = id => id.slice(0, id.lastIndexOf(':'));
const sourceOrder = (a,b) => a.localPeople[0].localeCompare(b.localPeople[0]);
const scopeOrder = [...scopes].sort();
const ordinal = new Map(scopeOrder.map((scope,i) => [scope,i]));
const decorated = clusters.map(cluster => {
  let low = Infinity, high = -1;
  for (const id of cluster.localPeople) {
    const pos = ordinal.get(scopeOf(id));
    assert(Number.isSafeInteger(pos));
    low = Math.min(low,pos);
    high = Math.max(high,pos);
  }
  return { ...cluster, low, high };
});
function simulateBatches(list, cacheSize, order = sourceOrder, alreadyLoaded = []) {
  const cache = new Map(alreadyLoaded.map(scope => [scope, true]));
  assert(cache.size <= cacheSize);
  let loads = 0, loadedMembers = 0, batch = [];
  const visit = id => {
    loadedMembers++;
    const scope = scopeOf(id);
    if (cache.has(scope)) cache.delete(scope);
    else loads++;
    cache.set(scope,true);
    if (cache.size > cacheSize) cache.delete(cache.keys().next().value);
  };
  const flush = () => { batch.sort().forEach(visit); batch = []; };
  for (const { localPeople } of [...list].sort(order)) {
    if (batch.length && batch.length + localPeople.length > 1024) flush();
    if (localPeople.length > 1024) localPeople.forEach(visit);
    else batch.push(...localPeople);
  }
  if (batch.length) flush();
  return { loads, loadedMembers };
}
function simulateStreaming(list) {
  const touched = new Set();
  const added = new Float64Array(scopes.size), released = new Float64Array(scopes.size);
  const addedMembers = new Int32Array(scopes.size), releasedMembers = new Int32Array(scopes.size);
  for (const group of list) for (const id of group.localPeople) {
    const pos = ordinal.get(scopeOf(id));
    touched.add(pos);
    if (pos >= group.high) continue;
    const bytes = bytesByMember.get(id);
    added[pos] += bytes;
    released[group.high] += bytes;
    addedMembers[pos]++;
    releasedMembers[group.high]++;
  }
  let bytes = 0, members = 0, peakBytes = 0, peakMembers = 0;
  for (let i = 0; i < scopes.size; i++) {
    bytes += added[i] - released[i];
    members += addedMembers[i] - releasedMembers[i];
    peakBytes = Math.max(peakBytes, bytes);
    peakMembers = Math.max(peakMembers, members);
  }
  assert.equal(bytes,0);
  assert.equal(members,0);
  return { loads: touched.size, peakRetainedMembers:peakMembers, peakRetainedSerializedBytes:peakBytes };
}
const sourceSorted = simulateBatches(decorated,4);
assert.equal(sourceSorted.loadedMembers,members.size);
const cacheSizing = [4,8,16,32].map(cacheSize => ({cacheSize,...simulateBatches(decorated,cacheSize)}));
const partitionFirst = simulateBatches(decorated,4,(a,b)=>
  Number(a.low !== a.high) - Number(b.low !== b.high) || sourceOrder(a,b));
const windows = [0,16,32,64,128,256,512,1024,Infinity].map(window => {
  const streaming=[],overflow=[];
  for (const cluster of decorated) (cluster.high-cluster.low<=window?streaming:overflow).push(cluster);
  const stream = simulateStreaming(streaming);
  const remainder = simulateBatches(overflow,4);
  return { maximumSpan: Number.isFinite(window)?window:'unbounded',
    streamingClusters: streaming.length, extraBatchedClusters:overflow.length, ...stream,
    extraBatchedLoads:remainder.loads, totalRecordChapterLoads:stream.loads+remainder.loads };
});
const report = { head:process.env.GITHUB_SHA, sourceChapters:scopes.size, localPeople:members.size,
  canonicalPeople:clusters.length, crossChapterClusters:decorated.filter(row=>row.low!==row.high).length,
  validatedSourceMs:Math.round(indexed-started), resolutionMs:Math.round(resolved-indexed),
  baseline:sourceSorted, cacheSizing, withinChapterFirst:{...partitionFirst}, windows,
  scope:'Exact current native extraction inventory and accepted identity memberships. Simulated deterministic canonical-record source reads only, with production 1024-member batches and LRU behavior. Counts exclude other compiler phases. Serialized retained bytes represent object content between chapter boundaries; process heap must be measured in a real protected build.' };
fs.writeFileSync(output,JSON.stringify(report,null,2)+'\n',{flag:'wx'});
console.log(JSON.stringify(report));
