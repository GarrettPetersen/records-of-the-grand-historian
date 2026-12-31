import assert from 'node:assert/strict';
import { peopleDigest } from './people-identity-seal.mjs';

function restoreClaimOrdinals(contract, pairs) {
  const prefix = contract.localId.split(':').slice(0, 2).join(':');
  const isOrdinal = id => typeof id === 'string' && id.startsWith(`${prefix}:`) &&
    /^c\d{4,}$/u.test(id.slice(prefix.length + 1));
  const currentIds = new Set(contract.claims.map(claim => claim.id));
  assert.equal(currentIds.size, contract.claims.length, `Duplicate current claim ID for ${contract.localId}`);
  assert(Array.isArray(pairs) && pairs.length > 0, `Missing ordinal mappings for ${contract.localId}`);
  const mapping = new Map();
  for (const { current, original } of pairs) {
    assert(isOrdinal(current) && isOrdinal(original) && current !== original,
      `Changed non-ordinal claim ID for ${contract.localId}`);
    assert(currentIds.has(current) && !mapping.has(current), `Missing or duplicate ordinal mapping for ${contract.localId}`);
    mapping.set(current, original);
  }
  const claims = contract.claims.map(claim => ({ ...claim, id: mapping.get(claim.id) ?? claim.id }));
  assert.equal(new Set(claims.map(claim => claim.id)).size, claims.length,
    `Duplicate restored claim ID for ${contract.localId}`);
  const names = contract.names.map(name => ({
    ...name,
    sources: name.sources.map(id => {
      assert(id === 'preferred' || currentIds.has(id), `Unknown name source ${id} for ${contract.localId}`);
      return mapping.get(id) ?? id;
    }).sort(),
  }));
  return { ...contract, names, claims };
}

function claimAdapter(before, after) {
  assert.equal(after.claims.length, before.claims.length, `Changed claim count for ${before.localId}`);
  const pairs = after.claims.flatMap(({ id: current }, i) => {
    const original = before.claims[i].id;
    return current === original ? [] : [{ current, original }];
  });
  assert(pairs.length, `Changed claim or name evidence for ${before.localId}`);
  assert.deepEqual(restoreClaimOrdinals(after, pairs), before,
    `Changed claim or name evidence for ${before.localId}`);
  return pairs;
}

export function replayDossierClaimOrdinals(beforeCase, afterCase, afterContracts, adapters) {
  // Generated claim ordinals also change target member digests. Both sets of
  // digests are checked below against the complete reconstructed contracts.
  const { dossierVersion: historicalVersion, canonicalMembership: historicalMembership, retrieval: historicalRetrieval,
    memberVersions: historicalMembers, ...historicalCase } = beforeCase;
  const { dossierVersion: currentVersion, canonicalMembership: currentMembership, retrieval: currentRetrieval,
    memberVersions: currentMembers, ...currentCase } = afterCase;
  assert.deepEqual(currentCase, historicalCase, 'Changed case, local evidence, proposal or candidate dossier window');
  const { canonicalPersonId } = beforeCase;
  const { protectedLocalPeople: members, anchorLocalId } = historicalMembership;
  assert.deepEqual(currentMembership.protectedLocalPeople, members, 'Changed protected membership');
  assert.equal(currentMembership.anchorLocalId, anchorLocalId, 'Changed canonical anchor');
  assert(members.length === new Set(members).size && members.includes(anchorLocalId), 'Invalid protected membership');

  const verify = (item, targetVersions, contracts) => {
    assert.deepEqual(contracts.map(contract => contract.localId), members, 'Contracts must cover the entire dossier in native order');
    assert.equal(peopleDigest({ canonicalPersonId, contracts }), item.dossierVersion, 'Dossier version did not reproduce');
    const versions = new Map(contracts.map(contract => [contract.localId, peopleDigest(contract)]));
    const anchorVersion = versions.get(anchorLocalId);
    assert.deepEqual(item.canonicalMembership, {
      protectedLocalPeople: members, anchorLocalId, anchorVersion,
      fingerprint: peopleDigest({ members, anchorLocalId, anchorVersion }),
    }, 'Membership seal did not reproduce');
    assert.deepEqual(targetVersions, Object.fromEntries(item.localPeople.map(id => {
      assert(versions.has(id), `Missing target member ${id}`);
      return [id, versions.get(id)];
    })), 'Target member version did not reproduce');
  };
  verify(afterCase, currentMembers, afterContracts);

  const mapping = new Map();
  for (const { localId, pairs } of adapters) {
    assert(members.includes(localId) && !mapping.has(localId), `Unknown or duplicate mapped member ${localId}`);
    mapping.set(localId, pairs);
  }
  assert(adapters.length > 0 && historicalVersion !== currentVersion, 'No dossier claim ordinal drift to prove');
  const historicalContracts = afterContracts.map(contract => mapping.has(contract.localId)
    ? restoreClaimOrdinals(contract, mapping.get(contract.localId)) : contract);
  verify(beforeCase, historicalMembers, historicalContracts);
  // Even with identical candidate windows, posting inventory can change. Surface
  // that separately. This proof grants no authority to reuse either review.
  const retrievalChanged = peopleDigest(historicalRetrieval) !== peopleDigest(currentRetrieval);
  return { caseId: beforeCase.id, canonicalPersonId, historicalVersion, currentVersion,
    members: members.length, adapters, retrievalChanged, grantsReviewReuse: false };
}

export function proveDossierClaimOrdinals(beforeCase, afterCase, beforeContracts, afterContracts) {
  assert.deepEqual(beforeContracts.map(contract => contract.localId),
    afterContracts.map(contract => contract.localId), 'Changed supplied dossier member order');
  const adapters = beforeContracts.flatMap((before, i) => {
    const after = afterContracts[i];
    if (peopleDigest(before) === peopleDigest(after)) return [];
    return [{ localId: before.localId, pairs: claimAdapter(before, after) }];
  });
  return replayDossierClaimOrdinals(beforeCase, afterCase, afterContracts, adapters);
}

// Only the composer has a reviewed row. Standalone ordinal proofs stay strict.
// An unresolved assignment supported solely by its locals and anchor makes no
// determination about a search neighbour. Compare the visible search window,
// then prove the subject against the original window without rewriting either plan.
function visibleSearch(item) {
  const { queries, ...flags } = item.retrieval;
  return {
    ...flags,
    queries: queries.map(query => {
      if (!flags.overflow || !query.omitted) return query;
      const { fullNamePostingCount, fullNamePostingFingerprint, postingFingerprint, totalDossiers, ...window } = query;
      return window;
    }),
    candidates: item.candidateDossiers.map(({ version, ...candidate }) => {
      assert(/^sha256:[0-9a-f]{64}$/u.test(version), 'Invalid candidate version');
      return candidate;
    }),
  };
}

export function replayReviewedClaimOrdinals(before, current, contracts, adapters, row, originalLimits, currentLimits) {
  const sameSearch = peopleDigest([before.candidateDossiers, before.retrieval]) ===
    peopleDigest([current.candidateDossiers, current.retrieval]);
  if (!sameSearch) {
    assert.deepEqual(visibleSearch(current), visibleSearch(before),
      'Ordinal replay requires unchanged candidate retrieval window');
    const subject = new Set([...before.localPeople, before.canonicalMembership.anchorLocalId]);
    assert(row.caseId === before.id && row.verdict === 'approve' && row.unresolvedIdentity === true &&
      before.proposal.unresolvedIdentity === true && !row.resolvesHolds?.length &&
      row.sourceWitnesses.length && row.sourceWitnesses.every(w => subject.has(w.localId)),
    'Changed search requires unresolved approval supported only by the subject and anchor');
    assert.deepEqual(currentLimits, originalLimits, 'Changed search limits during ordinal replay');
  }
  const projected = { ...current, candidateDossiers: before.candidateDossiers, retrieval: before.retrieval };
  const proof = replayDossierClaimOrdinals(before, projected, contracts, adapters);
  return { ...proof, retrievalChanged: peopleDigest(before.retrieval) !== peopleDigest(current.retrieval),
    searchMetadataChanged: !sameSearch };
}
