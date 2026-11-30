import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { pinnedIdentityChapterContext, provePinnedDossierReuse } from './scripts/lib/people-pinned-identity-source.mjs';
import { readIdentityDossierStore } from './scripts/lib/people-identity-dossier-store.mjs';
import { planChapterIdentityReview } from './scripts/lib/people-identity-dossiers.mjs';
import { identityCompositionSourcePlans, reconcileIdentityProofComposition } from './scripts/lib/people-identity-proof-composition.mjs';
import { chapterIdentityReviewPath, validateChapterIdentityBundle } from './scripts/lib/people-chapter-identity.mjs';
import { loadCurrentIdentityEvidence } from './scripts/lib/people-identity-evidence.mjs';
import { assertChapterGates } from './scripts/lib/people-qualified-scope.mjs';
import { loadProperNounMatcher } from './scripts/lib/people-candidates.mjs';
import { peopleDigest } from './scripts/lib/people-identity-seal.mjs';

const revision = process.env.SOURCE;
const pinned = pinnedIdentityChapterContext(process.cwd(), revision);
const registryDirectory = path.join('data/people/generated/identity-dossiers', revision);
const index = await readIdentityDossierStore(registryDirectory, new Map());
const matcher = loadProperNounMatcher();
const cache = new Map();
const bundleHashes = JSON.parse(process.env.BUNDLE_HASHES);
const scopes = [{ book:'jinshu', chapter:'028', originalCount:389 }, { book:'jinshi', chapter:'134', originalCount:122 }];
const output = [];
try {
  const registryReuse = provePinnedDossierReuse(index.provenance, pinned.snapshot);
  const view = { localPersonMap:index.localPersonMap, canonicalByKnownId:index.canonicalByKnownId };
  for (const { book, chapter, originalCount } of scopes) {
    const scope = { book, chapter };
    const key = book + '/' + chapter;
    try {
      const bytes = fs.readFileSync(chapterIdentityReviewPath(book, chapter));
      assert.equal('sha256:'+createHash('sha256').update(bytes).digest('hex'), bundleHashes[key]);
      const bundle = JSON.parse(bytes);
      assert.deepEqual(bundle.scope, scope);
      assert.equal(bundle.plan.cases.length, originalCount);
      const inputs = pinned.inputs(book, chapter);
      assert.equal(peopleDigest(bundle.plan.inputs), peopleDigest(inputs));
      const own = pinned.load(book, chapter, { properNounMatcher:matcher });
      assertChapterGates(own.extraction, pinned.config.promptVersion, pinned.dates(book, chapter), pinned.editorial(book, chapter));
      const current = planChapterIdentityReview(index, scope, inputs, bundle.plan.limits);
      const sources = loadCurrentIdentityEvidence(bundle, own, matcher, cache, pinned.load);
      for (const { canonicalMembership:{anchorLocalId} } of current.cases) {
        const [anchorBook, anchorChapter] = anchorLocalId.split(':');
        const anchorScope = anchorBook + ':' + anchorChapter;
        if (!sources.has(anchorScope)) {
          if (!cache.has(anchorScope)) cache.set(anchorScope, pinned.load(anchorBook, anchorChapter, { properNounMatcher:matcher, strictAliasDispositions:false }));
          sources.set(anchorScope,cache.get(anchorScope));
        }
      }
      let publishedNativeValidation;
      try {
        const proof = validateChapterIdentityBundle(view, sources, scope, bundle, inputs);
        publishedNativeValidation = { ok:true, accepted:proof.retained.length, unresolved:proof.ambiguity.length };
      } catch (error) {
        publishedNativeValidation = { ok:false, blockingMessage:error.message };
      }
      const oldById = new Map(bundle.plan.cases.map(item => [item.id,item]));
      const currentIds = new Set(current.cases.map(item => item.id));
      const planDiff = { unchanged:[], changed:[], added:[], removed:[...oldById.keys()].filter(id => !currentIds.has(id)) };
      for (const item of current.cases) {
        const before = oldById.get(item.id);
        if (!before) planDiff.added.push(item.id);
        else if (peopleDigest(item) === peopleDigest(before)) planDiff.unchanged.push(item.id);
        else planDiff.changed.push({ id:item.id, localPeople:item.localPeople,
          fields:[...new Set([...Object.keys(item),...Object.keys(before)])].filter(field =>
            JSON.stringify(item[field]) !== JSON.stringify(before[field])) });
      }
      let composition;
      if (bundle.kind === 'chapter-identity-review-composition') {
        const parents = identityCompositionSourcePlans(bundle, current);
        const result = reconcileIdentityProofComposition(view, sources, current, parents, bundle.components);
        composition = { eligible:result.eligible.size, remainingCaseIds:result.remainingCaseIds, invalidated:result.invalidated, held:result.held };
      }
      output.push({ scope, originalCount, currentCount:current.cases.length, inputs, sourceScopes:sources.size,
        priorPlan:bundle.plan.fingerprint, currentPlan:current.fingerprint, publishedNativeValidation, planDiff,
        ...(composition ? {composition} : {}) });
    } catch (error) {
      output.push({ scope, originalCount, fatal:error.message });
    }
  }
  const result = { revision, tree:process.env.TREE, registryReuse, scopes:output, dispatches:0, published:false, dataQualified:false };
  fs.writeFileSync(path.join(process.env.RUNNER_TEMP,'prepared','retained-028-134-replay.json'),JSON.stringify(result,null,2)+'\n',{flag:'wx'});
  console.log(JSON.stringify(output.map(row=>({scope:row.scope,original:row.originalCount,current:row.currentCount,
    valid:row.publishedNativeValidation,changed:row.planDiff?.changed.length,eligible:row.composition?.eligible,fatal:row.fatal}))));
  if (output.some(row=>row.fatal)) process.exitCode=1;
} finally { index.close(); }
