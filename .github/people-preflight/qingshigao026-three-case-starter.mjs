import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {assertDossierPrimaryWitness} from '../../scripts/lib/people-identity-dossiers.mjs';
import {identityArtifactHash} from '../../scripts/lib/people-identity-artifacts.mjs';
import {localNameKeys} from '../../scripts/lib/people-resolution.mjs';

const [prepared,output]=process.argv.slice(2);
const raw=(folder,file)=>fs.readFileSync(path.join(folder,file));
const preparation=JSON.parse(raw(prepared,'receipt.json'));
assert.equal(preparation.kind,'focused-dossier-review-preparation');
assert.equal(preparation.grantsApproval,false);
assert.deepEqual(preparation.scopes.map(row=>row.scope),['hanshu/091','shiji/084']);
const records=[];
for(const scope of preparation.scopes){
 const folder=path.join(prepared,scope.scope.replace('/','-'));
 const sourceBytes=raw(folder,'source-review-packet.json');
 assert.equal(identityArtifactHash(sourceBytes),scope.sourcePacketSha256);
 const packet=JSON.parse(sourceBytes);
 assert.equal(packet.plan.fingerprint,scope.planFingerprint);
 assert.equal(packet.registryProvenance.revision,scope.sourceRevision);
 assert.deepEqual([...packet.reviewCaseIds].sort(),[...scope.caseIds].sort());
 const transports=scope.transport.map(part=>{
  const bytes=raw(folder,part.file);
  assert.equal(bytes.length,part.bytes);
  assert.equal(identityArtifactHash(bytes),part.sha256);
  const transport=JSON.parse(bytes);
  assert.equal(transport.planFingerprint,scope.planFingerprint);
  assert.equal(transport.sourcePacketSha256,scope.sourcePacketSha256);
  return transport;
 });
 assert.deepEqual(transports.flatMap(t=>t.reviewCases.map(row=>row.caseId)).sort(),[...scope.caseIds].sort());
 const people=new Map(packet.people.map(person=>[person.localId,person]));
 const chinese=new Map(packet.units.map(unit=>[[unit.book,unit.chapter,unit.id].join(':'),unit.zh]));
 const result=[];
 for(const caseId of scope.caseIds){
  const item=packet.plan.cases.find(row=>row.id===caseId);
  const priors=packet.retainedIdentityProof.components.flatMap(component=>JSON.parse(component.reportText).reviews)
    .filter(row=>row.caseId===caseId&&row.verdict==='approve'&&row.membershipFingerprint===item.canonicalMembership.fingerprint);
  assert.equal(priors.length,1);
  assert.equal(priors[0].unresolvedIdentity,true);
  const required=[...new Set([...item.localPeople,item.canonicalMembership.anchorLocalId])];
  const witnesses=required.map(localId=>{
   const witness=priors[0].sourceWitnesses.find(row=>row.localId===localId);
   assert(witness);
   assertDossierPrimaryWitness(witness,people.get(localId),chinese,localNameKeys);
   return {witness,primaryChinese:chinese.get([witness.book,witness.chapter,witness.unitId].join(':')),
    displayedName:people.get(localId).preferredNameSuggestion};
  });
  result.push({caseId,canonicalPersonId:item.canonicalPersonId,currentDossierVersion:item.dossierVersion,
   membershipFingerprint:item.canonicalMembership.fingerprint,protectedMemberCount:item.canonicalMembership.protectedLocalPeople.length,
   anchorLocalId:item.canonicalMembership.anchorLocalId,localPeople:item.localPeople,
   requiredUnresolvedIdentity:true,previousReason:priors[0].reason,witnesses});
 }
 records.push({scope:scope.scope,planFingerprint:scope.planFingerprint,sourcePacketSha256:scope.sourcePacketSha256,
  sourceRevision:scope.sourceRevision,reportName:scope.scope.replace('/','-')+'-identity-report.json',
  outputSchema:packet.requiredReport,cases:result});
}
assert.equal(records.flatMap(record=>record.cases).length,3);
const bytes=Buffer.from(JSON.stringify({kind:'three-case-identity-review-starter',inputs:records,
 instructions:'Review only these three IDs. Inspect the current chapter and anchor excerpts. Preserve uncertainty and accepted membership unless there is a concrete contradiction, which requires a hold. Use the exact report schema and actual reviewer identity. Do not use a workspace checkout or search. If you need more evidence, request one exact local record, membership list, or Chinese unit at a time, capped at 8 KiB per response. Raw packets and original approvals are preserved on the host. Return the two separate native reports with no extra fields.'},null,2)+'\n');
assert(bytes.length<=16*1024,'Starter exceeded its evidence byte budget');
fs.writeFileSync(output,bytes,{flag:'wx'});
console.log(JSON.stringify({bytes:bytes.length,sha256:identityArtifactHash(bytes),cases:3}));
