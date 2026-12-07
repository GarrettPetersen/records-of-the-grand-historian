import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {assertDossierPrimaryWitness,DossierWitnessError} from './scripts/lib/people-identity-dossiers.mjs';
import {loadProperNounMatcher} from './scripts/lib/people-candidates.mjs';
import {pinnedIdentityChapterContext} from './scripts/lib/people-pinned-identity-source.mjs';
import {localNameKeys} from './scripts/lib/people-resolution.mjs';
import {validateCompactPeopleExtraction} from './scripts/validate-people-extraction.mjs';
import {peopleForExtraction} from './scripts/lib/people-validated-chapter.mjs';

const base='d58a7a6610ce337577ee73b234c407c84efeeb18';
const ctx=pinnedIdentityChapterContext(process.cwd(),base);
const chapter=ctx.load('jiuwudaishi','143',{properNounMatcher:loadProperNounMatcher()});
const units=new Map(chapter.packet.units.map(r=>[`jiuwudaishi:143:${r.id}`,r.zh]));
const cases=[
 ['p056','s0183','高祖、太宗與其後'],['p057','s0183','高祖、太宗與其後'],
 ['p058','s0184','莊宗明宗二後'],['p059','s0184','莊宗明宗二後']
].map(([id,unitId,quote])=>({localId:'jiuwudaishi:143:'+id,book:'jiuwudaishi',chapter:'143',unitId,quote}));
function check(w,people,primary=units){
 try{assertDossierPrimaryWitness(w,people.get(w.localId),primary,localNameKeys,new Map(),people);return true;}
 catch(e){if(!(e instanceof DossierWitnessError))throw e;return false;}
}
assert(cases.every(w=>!check(w,chapter.localPeople)));
const candidate=structuredClone(chapter.raw);
const edits=[];
for(const w of cases){
 const index=candidate.people.findIndex(r=>r[0]===w.localId.split(':').at(-1));
 const p=candidate.people[index];
 assert(!candidate.surfaces.some(r=>r[0]===p[0])&&p[4].x&&p[5].length===1);
 const prior=[p[1],p[5]];
 const name=p[5][0][0];
 assert(name.zh.includes('…'));
 const {zh,...english}=name;
 p[1]=[p[1][0],null,null];
 p[5]=[[english,'strongly-inferred',p[5][0][2]]];
 edits.push({index,before:prior,after:[p[1],p[5]]});
}
const {normalized}=validateCompactPeopleExtraction(candidate,chapter.packet,{strictAliasDispositions:true});
const people=peopleForExtraction(normalized);
assert(cases.every(w=>check(w,people)));
const [first,,last]=cases;
const duplicate=(origin,fn)=>{
 const map=structuredClone(people);
 fn(map,map.get(origin.localId));
 return map;
};
const negative=[
 ['bare collective',{...first,quote:'與其後'},people],
 ['wrong source location',{...first,unitId:'s0176'},people],
 ['invented named quote',{...first,quote:'太穆皇后竇氏'},people],
 ['second ruler unbound',first,duplicate(first,map=>map.delete('jiuwudaishi:143:p004'))],
 ['second wife absent',first,duplicate(first,map=>map.delete('jiuwudaishi:143:p057'))],
 ['two women tied to same husband',first,duplicate(first,map=>{
  map.get('jiuwudaishi:143:p057').claims.find(r=>r.predicate==='family-relationship').value.personId='jiuwudaishi:143:p003';
 })],
 ['shared phrase given to an unrelated wife',{...last,localId:first.localId},people],
 ['wrong role',last,duplicate(last,(_map,p)=>p.claims.find(r=>r.predicate==='family-relationship').value.subjectRole='daughter')],
 ['ambiguous second spouse record',first,duplicate(first,map=>{
  const p=structuredClone(map.get('jiuwudaishi:143:p056'));
  p.localId='jiuwudaishi:143:p999';
  for(const c of p.claims)c.subject=p.localId;
  map.set(p.localId,p);
 })],
];
for(const [label,w,map] of negative) assert.equal(check(w,map),false,label);
const result={base,scope:'jiuwudaishi/143',inputHashes:ctx.inputs('jiuwudaishi','143'),strictExtractionPassed:true,
 verifiedOwnedGroupWitnesses:cases,changes:edits,negativeCasesRepelled:negative.map(x=>x[0]),
 sourceSpansAdded:0,canonicalMergesGranted:false,approvalGranted:false};
fs.writeFileSync(path.join(process.env.TMPDIR,'jiuwudaishi143-empress-witness-prototype.json'),JSON.stringify(result,null,2)+'\n');
console.log(JSON.stringify({positiveCases:cases.length,negativeCases:negative.length}));
