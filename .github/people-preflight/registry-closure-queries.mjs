import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {loadProperNounMatcher} from '../../scripts/lib/people-candidates.mjs';
import {pinnedIdentityChapterContext} from '../../scripts/lib/people-pinned-identity-source.mjs';
import {localNameKeys} from '../../scripts/lib/people-resolution.mjs';
import {sha256} from '../../scripts/lib/people-content.mjs';
import {readIdentityDossierRegistry} from '../../scripts/lib/people-identity-dossier-delta.mjs';
import {projectAcceptedRegistry} from './project-accepted-registry.mjs';

const [revision,registry,out]=process.argv.slice(2);
assert.match(revision??'',/^[a-f0-9]{40}$/u);
assert(path.isAbsolute(registry)&&path.isAbsolute(out)&&!fs.existsSync(out));
assert(process.env.GITHUB_ACTIONS==='true'&&process.env.RUNNER_ENVIRONMENT==='github-hosted');
const context=pinnedIdentityChapterContext(process.cwd(),revision),identityInputs=context.snapshot.legacySeal();
const matcher=loadProperNounMatcher();
const scopes=[['beiqishu','048'],['shiji','051'],['jinshu','085'],['liangshu','030']];
fs.mkdirSync(out,{mode:0o700});
const results=[];
for(const [book,chapter] of scopes) {
 const scope={book,chapter},key=book+'-'+chapter;
 const entry=context.load(book,chapter,{properNounMatcher:matcher,strictAliasDispositions:book==='beiqishu'});
 const localPeople=[...entry.localPeople.keys()].sort();
 const postingKeyHashes=[...new Set([...entry.localPeople.values()].flatMap(person=>
   localNameKeys(person).filter(row=>row.blocking).map(row=>sha256(row.key))))].sort();
 assert(localPeople.length>0&&localPeople.length<=256,key+' chapter inventory exceeds scope');
 assert(postingKeyHashes.length>0&&postingKeyHashes.length<=512,key+' posting request exceeds scope');
 const queryFile=path.join(out,key+'-query.json'),outputFile=path.join(out,key+'-projection.json');
 fs.writeFileSync(queryFile,JSON.stringify({kind:'scoped-accepted-registry-query',sourceRevision:revision,
  scope,localPeople,postingKeyHashes})+'\n',{flag:'wx',mode:0o600});
 const projection=await projectAcceptedRegistry({revision,identityInputs,queryFile,
  registryDirectory:registry,outputFile});
 const projected=JSON.parse(fs.readFileSync(outputFile));
 assert(projected.grantsApproval===false);
 if(book==='beiqishu') {
  assert.equal(localPeople.length,62);
  assert(['p029','p030','p058'].every(id=>!localPeople.includes('beiqishu:048:'+id)));
 }
 if(book==='shiji') {
  const subject=projected.subjects.find(d=>d.id==='per_0YN0CZXP5ZS6MFQYJ3S2');
  assert(subject?.localPeople.includes('shiji:051:p005'));
  assert.equal(subject.localPeople.length,21);
  assert(!subject.localPeople.includes('beiqishu:048:p030'));
 }
 results.push({scope,localPeople:localPeople.length,keys:postingKeyHashes.length,
   output:path.basename(outputFile),sha256:sha256(fs.readFileSync(outputFile)),...projection});
}
const index=await readIdentityDossierRegistry(registry,new Map());
try {
 assert.equal(index.provenance.revision,revision);
 assert.equal(index.provenance.identityInputs,identityInputs);
 const targetIds=['jinshu:031:p149','jinshu:031:p159'];
 const dossierIds=['per_318GJPXG1RWRAPC68A5T','per_0YN0CZXP5ZS6MFQYJ3S2'];
 const identities=targetIds.map(localId=>{
   const canonical=index.localPersonMap.get(localId);
   assert(canonical&&index.memberVersions.has(localId));
   return {localId,canonical,memberVersion:index.memberVersions.get(localId)};
 });
 const dossiers=dossierIds.map(requestedId=>{
   const canonical=index.canonicalByKnownId.get(requestedId);
   assert(canonical);
   const target=index.dossiers.get(canonical);
   assert(target?.version===index.dossierVersions.get(canonical));
   return {requestedId,canonical,version:target.version,members:target.localPeople};
 });
 const proof={scope:{book:'jinshu',chapter:'031'},revision,identityInputs,identities,dossiers,grantsApproval:false};
 const file=path.join(out,'jinshu-031-candidate-dependencies.json');
 const contents=Buffer.from(JSON.stringify(proof,null,2)+'\n');
 fs.writeFileSync(file,contents,{flag:'wx',mode:0o600});
 results.push({scope:proof.scope,output:path.basename(file),sha256:sha256(contents),scopedCases:identities.length});
}finally{index.close();}
console.log(JSON.stringify({revision,identityInputs,results,grantsApproval:false},null,2));
