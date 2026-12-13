import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const native = name => import(pathToFileURL(resolve('scripts/lib', name)));
const { pinnedIdentityChapterContext } = await native('people-pinned-identity-source.mjs');
const { loadProperNounMatcher } = await native('people-candidates.mjs');
const { memberContract } = await native('people-identity-dossiers.mjs');
const { localNameKeys } = await native('people-resolution.mjs');
const { replayDossierClaimOrdinals } = await native('people-identity-ordinal-proof.mjs');
const { semanticIdentitySourceFingerprint } = await native('people-identity-semantic-source.mjs');
const { chapterIdentityEvidenceScopes } = await native('people-chapter-identity.mjs');
const { identityCompositionSourcePlans, reconcileIdentityProofComposition, validateIdentityProofComposition } =
  await native('people-identity-proof-composition.mjs');

const [root, filter] = process.argv.slice(2);
const final = root + '/final-langye-hosted';
const read = path => JSON.parse(readFileSync(path));
const continuity = read(final + '/verified-hosted-continuity.json');
const previous = read(root + '/hosted-overflow-continuity/verified-coordinator-original-ordinal-replay.json').results;
const latest = {candidate:continuity.revision,results:[]};
assert.equal(latest.candidate, continuity.revision);
const current = pinnedIdentityChapterContext(process.cwd(), continuity.revision);
const properNounMatcher = loadProperNounMatcher();
const cache = new Map();
const intermediate = '0459e30a333872dd0cb8ee6ac00e6bceb1c1e5b0';
const lineage = new Map([continuity.parent, intermediate].map(revision => [revision,
  pinnedIdentityChapterContext(process.cwd(), revision)]));
const early = new Map();
function lookupHistorical(revision, localId) {
  const [book, chapter] = localId.split(':');
  const key = revision + ':' + book + ':' + chapter;
  if (!early.has(key)) early.set(key, lineage.get(revision).load(book, chapter, { properNounMatcher, strictAliasDispositions: false }));
  return early.get(key);
}
function updateAdapter(replay, request, phase, sources) {
  const byId = new Map(replay.adapters.map(adapter => [adapter.localId, adapter]));
  for (const localId of request.canonicalMembership.protectedLocalPeople) {
    const key = localId.split(':').slice(0, 2).join(':');
    if (!['beiqishu:003', 'beiqishu:033'].includes(key)) continue;
    const before = lookupHistorical(phase, localId);
    const after = sources.get(key);
    const left = before.localPeople.get(localId), right = after.localPeople.get(localId);
    assert(left && right, 'Same protected person must exist in both revisions');
    assert.equal(semanticIdentitySourceFingerprint(left, before.packet), semanticIdentitySourceFingerprint(right, after.packet),
      'Actual source or person claims changed for ' + localId);
    const previous = memberContract(left, localNameKeys(left));
    const current = memberContract(right, localNameKeys(right));
    assert.equal(current.claims.length, previous.claims.length, 'Claim coverage changed');
    const old = new Map((byId.get(localId)?.pairs ?? []).map(pair => [pair.current, pair.original]));
    const pairs = current.claims.flatMap(({ id: current }, index) => {
      const middle = previous.claims[index].id;
      const original = old.get(middle) ?? middle;
      return current === original ? [] : [{ current, original }];
    });
    if (pairs.length) byId.set(localId, { localId, pairs });
    else byId.delete(localId);
  }
  return { ...replay, adapters: [...byId.values()] };
}

const summaries = [];
for (const group of previous) {
  const { scope } = group;
  if (filter && scope !== filter) continue;
  const [book, chapter] = scope.split('/');
  const slug = book + '-' + chapter;
  const archived = name => JSON.parse(execFileSync('unzip', ['-p', final + '/hosted-bounded-qa.zip', slug + '/' + name], { maxBuffer: 16 * 1024 * 1024 }));
  const plan = archived('plan.json');
  const exported = archived('accepted-scope-view.json');
  assert.equal(exported.registryRevision, continuity.revision);
  assert.equal(exported.plan, plan.fingerprint);
  const bundle = JSON.parse(execFileSync('git', ['show', continuity.parent + ':data/people/identity-reviews/' + scope + '.json'], { maxBuffer: 20 * 1024 * 1024 }));
  const sourcePlans = identityCompositionSourcePlans(bundle, plan);
  const replayByCase = new Map((bundle.ordinalReplays ?? []).map(row => [row.caseId, row]));
  if (group.mergedOrdinalReplay) replayByCase.set(group.caseId, group.mergedOrdinalReplay);
  for (const row of latest.results.filter(row => row.scope === scope)) replayByCase.set(row.caseId, row.replay);
  const ordinalReplays = [...replayByCase.values()];
  const proposal = { schemaVersion: 1, kind: 'chapter-identity-review-composition', scope: plan.scope,
    plan, sourcePlans, components: bundle.components, selections: [], ordinalReplays };
  const wanted = chapterIdentityEvidenceScopes(proposal);
  assert(wanted.length < 350, 'Need hosted validation for this source scope');
  const view = { localPersonMap: new Map(Object.entries(exported.localPersonMap)),
    canonicalByKnownId: new Map(Object.entries(exported.canonicalByKnownId)) };
  const sources = new Map();
  function loadSource(key) {
    if (sources.has(key)) return sources.get(key);
    const [sourceBook, sourceChapter] = key.split(':');
    if (!cache.has(key)) {
      if (cache.size % 12 === 0) execFileSync(process.execPath, ['scripts/check-local-disk.mjs'], { stdio: 'pipe' });
      if (cache.size >= 340) {
        const evict = [...cache.keys()].find(item => !sources.has(item));
        assert(evict, 'Bounded source cache exhausted');
        cache.delete(evict);
        execFileSync(process.execPath, ['scripts/check-local-disk.mjs'], { stdio: 'pipe' });
      }
      cache.set(key, current.load(sourceBook, sourceChapter, { properNounMatcher, strictAliasDispositions: key === book + ':' + chapter }));
    }
    sources.set(key, cache.get(key));
    return sources.get(key);
  }
  for (const entry of wanted) loadSource(entry.book + ':' + entry.chapter);
  const rejected = [];
  const ready = [];
  for (const replay of ordinalReplays) {
    const record = bundle.components.find(part => part.id === replay.componentId);
    assert(record, replay.componentId);
    const originalPlan = sourcePlans.find(candidate => candidate.fingerprint === record.sourcePlanFingerprint);
    assert(originalPlan, record.sourcePlanFingerprint);
    const original = originalPlan.cases.find(item => item.id === replay.caseId);
    const request = plan.cases.find(item => item.id === replay.caseId);
    assert(original && request, replay.caseId);
    const currentContracts = request.canonicalMembership.protectedLocalPeople.map(id => {
      const person = sources.get(id.split(':').slice(0, 2).join(':')).localPeople.get(id);
      assert(person, id);
      return memberContract(person, localNameKeys(person));
    });
    const exact = latest.results.some(row => row.scope === scope && row.caseId === replay.caseId);
    const phase = replay.caseId === group.caseId ? intermediate : continuity.parent;
    let accepted;
    const failures = [];
    for (const adapter of [() => replay, ...(!exact ? [() => updateAdapter(replay, request, phase, sources)] : [])]) {
      try {
        const candidate = adapter();
        assert.equal(replayDossierClaimOrdinals(original, request, currentContracts, candidate.adapters).retrievalChanged, false,
          'Candidate retrieval changed');
        accepted = candidate;
        break;
      } catch (error) {
        if (!(error instanceof assert.AssertionError)) throw error;
        failures.push(error.message.split('\n')[0]);
      }
    }
    if (accepted) ready.push(accepted);
    else rejected.push({ caseId: replay.caseId, people: request.localPeople, failures });
  }
  proposal.ordinalReplays = ready;
  try {
    const reconcile = () => reconcileIdentityProofComposition(view, sources, plan, sourcePlans, bundle.components, ready);
    let reconciled = reconcile();
    const additional = [];
    for (const caseId of reconciled.remainingCaseIds) {
      if (replayByCase.has(caseId)) continue;
      const exact = plan.cases.find(item => item.id === caseId);
      if (!exact.canonicalMembership.protectedLocalPeople.some(id => /^beiqishu:(003|033):/u.test(id))) continue;
      const selection = bundle.selections.find(row => row.caseIds.includes(caseId));
      if (!selection || bundle.components.some(part => JSON.parse(part.reportText).reviews.some(row => row.caseId === caseId && row.verdict === 'hold'))) continue;
      const component = bundle.components.find(part => part.id === selection.componentId);
      const decision = JSON.parse(component.reportText).reviews.find(row => row.caseId === caseId);
      if (decision.verdict !== 'approve' || !decision.membershipReviewed || !decision.unresolvedIdentity || decision.resolvesHolds?.length) continue;
      const original = sourcePlans.find(item => item.fingerprint === component.sourcePlanFingerprint)?.cases.find(item => item.id === caseId);
      if (!original || original.dossierVersion === exact.dossierVersion) continue;
      const keys = [...new Set(exact.canonicalMembership.protectedLocalPeople.map(id => id.split(':').slice(0, 2).join(':')))];
      if (new Set([...sources.keys(), ...keys]).size >= 340) {
        additional.push({ caseId, people: exact.localPeople, outcome: 'Needs hosted replay for complete evidence' });
        continue;
      }
      for (const key of keys) loadSource(key);
      const contracts = exact.canonicalMembership.protectedLocalPeople.map(id => {
        const person = sources.get(id.split(':').slice(0, 2).join(':')).localPeople.get(id);
        assert(person, id);
        return memberContract(person, localNameKeys(person));
      });
      try {
        const candidate = updateAdapter({ caseId, componentId: component.id, adapters: [] }, exact, continuity.parent, sources);
        assert.equal(replayDossierClaimOrdinals(original, exact, contracts, candidate.adapters).retrievalChanged, false,
          'Candidate retrieval changed');
        ready.push(candidate);
        try { reconciled = reconcile(); }
        catch (error) {
          ready.pop();
          if (!error.message.includes('ordinal replay did not certify') &&
              !(error.constructor.name === 'DossierWitnessError' && error.message.includes(caseId + ':'))) throw error;
          additional.push({ caseId, people: exact.localPeople, outcome: error.message.split('\n')[0] });
          continue;
        }
        additional.push({ caseId, people: exact.localPeople, outcome: 'Native replay passed' });
      } catch (error) {
        if (!(error instanceof assert.AssertionError)) throw error;
        additional.push({ caseId, people: exact.localPeople, outcome: error.message.split('\n')[0] });
      }
    }
    proposal.selections = reconciled.selections;
    const proof = reconciled.remainingCaseIds.length || reconciled.held.length ? null :
      validateIdentityProofComposition(view, sources, plan.scope, proposal, plan.inputs);
    const receipt = { scope, candidate: continuity.revision, master: continuity.parent, plan: plan.fingerprint,
      retained: reconciled.eligible.size, total: plan.cases.length, remaining: reconciled.remainingCaseIds,
      held: reconciled.held, rejected, additional, changedCases: reconciled.invalidated, validated: !!proof, publicationApproval: false };
    writeFileSync(final + '/' + slug + '-companion-expanded-native-receipt.json', JSON.stringify({ receipt, proposal, proof }, null, 2) + '\n', { flag: 'wx' });
    summaries.push(receipt);
  } catch (error) {
    summaries.push({ scope, validated: false, sources: sources.size, error: error.message.split('\n').slice(0, 7).join('\n') });
  }
  const summary = summaries.at(-1);
  console.log(JSON.stringify({ scope, validated: summary.validated, retained: summary.retained, total: summary.total,
    remaining: summary.remaining?.length, carriedAdditional: summary.additional?.filter(item => item.outcome === 'Native replay passed').length, error: summary.error }));
}
