import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import {buildDateAuditPacket, dateAuditDiagnostics, dateAuditReferencesCurrent, validateDateAuditReport} from '../../scripts/lib/people-date-audit.mjs';
import * as editorial from '../../scripts/lib/people-editorial-decisions.mjs';
import {prepareChapterEditorialHistory} from '../../scripts/lib/people-chapter-editorial-preparation.mjs';
import {loadProperNounMatcher} from '../../scripts/lib/people-candidates.mjs';
import {pinnedIdentityChapterContext} from '../../scripts/lib/people-pinned-identity-source.mjs';
import {sha256} from '../../scripts/lib/people-content.mjs';
import {localNameKeys} from '../../scripts/lib/people-resolution.mjs';
import {projectAcceptedRegistry} from './project-accepted-registry.mjs';

const [revision, registry, out, baseline] = process.argv.slice(2);
const parent = '1c7888a9a40197080d1af24ea974eece6d88c515';
const scopeKey = 'qingshigao/026';
const oldLocal = 'qingshigao:026:p001';
const canonical = 'per_04CJ00AGP2A1MKD6AZ81';
const root = 'research/people/checkpoints/qingshigao026-retained-owner-continuation-20261202';
const read = file => JSON.parse(fs.readFileSync(file));
const write = (name, value) => fs.writeFileSync(path.join(out, name), JSON.stringify(value, null, 2) + '\n', {flag:'wx'});
const previous = file => execFileSync('git', ['show', parent + ':' + file]);
assert(process.env.GITHUB_ACTIONS==='true' && process.env.RUNNER_ENVIRONMENT==='github-hosted');
assert.match(revision, /^[a-f0-9]{40}$/u);
assert(path.isAbsolute(registry) && path.isAbsolute(out));
const baselineProjection = read(baseline);
assert.equal(baselineProjection.registryProvenance.revision, '6045fd7af8d7fc711e51da285a26f7f27f0b9402');
assert.equal(baselineProjection.grantsApproval, false);
const draft = read(root+'/editorial-append-draft-receipt.json');
const inventory = read(root+'/protected-proof-dependencies.json');
const changeMap = read(root+'/date-row-map.json');
assert.equal(sha256(fs.readFileSync('data/'+scopeKey+'.json')), draft.sourceSha256);
assert.equal(sha256(fs.readFileSync('data/people/extractions/'+scopeKey+'.json')), draft.draftExtractionSha256);
assert.equal(sha256(fs.readFileSync(root+'/date-row-map.json')), draft.historicalDateMapSha256);

const scratchBefore = path.join(process.env.RUNNER_TEMP, 'qingshigao026-source-before');
fs.mkdirSync(path.join(scratchBefore, 'qingshigao'), {recursive:true});
fs.writeFileSync(path.join(scratchBefore, scopeKey+'.json'), previous('data/'+scopeKey+'.json'));
const priorExtraction = previous('data/people/extractions/'+scopeKey+'.json');
assert.equal(sha256(priorExtraction), changeMap.inputs.priorExtraction);
const oldDates = buildDateAuditPacket('qingshigao','026',{dataDir:scratchBefore,extraction:JSON.parse(priorExtraction)});
const newDates = buildDateAuditPacket('qingshigao','026');
const priorDateReport = fs.readFileSync('data/people/date-audits/'+scopeKey+'.json');
assert.equal(sha256(priorDateReport),changeMap.inputs.historicalReport);
const priorReport = JSON.parse(priorDateReport);
validateDateAuditReport(priorReport,oldDates);
assert(dateAuditReferencesCurrent(priorReport));
assert.deepEqual(dateAuditDiagnostics(newDates), []);
assert.equal(newDates.units.length,414);
const withoutOrdinal = ({id, claimIndex, ...rest}) => {
 if(id.startsWith('claim-')) {
   assert.match(id,/^claim-[1-9][0-9]*$/u);
   assert.equal(claimIndex, Number(id.slice(6))-1, 'Date claim ordinal does not match its exact native ID');
 }else{
   assert.equal(claimIndex,undefined);
 }
 return rest;
};
const asById = list => new Map(list.map(row=>[row.id,row]));
const oldItems = asById(oldDates.items), newItems = asById(newDates.items);
assert.equal(changeMap.mapping.length,44); assert.equal(newItems.size,44);
assert.equal(changeMap.mapping.filter(row=>row.from!==row.to).length,28);
assert.deepEqual(changeMap.mapping.map(r=>r.to).sort(), [...newItems.keys()].sort());
assert.deepEqual([...oldItems.keys()].filter(id=>!changeMap.mapping.some(r=>r.from===id)).sort(),changeMap.retired.slice().sort());
for (const row of changeMap.mapping) assert.deepEqual(withoutOrdinal(oldItems.get(row.from)),withoutOrdinal(newItems.get(row.to)));
assert.deepEqual(newDates.people, oldDates.people.filter(row=>row.id!=='p001'));
assert.deepEqual(newDates.units.map(({id,zh})=>({id,zh})),oldDates.units.map(({id,zh})=>({id,zh})));

const context = pinnedIdentityChapterContext(process.cwd(),revision);
const matcher = loadProperNounMatcher();
const opts = {properNounMatcher:matcher,strictAliasDispositions:false};
const own = context.load('qingshigao','026',{...opts,strictAliasDispositions:true});
assert.equal(own.localPeople.size,16);
const history = read('data/people/editorial-decisions/'+scopeKey+'.json');
const prepared = prepareChapterEditorialHistory({extraction:own.extraction,canonical:history,current:history,native:editorial});
assert.deepEqual(prepared.pendingRepairIds,['qingshigao:026:r0007']);
assert.equal(prepared.approvalGranted,false);
fs.mkdirSync(out);
write('native-date-packet.json',newDates);
write('native-editorial-review-seed.json',prepared.document);

const scopes = ['qingshigao/026',...inventory.changedCases.map(r=>r.path.match(/identity-reviews\/(.+)\.json$/u)[1])];
assert.equal(new Set(scopes).size,8);
const identityInputs=context.snapshot.legacySeal(), results=[];
for(const scope of scopes){
 const [book,chapter]=scope.split('/'), key=book+'-'+chapter;
 const entry=scope===scopeKey ? own : context.load(book,chapter,opts);
 const localPeople=[...entry.localPeople.keys()].sort();
 const postingKeyHashes=[...new Set([...entry.localPeople.values()].flatMap(person=>
   localNameKeys(person).filter(row=>row.blocking).map(row=>sha256(row.key))))].sort();
 const queryFile=path.join(out,key+'-query.json'), outputFile=path.join(out,key+'-projection.json');
 write(key+'-query.json',{kind:'scoped-accepted-registry-query',sourceRevision:revision,scope:{book,chapter},localPeople,postingKeyHashes});
 await projectAcceptedRegistry({revision,identityInputs,queryFile,registryDirectory:registry,outputFile});
 const projection=read(outputFile);
 assert.equal(projection.grantsApproval,false);
 assert(!projection.membership.some(row=>row[0]===oldLocal));
 if(scope===scopeKey){
   const membership = p=>new Map(p.membership.map(([local,id])=>[local,id]));
   const before=membership(baselineProjection),after=membership(projection);
   assert.equal(before.get(oldLocal),canonical);
   for(const id of localPeople) assert.equal(after.get(id),before.get(id),'Surviving Qingshigao member moved: '+id);
 }else{
   const sourceProof=read('data/people/identity-reviews/'+scope+'.json');
   const dependency=inventory.changedCases.find(row=>row.path==='data/people/identity-reviews/'+scope+'.json');
   const oldCase=sourceProof.plan.cases.find(row=>row.canonicalPersonId===canonical && row.canonicalMembership.protectedLocalPeople.includes(oldLocal));
   assert.equal(oldCase?.canonicalMembership.anchorLocalId,dependency.anchorLocalId);
   const subject=projection.subjects.find(dossier=>dossier.id===canonical);
   assert.deepEqual(subject.localPeople.slice().sort(),oldCase.canonicalMembership.protectedLocalPeople.filter(id=>id!==oldLocal).sort());
   assert(subject.localPeople.includes(dependency.anchorLocalId));
 }
 results.push({scope,localPeople:localPeople.length,projectionSha256:sha256(fs.readFileSync(outputFile))});
}
write('candidate-preflight.json',{kind:'unapproved-qingshigao026-hosted-preflight',revision,baseline:baselineProjection.registryProvenance.revision,identityInputs,
 verifiedPriorDateItems:44,verifiedOrdinalChanges:28,pendingRepairIds:prepared.pendingRepairIds,collateralScopes:scopes.length-1,results,grantsApproval:false,canonicalWrites:0});
