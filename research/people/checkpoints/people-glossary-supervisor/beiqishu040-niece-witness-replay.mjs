import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import {pinnedIdentityChapterContext} from './scripts/lib/people-pinned-identity-source.mjs';
import {loadProperNounMatcher} from './scripts/lib/people-candidates.mjs';
import {validateCompactPeopleExtraction} from './scripts/validate-people-extraction.mjs';
import {assertDossierPrimaryWitness,DossierWitnessError} from './scripts/lib/people-identity-dossiers.mjs';
import {peopleForExtraction} from './scripts/lib/people-validated-chapter.mjs';
import {localNameKeys} from './scripts/lib/people-resolution.mjs';

const base='d58a7a6610ce337577ee73b234c407c84efeeb18';
const ctx=pinnedIdentityChapterContext(process.cwd(),base);
const chapter=ctx.load('beiqishu','040',{properNounMatcher:loadProperNounMatcher()});
const sourceId='beiqishu:040:s0006';
const id='beiqishu:040:p005';
const unitText=chapter.packet.units.find(r=>r.id==='s0006').zh;
const unit=new Map([[sourceId,unitText]]);
const w={localId:id,book:'beiqishu',chapter:'040',unitId:'s0006',quote:'司馬子如執政，瑾取其外生皮氏女'};
const casePaths={p001:'beiqishu:040:p001',p003:'beiqishu:040:p003',p004:'beiqishu:040:p004',p005:id};
const candidate=structuredClone(chapter.raw);
const repair=JSON.parse(fs.readFileSync(path.join(process.env.TMPDIR,'beiqishu040-p005-undated-rehearsal.json'),'utf8'));
for(const row of repair.operations){
 const keys=row.pointer.split('/').slice(1);
 const target=keys.slice(0,-1).reduce((p,k)=>p[k],candidate);
 const field=keys.at(-1);
 assert.deepEqual(target[field],row.before);
 target[field]=row.after;
}
const {normalized}=validateCompactPeopleExtraction(candidate,chapter.packet,{strictAliasDispositions:true});
const people=peopleForExtraction(normalized);
function pass(witness,map,units=unit){
 try{assertDossierPrimaryWitness(witness,map.get(w.localId),units,localNameKeys,new Map(),map);return true;}
 catch(e){if(!(e instanceof DossierWitnessError))throw e;return false;}
}
assert(pass(w,people));
const mutate=fn=>{const m=structuredClone(people);fn(m);return m;};
const link=(map,key,val)=>map.get(casePaths[key]).claims.find(c=>c.predicate==='family-relationship'&&c.value.relation===val);
const negative=[
 ['bare relationship',{...w,quote:'外生'},people,unit],
 ['only bride clause',{...w,quote:'瑾取其外生皮氏女'},people,unit],
 ['no uncle',w,mutate(m=>m.delete(casePaths.p003)),unit],
 ['no groom',w,mutate(m=>m.delete(casePaths.p001)),unit],
 ['unbound pronoun subject',w,people,new Map([[sourceId,'前有所言，'+unitText]])],
 ['wrong mother',w,mutate(m=>link(m,'p004','kin-of').value.intermediaryPersonIds=[casePaths.p001]),unit],
 ['incorrect maternal line',w,mutate(m=>link(m,'p004','kin-of').value.line='paternal'),unit],
 ['negated descent',w,mutate(m=>link(m,'p005','parent-of').value.negated=true),unit],
 ['negated sibling edge',w,mutate(m=>link(m,'p005','sibling-of').value.negated=true),unit],
 ['the groom did not marry the niece',w,mutate(m=>link(m,'p001','spouse-of').value.negated=true),unit],
 ['direct Chinese name invented',w,mutate(m=>m.get(id).claims.find(c=>c.predicate==='name').value.zh='司馬氏'),unit],
];
for(const [label,witness,map,units] of negative)assert.equal(pass(witness,map,units),false,label);
const result={base,scope:'beiqishu/040',inputs:ctx.inputs('beiqishu','040'),witness:w,exactChinese:unitText,rejectedCases:negative.map(x=>x[0]),
    chronologyCorrectionAlsoStrictValid:true,nativePrimaryWitnessPassed:true,mentionsAdded:0,independentApprovalGranted:false};
fs.writeFileSync(path.join(process.env.TMPDIR,'beiqishu040-maternal-niece-native-witness-replay.json'),JSON.stringify(result,null,2)+'\n');
console.log(JSON.stringify({positive:true,negative:negative.length}));
