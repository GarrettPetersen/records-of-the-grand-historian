import {execFileSync} from 'node:child_process';
import assert from 'node:assert/strict';
import {pathToFileURL} from 'node:url';
const local=path=>import(pathToFileURL(process.cwd()+'/'+path));
const {contentUnits,sha256}=await local('scripts/lib/people-content.mjs');
const {applyTranslationRepairs}=await local('scripts/lib/people-translation-repairs.mjs');
const {buildCompactInput}=await local('scripts/lib/people-compact.mjs');
const {loadProperNounMatcher}=await local('scripts/lib/people-candidates.mjs');
const {buildPeopleExtractionPacket}=await local('scripts/build-people-extraction-packet.mjs');
const {validateCompactPeopleExtraction}=await local('scripts/validate-people-extraction.mjs');
const {prepareEnglishDateTransition,serializeEnglishDateTransition}=await local('scripts/prepare-people-english-date-transition.mjs');
const rev='4c9eed6ff85ad1e383bbdedcb2d5227325c48b42';
const get=(rev,path)=>execFileSync('git',['show',rev+':'+path]);
const beforeSource=JSON.parse(get(rev,'data/jiuwudaishi/122.json'));
const beforeExtraction=JSON.parse(get(rev,'data/people/extractions/jiuwudaishi/122.json'));
const beforeReportBytes=get(rev,'data/people/date-audits/jiuwudaishi/122.json');
const {supplementalRepairs:repairs}=JSON.parse(get('74c949c10640104635a90e7b3ff3bdcc9642cc0e','research/people/checkpoints/people-glossary-supervisor/liaoshi117-jiuwudaishi122-english-identity-repairs.json')).chapters.find(ch=>ch.scope==='jiuwudaishi/122');
const units=new Map(contentUnits(beforeSource).map(u=>[u.id,u]));
const source=applyTranslationRepairs(beforeSource,repairs.map((repair,index)=>({
  ...repair,id:'preview-'+index,status:'proposed',unit:units.get(repair.unitId)
}))).chapter;
const candidate=structuredClone(beforeExtraction);
const person=candidate.people.find(row=>row[0]==='p016');
assert.equal(person[1][0],'Yan');person[1][0]='Xian';
const alias=person[5].find(([value])=>value.en==='Yan' && value.zh==='諴');
assert.equal(alias[0].pinyin,'Xian');alias[0].en='Xian';
const surface=candidate.surfaces.find(row=>row[0]==='p016'&&row[1]==='personal-name'&&row[2]==='en'&&row[3]==='Yan');
assert(surface);surface[3]='Xian';
const book='jiuwudaishi',chapter='122';
const properNounMatcher=loadProperNounMatcher();
const build=chapterData=>buildPeopleExtractionPacket(book,chapter,{chapterData,properNounMatcher});
const packet=build(source), beforePacket=build(beforeSource);
candidate.input=buildCompactInput(packet);
const byId=p=>new Map(p.preflight.candidates.map(c=>[c.id.split(':').at(-1),c]));
const before=byId(beforePacket),after=byId(packet);
const removed=[...before].filter(([id])=>!after.has(id)),added=[...after].filter(([id])=>!before.has(id));
const invalid=candidate.candidateDispositions.flatMap(row=>row[2]).filter(([id])=>!after.has(id));
console.log(JSON.stringify({removed,added,invalid}));
if (process.argv.includes('--focused')) {
  for(const row of invalid){
    const item=before.get(row[0].split(':').at(-1));
    assert(item?.language==='en' && item.exact==='Yan');
    assert(repairs.some(repair=>repair.unitId===item.unit && repair.field==='idiomatic'));
  }
  assert.equal(invalid.length,3);
  const invalidIds=new Set(invalid.map(([id])=>id));
  candidate.candidateDispositions=candidate.candidateDispositions.map(([status,reason,entries])=>[status,reason,entries.filter(([id])=>!invalidIds.has(id))]);
}
try{
  const validation=validateCompactPeopleExtraction(candidate,packet,{strictAliasDispositions:true});
  const ids=new Set(added.map(([id])=>id));
  const linked=validation.normalized.mentions.flatMap(m=>m.candidateRefs.filter(id=>ids.has(id.split(':').at(-1))).map(id=>({id,person:m.person,unit:m.unit.id})));
  assert.equal(linked.length,3);
  assert(linked.every(m=>m.person.endsWith(':p016')));
  console.log(JSON.stringify({validated:true,mentions:validation.normalized.mentions.length,linked}));
}catch(e){ console.log(JSON.stringify({validated:false,errors:e.errors})); throw e; }
const result=prepareEnglishDateTransition({book,chapter,beforeSource,beforeExtraction,beforeReportBytes,source,candidate,repairs});
console.log(JSON.stringify({preflightHash:sha256(serializeEnglishDateTransition(result)),candidate:result.candidate,preserved:result.preserved,editedUnits:result.editedUnits.map(x=>x.id),checkItems:result.checkItemIds,checkPeople:result.checkPersonIds,nameChanges:result.nameChanges,needsIndependentReview:result.needsIndependentReview}));
