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
const {buildDateAuditPacketFromData,dateAuditDiagnostics,validateDateAuditReport}=await local('scripts/lib/people-date-audit.mjs');
const book='beiqishu',chapter='003',rev='9154c01bc1e312cbdddbc76f715afea4eab5de48';
const get=path=>JSON.parse(execFileSync('git',['show',rev+':'+path]));
const before=get('data/beiqishu/003.json'),original=get('data/people/extractions/beiqishu/003.json');
const oldPacket=buildDateAuditPacketFromData(book,chapter,before,original);
validateDateAuditReport(get('data/people/date-audits/beiqishu/003.json'),oldPacket);
const units=new Map(contentUnits(before).map(row=>[row.id,row]));
const proposals=[
 {unitId:'s0017',field:'literal',from:'Cui Xuan',to:'Cui Xian',reason:'崔暹 is Cui Xian, as in the idiomatic translation and the existing Chinese-linked mention.'},
 ...['idiomatic','literal'].map(field=>({unitId:'s0126',field,from:'When Han perished Zhang Liang rose in zeal; before the Qin emperor Lu Zhong felt shame.',to:'When the state of Han fell, Zhang Liang rose in resolve. Lu Lian was ashamed at the thought of recognizing Qin as emperor.',reason:'魯連 is the shortened name of 魯仲連, Lu Zhonglian. 秦帝 refers to acknowledging Qin as emperor, as the parallel account in Shiji 083 explicitly explains.'}))
];
const repairs=proposals.map(({unitId,field,from,to,reason},i)=>{
  const unit=units.get(unitId);
  const old=unit[field==='literal'?'literal':'en'];
  assert.equal(old.split(from).length,2);
  return {book,chapter,unitId,id:'preview-'+i,unit,field,before:old,after:old.replace(from,to),reason,status:'proposed'};
});
const source=applyTranslationRepairs(before,repairs).chapter;
const candidate=structuredClone(original);
const cui=candidate.people.find(row=>row[0]==='p008');
assert.equal(cui[1][0],'Cui Xuan');cui[1][0]='Cui Xian';
const lu=candidate.people.find(row=>row[0]==='p035');
assert.equal(lu[1][0],'Lu Zhong');lu[1][0]='Lu Lian';
const alias=lu[5].find(([name])=>name.en==='Lu Zhong');alias[0].en='Lu Lian';
const surface=candidate.surfaces.find(row=>row[0]==='p035'&&row[3]==='Lu Zhong');surface[3]='Lu Lian';
const events=[
 ['p033',125,'The Eastern Wei emperor recites Xie Lingyun’s poem; the passage does not date the poet’s life or the composition.'],
 ['p034',126,'Xie Lingyun’s poem recalls Zifang’s resolve when the state of Han fell, without supplying a date in this chapter.'],
 ['p035',127,'Xie Lingyun’s poem recalls Lu Lian’s opposition to recognizing Qin as emperor, without supplying a date in this chapter.'],
];
for(const [id,index,event] of events){
  const row=candidate.claims[index-1];
  assert.deepEqual([row[0],row[1],row[4]],[id,'attestation',['s0126']]);
  assert.equal(candidate.claims.filter(x=>x[0]===id).length,1);
  row[2]={event,undatedSourceAttestation:true};row[3]='explicit';
  candidate.people.find(row=>row[0]===id)[4].a=[];
}
const properNounMatcher=loadProperNounMatcher();
const packetFor=chapterData=>buildPeopleExtractionPacket(book,chapter,{chapterData,properNounMatcher});
const packet=packetFor(source);
candidate.input=buildCompactInput(packet);
const priorIds=new Set(packetFor(before).preflight.candidates.map(({id})=>id));
const nextIds=new Set(packet.preflight.candidates.map(({id})=>id));
const removed=[...priorIds].filter(id=>!nextIds.has(id));
const added=[...nextIds].filter(id=>!priorIds.has(id));
const unbound=candidate.candidateDispositions.flatMap(row=>row[2]).filter(([id])=>removed.some(full=>full.endsWith(':'+id)));
console.log(JSON.stringify({removed,added,staleDispositions:unbound}));
assert.deepEqual(unbound,[]);
const valid=validateCompactPeopleExtraction(candidate,packet,{strictAliasDispositions:true});
const likelyLink=valid.normalized.mentions.find(m=>m.candidateRefs.some(id=>added.includes(id)));
assert(likelyLink?.person.endsWith(':p035'));
const datePacket=buildDateAuditPacketFromData(book,chapter,source,candidate);
const errors=dateAuditDiagnostics(datePacket);
const oldById=new Map(oldPacket.items.map(entry=>[entry.id,entry]));
const changedItems=datePacket.items.filter(row=>JSON.stringify(oldById.get(row.id))!==JSON.stringify(row)).map(row=>row.id);
console.log(JSON.stringify({baseline:{sourceHash:oldPacket.sourceHash,extractionHash:oldPacket.extractionHash},candidate:{sourceHash:datePacket.sourceHash,extractionHash:datePacket.extractionHash},repairs:repairs.map(({unitId,field,before,after,reason})=>({book,chapter,unitId,field,before,after,reason})),itemCount:datePacket.items.length,changedItems,changedRows:events.map(([id,n])=>({claimId:'claim-'+n,before:original.claims[n-1],after:candidate.claims[n-1],beforeHints:original.people.find(row=>row[0]===id)[4].a})),mentions:valid.normalized.mentions.length,errors,approved:false}));
