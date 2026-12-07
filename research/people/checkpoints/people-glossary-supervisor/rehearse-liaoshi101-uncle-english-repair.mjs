import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {readFileSync,writeFileSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {buildPeopleExtractionPacket} from './scripts/build-people-extraction-packet.mjs';
import {loadProperNounMatcher} from './scripts/lib/people-candidates.mjs';
import {validateCompactPeopleExtraction} from './scripts/validate-people-extraction.mjs';
import {buildCompactInput} from './scripts/lib/people-compact.mjs';
import {contentUnits} from './scripts/lib/people-content.mjs';
import {peopleForExtraction} from './scripts/lib/people-validated-chapter.mjs';
import {assertDossierPrimaryWitness} from './scripts/lib/people-identity-dossiers.mjs';
import {localNameKeys} from './scripts/lib/people-resolution.mjs';
const temp=process.env.TMPDIR;
const previous=JSON.parse(readFileSync(join(temp,'unnamed-kinship-chronology-rehearsal.json')));
const ref=previous.master;
const get=path=>JSON.parse(execFileSync('git',['show',`${ref}:${path}`],{timeout:12000,maxBuffer:3*1024*1024}));
const sourceFile='data/liaoshi/101.json';
const source=get(sourceFile);
const extraction=get('data/people/extractions/liaoshi/101.json');
const sourceRow=source.content[1].sentences[4];
assert.equal(sourceRow.id,'s0006');
assert.equal(sourceRow.zh,'伯父留哥坐事免官，聞重元亂，挈家赴行在。');
const translation=sourceRow.translations.find(row=>row.lang==='en');
assert(translation);
const proposals=[
 {field:'idiomatic',before:"His uncle Liuge had been stripped of his post for an offense; when word came of Chongyuan's revolt, he took his household to the emperor's camp.",after:"His father's elder brother Liuge had been stripped of his post for an offense; when word came of Chongyuan's revolt, he took his household to the emperor's camp.",reason:'伯父 is the elder brother of the subject’s father. The English should give that kinship rather than the generic uncle.'},
 {field:'literal',before:"His uncle Liuge was dismissed from office on account of an offense; hearing of Chongyuan's rebellion, he took his family to join the imperial procession.",after:"His father's elder brother Liuge was dismissed from office on account of an offense. Hearing of Chongyuan's rebellion, he took his household to the emperor's temporary residence.",reason:'伯父 identifies the father’s elder brother. 行在 identifies the place where the emperor was staying, rather than the procession itself.'},
];
for(const {field,before,after} of proposals){assert.equal(translation[field],before);translation[field]=after;}
const namedOccurrences=contentUnits(source).filter(row=>row.zh.includes('留哥')||row.en?.includes('Liuge')||row.literal?.includes('Liuge'));
assert.deepEqual(namedOccurrences.map(row=>row.id),['s0006']);
const adjusted=previous.results.find(row=>row.scope==='liaoshi/101');
for(const {pointer,expectedBefore,proposedAfter} of adjusted.exactProposedChanges){
  const keys=pointer.split('/').slice(1);
  const field=keys.pop();
  const parent=keys.reduce((obj,key)=>obj[key],extraction);
  assert.deepEqual(parent[field],expectedBefore);
  parent[field]=proposedAfter;
}
const englishSurface=extraction.surfaces[18];
assert.deepEqual(englishSurface,['p009','kinship-reference','en','His uncle Liuge',[['s0006',[0]]]]);
const surfaceEdit={pointer:'/surfaces/18/3',person:'p009',unitId:'s0006',before:englishSurface[3],after:"His father's elder brother Liuge"};
englishSurface[3]=surfaceEdit.after;
const packet=buildPeopleExtractionPacket('liaoshi','101',{chapterData:source,chapterFile:resolve(sourceFile),properNounMatcher:loadProperNounMatcher()});
extraction.input=buildCompactInput(packet);
let strictExtractionPassed=false,combinedPrimaryWitnessPassed=false,validationIssues=[];
try{
  const validated=validateCompactPeopleExtraction(extraction,packet,{strictAliasDispositions:true});
  strictExtractionPassed=true;
  const people=peopleForExtraction(validated.normalized);
  const localId='liaoshi:101:p008';
  const units=new Map(packet.units.map(u=>['liaoshi:101:'+u.id,u.zh]));
  assertDossierPrimaryWitness({localId,book:'liaoshi',chapter:'101',unitId:'s0006',quote:'伯父留哥'},people.get(localId),units,localNameKeys,new Map(),people,new Map());
  combinedPrimaryWitnessPassed=true;
}
catch(error){validationIssues=error.errors??[error.message];}
const result={master:ref,sourceFile,sourceChinese:sourceRow.zh,proposals:proposals.map(row=>({book:'liaoshi',chapter:'101',unitId:'s0006',...row})),
  matchedEnglishPersonSurfacePatch:surfaceEdit,onlyLiugeOccurrenceInChapter:true,strictExtractionPassed,combinedPrimaryWitnessPassed,validationIssues,independentEditorialReviewRequired:true,published:false};
writeFileSync(join(temp,'liaoshi101-uncle-english-repair-rehearsal.json'),JSON.stringify(result,null,2)+'\n');
console.log(JSON.stringify({strictExtractionPassed,combinedPrimaryWitnessPassed,validationIssues},null,2));
