import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {registerHooks} from 'node:module';
import {fileURLToPath,pathToFileURL} from 'node:url';
const root=process.cwd(),tmp=os.tmpdir(),master='925a6add9d068566d50138c38889404c3ee354f2';
const read=f=>JSON.parse(fs.readFileSync(path.join(tmp,f)));
const {joseon,historic,guangxu,earlierEnglish}=JSON.parse(fs.readFileSync(process.argv[2]));
const modules=new Map();
registerHooks({load(url,context,next){
 if(url.startsWith('file:')){
  const file=path.relative(root,fileURLToPath(url));
  if(/^((scripts|functions)\/.*|[^/]+)\.(mjs|js)$/.test(file)){
   if(!modules.has(file))modules.set(file,execFileSync('git',['show',master+':'+file]));
   return {format:'module',source:modules.get(file),shortCircuit:true};
  }
 }
 return next(url,context);
}});
const dir=pathToFileURL(path.join(root,'scripts/lib')+'/');
const {pinnedIdentityChapterContext}=await import(new URL('people-pinned-identity-source.mjs',dir));
const {buildCompactInput}=await import(new URL('people-compact.mjs',dir));
const {contentUnits,setTranslationField,sha256}=await import(new URL('people-content.mjs',dir));
const {dateAuditItems,dateAuditDiagnostics,unresolvedDateAuditItems}=await import(new URL('people-date-audit.mjs',dir));
const {buildPeopleExtractionPacket}=await import(new URL('scripts/build-people-extraction-packet.mjs',pathToFileURL(root+'/')));
const {validateCompactPeopleExtraction}=await import(new URL('scripts/validate-people-extraction.mjs',pathToFileURL(root+'/')));
const book='qingshigao',chapter='093',scope=book+'/'+chapter;
const ctx=pinnedIdentityChapterContext(root,master);
const upstream=ctx.inputs(book,chapter);
assert.deepEqual(upstream,joseon.inputs);assert.deepEqual(upstream,guangxu.sources);
assert.equal(ctx.dates(book,chapter).status,'audited');
const current=ctx.load(book,chapter,{strictAliasDispositions:true});
const source=ctx.snapshot.json('data/'+scope+'.json'),units=new Map(contentUnits(source).map(u=>[u.id,u]));
const original=current.raw,candidate=structuredClone(original);
for(const {previousIndex,claim} of [...joseon.removed.claims].sort((a,b)=>b.previousIndex-a.previousIndex)){
 assert.deepEqual(candidate.claims[previousIndex],claim);
 candidate.claims.splice(previousIndex,1);
}
const retire=new Map(joseon.removed.people.map(row=>[row[0],row]));
for(const [id,row] of retire) assert.deepEqual(candidate.people.find(p=>p[0]===id),row);
candidate.people=candidate.people.filter(row=>!retire.has(row[0]));
for(const {local,before,after} of joseon.changedRelatedPeople){
 const row=candidate.people.find(p=>p[0]===local);
 assert.deepEqual(row[4].r,before);
 row[4].r=after;
}
assert.deepEqual(candidate.input,original.input);
assert.deepEqual(original.people.filter(row=>!candidate.people.some(c=>c[0]===row[0])).map(p=>p[0]),['p058','p059']);
const repairs=[];
for(const change of earlierEnglish){
 repairs.push({unit:'s0215',field:change.field,before:change.before,after:change.after,
   reason:'The Joseon funerary account places the queen as Yeongjo’s later consort. The Qing ritual record describes the familial rank of great-grandmother without establishing biological descent.'});
}
const rites=units.get('s0328').source.translations[0];
repairs.push(
 {unit:'s0328',field:'literal',before:rites.literal,after:'In “Questions of Zengzi”: “If the bridegroom’s father or mother dies while he is on his way to fetch the bride, the bride changes into a long cloth robe and a white silk headband and hastens to join the mourning.”',
  reason:'The Qing text condenses the exchange under its Book of Rites heading. Zengzi asks about the case and Confucius gives the clothing instruction in the received dialogue.'},
 {unit:'s0328',field:'idiomatic',before:rites.idiomatic,after:'“Questions of Zengzi” prescribes that if one of the groom’s parents dies during the bridal procession, the bride put on a long cloth robe and a white silk headband and hurry to join the mourning.',
  reason:'Preserve the specific dress and timing. The source text quotes an exchange whose answer is attributed to Confucius.'}
);
const inscription=units.get('s0105').source.translations[0];
repairs.push(
 {unit:'s0105',field:'literal',before:inscription.literal,
  after:'Burial followed princely rites; the emperor composed the stele inscription in person; the prince’s posthumous title was Xian.',
  reason:'帝 is the emperor who writes the epitaph. The burial and bestowed title refer to the deceased prince.'},
 {unit:'s0105',field:'idiomatic',before:inscription.idiomatic,
  after:'Burial followed princely rites; the emperor composed the stele inscription; the prince’s posthumous title was Xian.',
  reason:'The possessor of the posthumous title is the deceased prince. Name the subject explicitly to preserve that distinction.'}
);
for(const repair of repairs) {
 const unit=units.get(repair.unit);
 setTranslationField(source,unit,repair.field,repair.before,repair.after);
}
const exactClaimEdits=[];
for(const c of historic.changes){
 const [,family,index]=c.pointer.split('/');
 if(family==='people'){
   const id=original.people[Number(index)][0],target=candidate.people.find(p=>p[0]===id);
   assert.deepEqual(target[4].a,c.before);target[4].a=c.after;
 }else{
   const affected=candidate.claims.findIndex(row=>JSON.stringify(row)===JSON.stringify(c.before));
   assert(affected>=0);
   candidate.claims[affected]=c.after;
   exactClaimEdits.push({originalOrdinal:Number(index)+1,candidateOrdinal:affected+1,evidence:c.before[4]});
 }
}
for(const row of candidate.claims){
 if(row[1]!=='family-relationship'||!['p055','p056'].includes(row[0])||
    !['p055','p056'].includes(row[2].personId)||row[2].kinshipTerm?.zh!=='曾祖母'||!row[4].includes('s0215'))continue;
 row[2]={...row[2],relation:'kin-of',kinshipTerm:{zh:'曾祖母',en:'great-grandmother by marriage'}};
 delete row[2].line;
}
for(const s of [...historic.surfaces,...guangxu.surfaces]){
 assert(!candidate.surfaces.some(row=>row[0]===s[0]&&row[2]===s[2]&&row[3]===s[3]));
 candidate.surfaces.push(s);
}
const packet=buildPeopleExtractionPacket(book,chapter,{chapterData:source});
candidate.input=buildCompactInput(packet);
const validated=validateCompactPeopleExtraction(candidate,packet,{strictAliasDispositions:true});
const {peopleForExtraction}=await import(new URL('people-validated-chapter.mjs',dir));
const {assertDossierPrimaryWitness}=await import(new URL('people-identity-dossiers.mjs',dir));
const {localNameKeys}=await import(new URL('people-resolution.mjs',dir));
const candidatePeople=peopleForExtraction(validated.normalized);
const witnessUnits=new Map(packet.units.map(u=>[book+':'+chapter+':'+u.id,u.zh]));
const witnesses=[...historic.resultWitnesses.map(({localId,book,chapter,unitId,quote})=>({localId,book,chapter,unitId,quote})),...guangxu.witnesses];
for(const witness of witnesses)assertDossierPrimaryWitness(witness,candidatePeople.get(witness.localId),witnessUnits,localNameKeys,new Map(),candidatePeople);
const prior=dateAuditItems(original),next=dateAuditItems(candidate);
const shape=item=>JSON.stringify(Object.fromEntries(Object.entries(item).filter(([k])=>!['claimIndex','id'].includes(k))));
const index=new Map();
for(const item of prior.items){
 const key=shape(item);
 index.set(key,[...(index.get(key)??[]),item.id]);
}
const affectedSourceUnits=new Set(['s0050','s0096','s0105','s0215','s0328']);
const affectedPeople=new Set(['p032','p055','p056','p057','p062']);
const retired=new Set(prior.items.map(i=>i.id)),fresh=[],retained=[],bySource=[];
for(const item of next.items){
 const candidates=index.get(shape(item))??[];
 if(candidates.length!==1){fresh.push(item.id);continue;}
 const old=candidates[0];retired.delete(old);
 const touches=(item.evidence??[]).some(id=>affectedSourceUnits.has(id))||affectedPeople.has(item.personId);
 (touches?bySource:retained).push({old,current:item.id});
}
assert.equal(dateAuditDiagnostics(next).length,0);
assert.equal(unresolvedDateAuditItems(next).length,0);
const report={master,scope,upstream,strictExtractionPassed:true,stats:validated.stats,sourceDraftSha256:sha256(JSON.stringify(source)),
candidateExtractionSha256:sha256(JSON.stringify(candidate)),repairs:repairs.map(r=>({book,chapter,...r})),exactClaimEdits,
temporaryRetirementCandidates:['p058','p059'],newMentionSurfaces:[...historic.surfaces,...guangxu.surfaces],
dateChecks:{previous:prior.items.length,current:next.items.length,changedOrAmbiguous:fresh,affectedDependencies:bySource,oldRowsWithoutUniqueMatch:[...retired],retainedLeads:retained},
canonicalWrites:0,independentApprovals:0,individuallyValidatedPrimaryWitnesses:witnesses,
limitation:'This is an isolated draft and exact-row triage. The established host approval route must explicitly admit the combined ownership and English amendment, or stage in an approved sequence and reconcile through native validators.'};
fs.writeFileSync(path.join(tmp,'qingshigao093-composed-rehearsal-20261207.json'),JSON.stringify(report,null,2)+'\n');
console.log(JSON.stringify({stats:report.stats,changed:report.dateChecks.changedOrAmbiguous,affected:bySource.length,retained:retained.length,previous:prior.items.length,current:next.items.length}));
