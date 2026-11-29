import assert from 'node:assert/strict';

const chapterOf = id => id.slice(0, id.lastIndexOf(':'));

// Mirrors resolveAcceptedPeopleClusters followed by
// compileCanonicalRecordsInSourceBatches. The index supplies approved membership.
export function acceptedChapterGroups(localPersonMap) {
  const groups = new Map();
  const peoplePerChapter = new Map();
  for (const [localId, canonicalId] of localPersonMap) {
    const chapter = chapterOf(localId);
    assert.match(chapter, /^[a-z0-9_-]+:\d{3}$/u);
    if (!groups.has(canonicalId)) groups.set(canonicalId, []);
    groups.get(canonicalId).push(localId);
    peoplePerChapter.set(chapter, (peoplePerChapter.get(chapter) ?? 0) + 1);
  }
  const clusters = [...groups.values()].map(members => members.sort());
  clusters.sort((left, right) => left[0].localeCompare(right[0]));
  return { clusters, peoplePerChapter };
}

export function measureReadOrder({clusters, peoplePerChapter}, batchLimit, cacheLimit) {
  assert(Number.isSafeInteger(batchLimit) && batchLimit >= 1);
  assert(Number.isSafeInteger(cacheLimit) && cacheLimit >= 1);
  const active = new Map();
  let residentPeople = 0, peakResidentPeople = 0, misses = 0, accesses = 0;
  let batch = [], batches = 0, peakBatchPeople = 0;
  const access = localId => {
    accesses++;
    const chapter = chapterOf(localId);
    const people = peoplePerChapter.get(chapter);
    assert(people > 0);
    if (active.delete(chapter)) {
      active.set(chapter, people);
      return;
    }
    misses++;
    active.set(chapter, people);
    residentPeople += people;
    // Include the incoming chapter while the prior cache is still resident.
    peakResidentPeople = Math.max(peakResidentPeople, residentPeople);
    if (active.size > cacheLimit) {
      const evicted = active.keys().next().value;
      residentPeople -= active.get(evicted);
      active.delete(evicted);
    }
  };
  const flush = () => {
    if (!batch.length) return;
    batches++;
    peakBatchPeople = Math.max(peakBatchPeople, batch.length);
    for (const localId of batch.sort()) access(localId);
    batch = [];
  };
  for (const members of clusters) {
    if (batch.length && batch.length + members.length > batchLimit) flush();
    if (members.length > batchLimit) {
      for (const localId of members) access(localId);
      continue;
    }
    for (const localId of members) batch.push(localId);
  }
  flush();
  return { batchLimit, cacheLimit, batches, accesses, misses, peakResidentPeople, peakBatchPeople };
}
