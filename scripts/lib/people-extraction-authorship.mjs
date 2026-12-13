// Aggregate extractions have actual chunk authors, not an invented aggregate
// agent. All contributing agents must be excluded from independent review.
export function extractionAuthorProvenance(extraction) {
  const run = extraction?.run, ids = [];
  let missingChunkAgents = 0;
  if (typeof run?.agentId === 'string' && run.agentId.trim()) ids.push(run.agentId);
  if (run?.chunks !== undefined) {
    if (!Array.isArray(run.chunks) || !run.chunks.length) throw new Error('Current extractor chunk provenance required');
    for (const chunk of run.chunks) {
      if (typeof chunk?.agentId !== 'string' || !chunk.agentId.trim()) missingChunkAgents++;
      else ids.push(chunk.agentId);
    }
  }
  return { ids: [...new Set(ids)], missingChunkAgents };
}

export function extractionAuthorAgentIds(extraction) {
  const { ids, missingChunkAgents } = extractionAuthorProvenance(extraction);
  if (missingChunkAgents) throw new Error('Actual extractor identity required for every chunk');
  if (!ids.length) throw new Error('Current extractor provenance required');
  return ids;
}
