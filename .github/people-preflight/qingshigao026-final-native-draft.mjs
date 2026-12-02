import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {sha256} from '../../scripts/lib/people-content.mjs';
import {buildPeopleExtractionPacket} from '../../scripts/build-people-extraction-packet.mjs';
import {loadProperNounMatcher} from '../../scripts/lib/people-candidates.mjs';
import {validateCompactPeopleExtraction} from '../../scripts/validate-people-extraction.mjs';
import * as editorial from '../../scripts/lib/people-editorial-decisions.mjs';
import {bindChapterRepairReasonMetadata} from '../../scripts/lib/people-chapter-native-inputs.mjs';
import {composeEnglishDateTransition,prepareEnglishDateTransition} from '../../scripts/prepare-people-english-date-transition.mjs';
import {combinedDatePacket} from '../../scripts/lib/people-combined-curation-review.mjs';
import {dateAuditReferencesCurrent,validateNewDateAuditReport} from '../../scripts/lib/people-date-audit.mjs';
import {peopleForExtraction} from '../../scripts/lib/people-validated-chapter.mjs';
import {pinnedIdentityChapterContext} from '../../scripts/lib/people-pinned-identity-source.mjs';
import {identityArtifactHash} from '../../scripts/lib/people-identity-artifacts.mjs';
import {captureIdentityProofComponent,reconcileIdentityProofComposition,validateIdentityProofComposition} from '../../scripts/lib/people-identity-proof-composition.mjs';
import {peopleDigest} from '../../scripts/lib/people-identity-seal.mjs';

assert(process.env.GITHUB_ACTIONS==='true'&&process.env.RUNNER_ENVIRONMENT==='github-hosted');
const out=process.argv[2];assert(path.isAbsolute(out));
const q='research/people/checkpoints/qingshigao026-retained-owner-continuation-20261202';
const final=q+'/final-english-review-evidence',returned=q+'/final-english-review-return';
const before=q+'/english-coverage-evidence',ident=q+'/native-review-evidence/qingshigao-026';
const book='qingshigao',chapter='026',scope={book,chapter};
const actual='run-2dbd548a-ed95-41b9-81dd-8621ec44db2f',reviewer='bc-d87b091d-c936-494f-9db1-5efd7458ca08';
const sourceRevision='6a192c37f4b89256aa861310000bde6013590154';
const raw=file=>fs.readFileSync(file),read=file=>JSON.parse(raw(file));
const enc=doc=>Buffer.from(JSON.stringify(doc,null,2)+'\n');
const capture=read(q+'/final-english-review-capture.json');
assert.equal(capture.actualRunId,actual);assert.equal(capture.actualReviewer,reviewer);
assert.equal(capture.outputCommit,'7be59bbfb8310a0cd39ae0c1c5b4cf5fe816d442');
const manifest=read(final+'/manifest.json'),index=read(returned+'/review-index.json');
assert.equal(sha256(raw(returned+'/review-index.json')),capture.indexSha256);
assert.equal(sha256(raw(final+'/manifest.json')),index.manifestSha256);
for(const [file,hash] of Object.entries(index.artifactSha256))assert.equal(sha256(raw(returned+'/'+file)),hash);
for(const row of Object.values(manifest.pins))assert.equal(sha256(raw(final+'/'+row.file)),row.sha256);
for(const row of manifest.pages)assert.equal(sha256(raw(final+'/'+row.file)),row.sha256);

const coverage=read(returned+'/coverage-index.json');
assert(coverage.all821SubstantivelyCompared&&coverage.reviewer.agentId===reviewer);
assert.deepEqual(coverage.unexaminedUnitFieldIds,[]);
assert.deepEqual(coverage.supplementalFixes,[]);
const compared=new Map(coverage.sourcePages.map(p=>[p.file,p]));
assert.equal(compared.size,11);assert.equal(compared.size,coverage.sourcePages.length);
for(const page of manifest.pages){
  const declared=compared.get(page.file), units=read(final+'/'+page.file).units;
  assert.equal(declared.sha256,page.sha256);
  for(const field of ['literal','idiomatic']){
    assert.equal(declared[field+'Fields'],units.filter(r=>r.requiredFields.includes(field)).length);
  }
  assert.equal(declared.fieldTotal,page.fieldsToReview);
}
assert.equal(manifest.pages.reduce((n,p)=>n+p.fieldsToReview,0),821);

const priorEditorial=read(q+'/reviewer-return/editorial-decision.json');
const oldEditorial=editorial.editorialReviews(priorEditorial);
const edited=read(returned+'/editorial-decision.json');
const seed=editorial.editorialReviews(read(final+'/native-editorial-review-seed.json'));
const provisionalReviews=editorial.editorialReviews(edited);
assert.equal(provisionalReviews.length,3);
assert.deepEqual(provisionalReviews.slice(0,2),oldEditorial);
assert.deepEqual(provisionalReviews[2].proposals,seed[2].proposals);
assert.deepEqual(provisionalReviews[2].input,seed[2].input);
assert.deepEqual(provisionalReviews[2].decisions.map(r=>r.repairId),manifest.pendingRepairIds);
assert(provisionalReviews[2].decisions.every(r=>r.decision==='accept'));
const finalRow=edited.reviews[2].reviewer;
assert.equal(finalRow.agentId,reviewer);assert.equal(finalRow.runId,capture.rawRunId);
assert.equal(finalRow.completedAt,capture.rawCompletedAt);
assert(Date.parse(capture.recordedAt)<Date.parse(capture.rawCompletedAt));
finalRow.runId=actual;
finalRow.completedAt=capture.recordedAt;
editorial.validateEditorialDecisionDocument(edited);

const sourceText=raw(final+'/source.json'),source=JSON.parse(sourceText),
  candidate=read(final+'/extraction-draft.json');
const beforeSource=read('data/qingshigao/026.json'),beforeExtraction=read(before+'/editorial-bound-extraction.json');
const beforeReportBytes=raw(before+'/reference-and-extraction-bound-date-report.json');
const ownerRows=read(q+'/english-owner-return/exact-repairs.json').repairs;
const repairs=ownerRows.map(r=>({book,chapter,unitId:r.unitId,field:r.field,before:r.exactBefore,after:r.exactAfter,reason:r.reason}));
const identityPacketBytes=raw(ident+'/source-review-packet.json'), identityPacket=JSON.parse(identityPacketBytes);
const transitionInput={book,chapter,beforeSource,beforeExtraction,beforeReportBytes,source,candidate,repairs,authorAgentIds:identityPacket.authorAgentIds};
const preflight=prepareEnglishDateTransition(transitionInput);
assert.deepEqual(preflight,read(final+'/native-date-transition.json'));
const rawDateReview=raw(returned+'/english-only-date-transition-review.json'),dateReview=JSON.parse(rawDateReview);
assert.equal(dateReview.preflightHash,manifest.pins.dateTransition.sha256);
const summary='Prior closed chronology unchanged; edits are non-date English only.';
assert(capture.rawProviderResult.includes(summary),'Need actual reviewer-authored chronology summary');
assert.equal(dateReview.summary,undefined);
const dateReviewBytes=enc({...dateReview,summary});
const staged=composeEnglishDateTransition(transitionInput,dateReviewBytes,{
 schemaVersion:1,kind:'captured-independent-english-date-transition',preflightHash:dateReview.preflightHash,reviewSha256:sha256(dateReviewBytes),
 agentId:reviewer,runId:actual,reviewerName:finalRow.name,recordedAt:capture.recordedAt});
const reason=bindChapterRepairReasonMetadata(candidate,edited,{priorRepairCount:7,canonicalReviewCount:2,
 actualReviewerAgentId:reviewer,authorAgentIds:identityPacket.authorAgentIds,native:editorial});
assert.equal(reason.candidate.translationRepairs.length,15);
const matcher=loadProperNounMatcher(),packet=buildPeopleExtractionPacket(book,chapter,{chapterData:source,properNounMatcher:matcher});
const result=validateCompactPeopleExtraction(reason.candidate,packet,{strictAliasDispositions:true}).normalized;
editorial.validateAppliedEditorialDecisions(edited,result);
const unbound=combinedDatePacket(book,chapter,source,candidate),bound=combinedDatePacket(book,chapter,source,reason.candidate);
assert.deepEqual({...bound,extractionHash:unbound.extractionHash},unbound);
const date={...staged.report,extractionHash:bound.extractionHash};
validateNewDateAuditReport(date,bound);
assert(dateAuditReferencesCurrent(date));
const output={source:sourceText,extraction:enc(reason.candidate),editorial:enc(edited),dateAudit:enc(date)};
const inputs=Object.fromEntries(Object.entries(output).map(([k,b])=>[k,sha256(b)]));

const reviewRoot=q+'/reviewer-return/identity/qingshigao-026';
const prep=read(ident+'/preparation-receipt.json'),priorCapture=read(q+'/independent-review-return-capture.json');
assert.equal(priorCapture.actualReviewerAgentId,reviewer);
assert.equal(priorCapture.actualRunId,'run-4dfc69f4-83d6-403a-ade3-6c2a2a1574b5');
assert.equal(priorCapture.outputCommit,'be8b330376447acbd2e7c3c55f28e17b25167a38');
const identities=prep.reviewParts.map(spec=>{
 const bytes=raw(ident+'/'+spec.file);
 const original=raw(reviewRoot+'/'+spec.file.replace('transport-','identity-report-'));
 const {transportPart,transportSha256,...native}=JSON.parse(original);
 assert.equal(transportPart,spec.file);assert.equal(transportSha256,sha256(bytes));
 const normalizedBytes=enc(native);
 const job={schemaVersion:1,kind:'captured-independent-identity-review-part',scope,phase:'report-recorded',agentId:reviewer,
  runId:priorCapture.actualRunId,authorAgentIds:identityPacket.authorAgentIds,sourcePacketSha256:prep.sourcePacketSha256,
  reportSha256:identityArtifactHash(normalizedBytes),transportSha256:identityArtifactHash(bytes)};
 return{bytes,normalizedBytes,job};
});
const aggregate={schemaVersion:1,kind:'captured-independent-identity-review-parts',scope,phase:'report-recorded',
 authorAgentIds:identityPacket.authorAgentIds,sourcePacketSha256:prep.sourcePacketSha256,parts:identities.map(i=>i.job)};
const components=identities.map(i=>captureIdentityProofComponent(identityPacketBytes,i.normalizedBytes,i.bytes,i.job,prep.transportPolicy,aggregate).component);

const {fingerprint:oldFingerprint,...former}=identityPacket.plan;
const body={...former,inputs};const plan={...body,fingerprint:peopleDigest(body)};
assert.notEqual(plan.fingerprint,oldFingerprint);
const sources=new Map([[book+':'+chapter,{packet,extraction:result,localPeople:peopleForExtraction(result)}]]);
const context=pinnedIdentityChapterContext(process.cwd(),sourceRevision);
for(const component of components)for(const person of component.receipt.sourcePeople){
 const [b,c]=person.localId.split(':'),key=b+':'+c;
 if(!sources.has(key))sources.set(key,context.load(b,c,{properNounMatcher:matcher,strictAliasDispositions:false}));
}
const localPersonMap=new Map(),canonicalByKnownId=new Map();
for(const item of plan.cases){
 canonicalByKnownId.set(item.canonicalPersonId,item.canonicalPersonId);
 for(const id of item.canonicalMembership.protectedLocalPeople){
  assert(!localPersonMap.has(id)||localPersonMap.get(id)===item.canonicalPersonId);
  localPersonMap.set(id,item.canonicalPersonId);
 }
}
const view={localPersonMap,canonicalByKnownId},sourcePlans=[identityPacket.plan];
const composed=reconcileIdentityProofComposition(view,sources,plan,sourcePlans,components);
assert.equal(composed.eligible.size,16);assert.deepEqual(composed.remainingCaseIds,[]);
const bundle={schemaVersion:1,kind:'chapter-identity-review-composition',scope,plan,sourcePlans,components,selections:composed.selections};
validateIdentityProofComposition(view,sources,scope,bundle,inputs);

fs.mkdirSync(out);
const names={source:'source.json',extraction:'extraction.json',editorial:'editorial-decisions.json',dateAudit:'date-audit.json'};
for(const [k,b] of Object.entries(output))fs.writeFileSync(path.join(out,names[k]),b,{flag:'wx'});
const proof=enc(bundle);
fs.writeFileSync(path.join(out,'identity-review.json'),proof,{flag:'wx'});
const receipt={kind:'qingshigao026-hosted-native-chapter-draft',scope,actualReviewerRun:actual,
  originalIdentityReviewerRun:priorCapture.actualRunId,providerReturnIndexSha256:capture.indexSha256,
  bilingualFields:821,previousApprovedFields:7,englishRepairs:15,identifiedPeople:16,dateItems:44,
  inputs,identityReviewSha256:sha256(proof),
  hostBinding:{originalEditorialSha256:index.artifactSha256['editorial-decision.json'],rawRunId:capture.rawRunId,rawCompletedAt:capture.rawCompletedAt,
    actualRunId:actual,recordedAt:capture.recordedAt,rawDateReviewSha256:sha256(rawDateReview),adaptedDateReviewSha256:sha256(dateReviewBytes),
    summarySource:'Exact actual provider result',editorialReasonBindings:reason.changes.length},
  requiresAcceptedMembershipReplay:true,requiresCollateralProofComposition:true,released:false,canonicalWrites:0};
fs.writeFileSync(path.join(out,'receipt.json'),enc(receipt),{flag:'wx'});
console.log(JSON.stringify({scope,englishFields:828,identityCases:16,dateItems:44,metadataBindings:reason.changes.length,
  requiresAcceptedMembershipReplay:true,requiresCollateralProofComposition:true,released:false}));
