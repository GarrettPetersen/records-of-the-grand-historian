import {execFileSync} from 'node:child_process';
import {readFileSync,writeFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {join} from 'node:path';
import {isDeepStrictEqual} from 'node:util';
import {identityChapterChineseFingerprint, semanticIdentitySourceFingerprint} from './scripts/lib/people-identity-semantic-source.mjs';
const root=process.env.TMPDIR;
const repoBase='data/people/generated/chapter-owners/coordinator-six-retained-identity-20261207';
const recovered=JSON.parse(readFileSync(join(root,'retained-reconstructed-historical-plans-audit.json')));
const reports=JSON.parse(readFileSync(join(root,'retained-two-historical-review-case-reuse-leads.json')));
const four=JSON.parse(readFileSync(join(root,'retained-four-historical-review-reuse-audit.json')));
const zipFiles={'shiji/050':'shiji050-old-native-evidence.zip','beiqishu/036':'beiqishu036-old-native-evidence.zip'};
const sha=value=>createHash('sha256').update(value).digest('hex');
const check=(ok,error)=>{if(!ok)throw Error(error);};
const currentScope=(x,book,chapter)=>({units:x.units.filter(u=>u.book===book&&u.chapter===chapter)});
const assignment=caseRow=>Object.fromEntries(['id','canonicalPersonId','dossierVersion','canonicalMembership','localPeople','memberVersions'].map(k=>[k,caseRow[k]]));
const summary=[];
for(const chapter of recovered.runs.flatMap(run=>run.scopes)){
 const {scope}=chapter;
 const grouped=!zipFiles[scope];
 const prefix=grouped?scope.replace('/','-')+'/':'';
 const file=join(root,zipFiles[scope]??'four-old-native-evidence.zip');
 check(sha(readFileSync(file))===chapter.artifactDigest.split(':')[1],`Recovered archive changed ${scope}`);
 const source=execFileSync('unzip',['-p',file,prefix+'source-review-packet.json'],{maxBuffer:5*1024*1024});
 check(sha(source)===chapter.sourcePacketSha256,`Historical packet changed ${scope}`);
 const old=JSON.parse(source);
 const stem=scope.replace('/','-');
 const basePath=`${repoBase}/verified-evidence/${stem}`;
 const currentBytes=readFileSync(`${basePath}/source-review-packet.json`);
 const currentReceipt=JSON.parse(readFileSync(`${basePath}/preparation-receipt.json`));
 check(sha(currentBytes)===currentReceipt.sourcePacketSha256,`Current packet changed ${scope}`);
 const current=JSON.parse(currentBytes);
 const [book,number]=scope.split('/');
 const completeChineseMatches=identityChapterChineseFingerprint(currentScope(old,book,number))===identityChapterChineseFingerprint(currentScope(current,book,number));
 const oldCases=new Map(old.plan.cases.map(row=>[row.id,row]));
 const currentCases=new Map(current.plan.cases.map(row=>[row.id,row]));
 const oldPeople=new Map(old.people.map(row=>[row.localId,row]));
 const currentPeople=new Map(current.people.map(row=>[row.localId,row]));
 const personCache=new Map();
 function compare(localId){
  if(!personCache.has(localId)){
   const a=oldPeople.get(localId),b=currentPeople.get(localId);
   const same=a&&b?semanticIdentitySourceFingerprint(a,currentScope(old,a.book,a.chapter))===semanticIdentitySourceFingerprint(b,currentScope(current,b.book,b.chapter)):null;
   personCache.set(localId,same);
  }
  return personCache.get(localId);
 }
 const originals=grouped?[four.reuseFindings.find(r=>r.scope===scope).reportInputs.at(-1)]:reports.outputs.find(r=>r.scope===scope).originalReports;
 const records=originals.flatMap(report=>{
  const name=(grouped?report.commit+'-':'')+report.path.split('/').at(-1);
  const raw=readFileSync(`${repoBase}/retained-owner-handoffs/${stem}/historical-independent/${name}`);
  check(`sha256:${sha(raw)}`===report.sha256,`Archived report changed ${scope}`);
  return JSON.parse(raw).reviews;
 });
 const decisions=records.map(row=>{
  const before=oldCases.get(row.caseId),after=currentCases.get(row.caseId);
  check(before&&after,`Missing case ${row.caseId}`);
  const deps=[...new Set([...before.localPeople,before.canonicalMembership.anchorLocalId,...row.sourceWitnesses.map(w=>w.localId)])];
  const changed=deps.filter(id=>compare(id)===false),missing=deps.filter(id=>compare(id)===null);
  const target=before.localPeople[0];
  const canUseSingleton=before.canonicalPersonId===after.canonicalPersonId && [before.localPeople,after.localPeople,before.canonicalMembership.protectedLocalPeople,after.canonicalMembership.protectedLocalPeople,Object.keys(before.memberVersions),Object.keys(after.memberVersions)].every(ids=>isDeepStrictEqual(ids,[target])) && before.canonicalMembership.anchorLocalId===target && after.canonicalMembership.anchorLocalId===target;
  return {caseId:row.caseId,verdict:row.verdict,canUseSingleton,sameAssignment:isDeepStrictEqual(assignment(before),assignment(after)),sameCaseEvidence:isDeepStrictEqual(before,after),coveredUncertainty:row.unresolvedIdentity,changed,missing};
 });
 const direct=decisions.filter(r=>r.verdict==='approve'&&r.sameAssignment&&(r.coveredUncertainty||r.sameCaseEvidence)&&!r.changed.length&&!r.missing.length&&completeChineseMatches);
 const singleton=decisions.filter(r=>r.verdict==='approve'&&!r.sameAssignment&&r.coveredUncertainty&&r.canUseSingleton&&!r.changed.length&&!r.missing.length&&completeChineseMatches);
 summary.push({scope,singletonReplayLeads:singleton.length,completeChineseMatches,originalReviewCases:decisions.length,readOnlyNativeSemanticReuseLeads:direct.length,needsFurtherInvestigation:decisions.filter(r=>r.verdict==='approve'&&!direct.includes(r)&&!singleton.includes(r)),preservedHoldCases:decisions.filter(r=>r.verdict==='hold')});
}
const result={sourceRevision:reports.master,summary,approvalGranted:false,depProof:'Native semantic person and Chinese packet fingerprints compared on authenticated original and current scoped source packets.'};
writeFileSync(join(root,'retained-six-semantic-dependency-replay.json'),JSON.stringify(result,null,2)+'\n');
console.log(JSON.stringify(summary.map(({scope,completeChineseMatches,originalReviewCases,readOnlyNativeSemanticReuseLeads,singletonReplayLeads,needsFurtherInvestigation,preservedHoldCases})=>({scope,completeChineseMatches,originalReviewCases,readOnlyNativeSemanticReuseLeads,singletonReplayLeads,investigate:needsFurtherInvestigation.length,holds:preservedHoldCases.length})),null,2));
