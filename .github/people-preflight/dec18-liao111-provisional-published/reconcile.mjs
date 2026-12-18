import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';

const load = file => import(pathToFileURL(path.resolve('scripts',file)));
const { buildChapterIdentityReviewPacket } = await load('prepare-people-chapter-identity.mjs');
const { readIdentityDossierStore } = await load('lib/people-identity-dossier-store.mjs');
const { loadProperNounMatcher } = await load('lib/people-candidates.mjs');
const { loadValidatedPeopleChapter } = await load('lib/people-validated-chapter.mjs');
const { loadCurrentIdentityEvidence } = await load('lib/people-identity-evidence.mjs');
const { readChapterIdentityBundle, chapterIdentityInputs } = await load('lib/people-chapter-identity.mjs');
const { reconcileIdentityProofComposition, validateIdentityProofComposition } = await load('lib/people-identity-proof-composition.mjs');

const [registry, captures, output] = process.argv.slice(2);
assert(registry && captures && output, 'Usage: node reconcile-focused-dependent-components.mjs HOSTED_REGISTRY CAPTURES OUTPUT');
const read = f => JSON.parse(fs.readFileSync(f));
const write = (f,v) => fs.writeFileSync(f,JSON.stringify(v,null,2)+'\n',{flag:'wx'});
const prepared = [], diagnostics = [];
const matcher = loadProperNounMatcher(), cache = new Map();
const store = await readIdentityDossierStore(registry,new Map());
try {
 const view = {localPersonMap:store.localPersonMap,canonicalByKnownId:store.canonicalByKnownId};
 for (const chapter of ['091','107','114']) {
  const book = 'liaoshi', scope = book+'/'+chapter;
  try {
  const folder = path.resolve(captures,'review-liaoshi-'+chapter);
  const intake = read(path.join(folder,'qualified-windows.json'));
  assert.equal(intake.scope,scope);
  assert(!intake.proofHolds.length);
  const {plan} = await buildChapterIdentityReviewPacket({book,chapter,registry,transportMaxBytes:512*1024});
  assert.equal(plan.fingerprint,intake.plan,'Hosted dependency plan changed for '+scope);
  const existing = chapter==='114' ? readChapterIdentityBundle(book,chapter) : read(path.join(captures,'prior-liaoshi-'+chapter+'.json'));
  if(chapter==='107')assert.equal(existing.plan.fingerprint,plan.fingerprint);
  const inputs = chapterIdentityInputs(book,chapter);
  assert.deepEqual(existing.plan.inputs,plan.inputs);
  assert.deepEqual(plan.inputs,inputs);
  const capturesByWindow = intake.windows.map(window => {
   const work = path.join(folder,'window-'+window.window);
   const terminal = read(path.join(work,'terminal-receipt.json'));
   const result = read(path.join(work,'component.json'));
   assert(terminal.captured&&terminal.providerStatus==='finished'&&terminal.holdCount===0&&!terminal.issue);
   assert.equal(result.sourcePlan.fingerprint,plan.fingerprint);
   assert.equal(result.component.receipt.runId,terminal.runId);
   assert.equal(result.component.receipt.actualReviewerAgentId,terminal.agentId);
   assert.deepEqual([...result.component.receipt.reviewedCaseIds].sort(),[...window.cases].sort());
   return result.component;
  });
  const replaced = new Set(capturesByWindow.flatMap(c => c.receipt.reviewedCaseIds));
  const sourcePlans = [...new Map([...existing.sourcePlans,existing.plan].filter(p=>p.fingerprint!==plan.fingerprint).map(p=>[p.fingerprint,p])).values()];
  const components = [...existing.components,...capturesByWindow];
  const ordinalReplays = existing.ordinalReplays?.filter(replay=>!replaced.has(replay.caseId));
  const bundle = {schemaVersion:1,kind:'chapter-identity-review-composition',scope:plan.scope,plan,sourcePlans,components,
   ...(ordinalReplays ? {ordinalReplays} : {}),selections:[]};
  const own = loadValidatedPeopleChapter(book,chapter,{properNounMatcher:matcher});
  const sources = loadCurrentIdentityEvidence(bundle,own,matcher,cache);
  const replay = reconcileIdentityProofComposition(view,sources,plan,sourcePlans,components,ordinalReplays);
  if(replay.remainingCaseIds.length||replay.held.length){
   diagnostics.push({scope,remaining:replay.remainingCaseIds,held:replay.held,invalidated:replay.invalidated});
   continue;
  }
  bundle.selections = replay.selections;
  const proof = validateIdentityProofComposition(view,sources,plan.scope,bundle,inputs);
  prepared.push({scope,bundle,proof,invalidated:replay.invalidated,replaced:[...replaced],retained:proof.retained.length-replaced.size});
  } catch(error) {
   diagnostics.push({scope,error:error.message,stack:error.stack});
  }
 }
} finally {
 store.close();
}
fs.mkdirSync(output,{mode:0o700});
for (const chapter of prepared) write(path.join(output,chapter.scope.replace('/','-')+'.json'),chapter);
console.log(JSON.stringify(prepared.map(({scope,retained,replaced,invalidated})=>({scope,retained,reviewed:replaced.length,invalidated:invalidated.length}))));

write(path.join(output,'dependency-verification-diagnostics.json'),{passed:prepared.map(x=>x.scope),failures:diagnostics});
if(diagnostics.length)process.exitCode=1;
