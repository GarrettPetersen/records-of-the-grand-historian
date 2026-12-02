import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {chapterIdentityInputs} from '../../scripts/lib/people-chapter-identity.mjs';
import {loadProperNounMatcher} from '../../scripts/lib/people-candidates.mjs';
import {sha256} from '../../scripts/lib/people-content.mjs';
import {memberContract,planChapterIdentityReview,IDENTITY_REVIEW_LIMITS} from '../../scripts/lib/people-identity-dossiers.mjs';
import {extractionAuthorAgentIds} from '../../scripts/lib/people-extraction-authorship.mjs';
import {localNameKeys} from '../../scripts/lib/people-resolution.mjs';
import {peopleDigest} from '../../scripts/lib/people-identity-seal.mjs';
import {pinnedIdentityChapterContext} from '../../scripts/lib/people-pinned-identity-source.mjs';
import {identityArtifactHash} from '../../scripts/lib/people-identity-artifacts.mjs';
import {compactChapterIdentityReviewPacket,identityReviewTransportPolicy,identityReviewTransportMaxBytes,splitChapterIdentityReviewTransport} from '../../scripts/lib/people-identity-review-transport.mjs';
import {collectChapterIdentityPrimaryUnits,writePreparedIdentityReviewArtifacts} from '../../scripts/prepare-people-chapter-identity.mjs';

const [artifactDir,out] = process.argv.slice(2);
assert(process.env.GITHUB_ACTIONS==='true' && process.env.RUNNER_ENVIRONMENT==='github-hosted');
assert(path.isAbsolute(artifactDir)&&path.isAbsolute(out));
const exactCandidate='6a192c37f4b89256aa861310000bde6013590154';
const owner='bc-5782b067-a4f3-49a7-936b-07d6064d1de5';
const reviewer='bc-d87b091d-c936-494f-9db1-5efd7458ca08';
const history='research/people/checkpoints/qingshigao026-retained-owner-continuation-20261202';
const read=file=>JSON.parse(fs.readFileSync(file));
const reviewedAuthorIds=proof=>proof?.kind==='chapter-identity-review-composition'
  ? proof.components.flatMap(c=>c.receipt.authorAgentIds) : proof?.receipt?.authorAgentIds??[];
const rowByScope=new Map(read(history+'/protected-proof-dependencies.json').changedCases.map(row=>
  [row.path.match(/identity-reviews\/(.+)\.json$/u)[1],row]));
const preflight=read(path.join(artifactDir,'candidate-preflight.json'));
assert.equal(preflight.revision,exactCandidate);
assert.equal(preflight.grantsApproval,false);
assert.equal(preflight.results.length,8);
assert.equal(preflight.verifiedPriorDateItems,44);
const onlyDate=path.join(artifactDir,'native-date-packet.json');
const onlyEditorial=path.join(artifactDir,'native-editorial-review-seed.json');
const snapshot=pinnedIdentityChapterContext(process.cwd(),exactCandidate);
const matcher=loadProperNounMatcher();
const cached=new Map();
const load=(book,chapter)=>{
 const name=book+':'+chapter;
 if(!cached.has(name))cached.set(name,snapshot.load(book,chapter,{properNounMatcher:matcher,strictAliasDispositions:false}));
 return cached.get(name);
};
fs.mkdirSync(out,{recursive:false});
for(const file of [onlyDate,onlyEditorial]){
 fs.copyFileSync(file,path.join(out,path.basename(file)),fs.constants.COPYFILE_EXCL);
}
const manifest={kind:'hosted-native-qingshigao026-review-preparation',exactCandidate,owner,reviewer,
  editorial:(preflight.pendingRepairIds),chronologyItems:44,records:[],grantsApproval:false};
const write=(file,data)=>fs.writeFileSync(file,JSON.stringify(data,null,2)+'\n',{flag:'wx'});
for(const {scope:key,projectionSha256} of preflight.results){
  const [book,chapter]=key.split('/'), scope={book,chapter}, own=load(book,chapter);
  const projPath=path.join(artifactDir,book+'-'+chapter+'-projection.json');
  const projBytes=fs.readFileSync(projPath);
  assert.equal(sha256(projBytes),projectionSha256);
  const p=JSON.parse(projBytes);
  assert.deepEqual(p.scope,scope);
  assert.equal(p.registryProvenance.revision,exactCandidate);
  assert.equal(p.registryProvenance.identityInputs,preflight.identityInputs);
  const index={
    dossiers:new Map([...p.subjects,...p.dossierHeaders].map(d=>[d.id,d])),
    chapters:new Map([[book+':'+chapter,new Map(p.chapter)]]),
    postings:new Map(p.postings),englishUnknownPostings:new Map(p.englishUnknownPostings),
    dossierVersions:new Map(p.dossierVersions),memberVersions:new Map(p.membership.map(([id,,version])=>[id,version])),
  };
  const inputs=chapterIdentityInputs(book,chapter);
  const isTarget=key==='qingshigao/026';
  const formerProof=isTarget?null:read(rowByScope.get(key).path);
  if(isTarget){
    inputs.editorial=sha256(fs.readFileSync(onlyEditorial));
    inputs.dateAudit=sha256(fs.readFileSync(onlyDate));
  }
  const plan=planChapterIdentityReview(index,scope,inputs,IDENTITY_REVIEW_LIMITS);
  const selected=isTarget ? plan.cases : plan.cases.filter(c=>c.canonicalPersonId===rowByScope.get(key).canonicalPersonId);
  const old=formerProof?.plan.cases.find(c=>c.id===selected[0]?.id);
  if(isTarget)assert.equal(selected.length,16);
  else {
    assert.equal(selected.length,1);
    assert(old);
    assert.equal(selected[0].canonicalMembership.anchorLocalId,old.canonicalMembership.anchorLocalId);
    assert.deepEqual(selected[0].canonicalMembership.protectedLocalPeople,
      old.canonicalMembership.protectedLocalPeople.filter(id=>id!=='qingshigao:026:p001'));
  }
  const authors=[...new Set([...extractionAuthorAgentIds(own.extraction),...reviewedAuthorIds(formerProof),owner])];
  assert(!authors.includes(reviewer));
  const sources=new Map([[book+':'+chapter,own]]), relevant=new Map();
  for(const id of new Set(selected.flatMap(c=>[...c.localPeople,c.canonicalMembership.anchorLocalId]))){
    const [b,c]=id.split(':'), source=load(b,c), person=source.localPeople.get(id);
    assert(person,'Missing native review person '+id);
    assert.equal(peopleDigest(memberContract(person,localNameKeys(person))),index.memberVersions.get(id));
    sources.set(b+':'+c,source);relevant.set(id,person);
  }
  const units=[...collectChapterIdentityPrimaryUnits(own,sources,relevant).values()];
  const ids=[...new Set(selected.flatMap(c=>c.candidateDossiers.map(row=>row.id)))];
  const dossierHeaders=ids.map(id=>{
    const {version,names,matching,localPeople}=index.dossiers.get(id);
    return {id,version,names,matching,localPeople};
  });
  const packet={schemaVersion:1,kind:'source-chapter-dossier-review-packet',scope,plan,
    reviewCaseIds:selected.map(c=>c.id),authorAgentIds:authors,registryProvenance:p.registryProvenance,
    acceptedMembershipAuthority:'Provisional exact overlay of the pinned protected PR and the Qingshigao 026 owner draft. The host must prove accepted membership and unchanged release dependencies after the protected parent is admitted. Preserve explicit uncertainty.',
    people:[...relevant.values()],units,candidateDossiers:dossierHeaders,
    requiredReport:{schemaVersion:1,planFingerprint:plan.fingerprint,reviewer:{agentId:reviewer,name:'ACTUAL_REVIEWER_NAME'},
      reviews:[{caseId:'EXACT_CASE_ID',verdict:'approve or hold',canonicalPersonId:'EXACT_CANONICAL_ID',membershipReviewed:true,
        membershipFingerprint:'EXACT_MEMBERSHIP_FINGERPRINT',ambiguityReviewed:true,unresolvedIdentity:true,reason:'Substantive source reason',
        sourceWitnesses:[{localId:'TARGET_OR_ANCHOR_ID',book:'BOOK',chapter:'NNN',unitId:'UNIT',quote:'EXACT_CHINESE'}]}]},
    instructions:'Review the selected exact assignment and corresponding primary evidence. Preserve any existing cross-record uncertainty. This review does not merge or separate any dossier. Return only current native report parts. Flag disagreements or omissions with exact source.'};
  const transport=compactChapterIdentityReviewPacket(packet);
  const t=Buffer.from(JSON.stringify(transport)+'\n'), s=Buffer.from(JSON.stringify(packet,null,2)+'\n');
  const transportPolicy=identityReviewTransportPolicy(),max=identityReviewTransportMaxBytes(transportPolicy);
  const reviewParts=t.length>max ? splitChapterIdentityReviewTransport(transport,max) : [];
  const receipt={scope,sourceRevision:exactCandidate,inputs,projectionSha256,planFingerprint:plan.fingerprint,
    sourcePacketSha256:identityArtifactHash(s),transportSha256:identityArtifactHash(t),packetBytes:s.length,transportBytes:t.length,
    transportPolicy,independentReviewCompleted:false,grantsApproval:false,reviewCaseIds:packet.reviewCaseIds};
  if(reviewParts.length)receipt.reviewParts=reviewParts.map((part,i)=>{
    const bytes=Buffer.from(JSON.stringify(part)+'\n');
    return {file:'transport-part-'+String(i+1).padStart(3,'0')+'.json',bytes:bytes.length,sha256:identityArtifactHash(bytes),caseIds:part.reviewCases.map(c=>c.caseId)};
  });
  const name=book+'-'+chapter;
  writePreparedIdentityReviewArtifacts(path.join(out,name),{packet,plan,transport,receipt,reviewParts});
  manifest.records.push({scope,folder:name,planFingerprint:plan.fingerprint,sourcePacketSha256:receipt.sourcePacketSha256,
    transportSha256:receipt.transportSha256,sourceUnits:own.packet.units.length,reviewCaseIds:packet.reviewCaseIds});
}
assert.equal(manifest.records.reduce((n,row)=>n+row.reviewCaseIds.length,0),23);
write(path.join(out,'manifest.json'),manifest);
