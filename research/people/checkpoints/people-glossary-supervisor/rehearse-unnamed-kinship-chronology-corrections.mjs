import {execFileSync} from 'node:child_process';
import {writeFileSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {createHash} from 'node:crypto';
import {buildPeopleExtractionPacket} from './scripts/build-people-extraction-packet.mjs';
import {loadProperNounMatcher} from './scripts/lib/people-candidates.mjs';
import {validateCompactPeopleExtraction} from './scripts/validate-people-extraction.mjs';
import {peopleForExtraction} from './scripts/lib/people-validated-chapter.mjs';
import {assertDossierPrimaryWitness,DossierWitnessError} from './scripts/lib/people-identity-dossiers.mjs';
import {localNameKeys} from './scripts/lib/people-resolution.mjs';
import {buildDateAuditPacket} from './scripts/lib/people-date-audit.mjs';
const revision='2e7469a6eca340ec4c7ec2d95f17041a44bf56ea';
const sha=value=>'sha256:'+createHash('sha256').update(value).digest('hex');
const pinned=path=>execFileSync('git',['show',`${revision}:${path}`],{timeout:10000,maxBuffer:3*1024*1024});
const matcher=loadProperNounMatcher();
const cases=[
 {scope:'liaoshi/101',person:'p008',attestationIndex:57,sourceUnit:'s0006',falseHint:'AD 1063',
  quote:'伯父留哥',event:'The biography calls Liuge Xiao Taosuwo’s paternal uncle, implying an unnamed father whose chronology is unspecified.',
  reason:'The 1063 rebellion and the journey to court belong to Liuge. The family group is unnamed and does not date the inferred brother.'},
 {scope:'beiqishu/036',person:'p032',attestationIndex:205,sourceUnit:'s0101',falseHint:'AD 550-559',
  quote:'事寡嫂甚謹，養孤子恕',event:'Xing Shao’s care for his widowed sister-in-law implies an unnamed deceased elder brother whose chronology is unspecified.',
  reason:'The passage concerns Xing Shao and the widow. The funeral passage in s0078 concerns Emperor Wenxuan and does not date Xing Shao’s brother.'},
];
const rows=[];
for(const item of cases){
  const {scope,person,attestationIndex,sourceUnit,falseHint,quote,event,reason}=item;
  const [book,chapter]=scope.split('/');
  const extractionPath=`data/people/extractions/${scope}.json`;
  const datePath=`data/people/date-audits/${scope}.json`;
  const sourcePath=`data/${scope}.json`;
  const raw=pinned(extractionPath), source=pinned(sourcePath), dates=pinned(datePath);
  const before=JSON.parse(raw), candidate=structuredClone(before);
  const personIndex=candidate.people.findIndex(row=>row[0]===person);
  if(personIndex<0)throw Error(`Missing person ${person}`);
  const claim=candidate.claims[attestationIndex];
  if(claim[0]!==person||claim[1]!=='attestation'||!claim[4].includes(sourceUnit))throw Error('Unexpected attestation');
  const changed=[];
  function apply(pointer,before,after,update){changed.push({pointer,expectedBefore:structuredClone(before),proposedAfter:structuredClone(after)});update();}
  const hints=candidate.people[personIndex][4].a;
  if(!hints.includes(falseHint))throw Error('Expected unsupported active hint absent');
  const kept=hints.filter(h=>h!==falseHint);
  apply(`/people/${personIndex}/4/a`,hints,kept,()=>{candidate.people[personIndex][4].a=kept;});
  const after={undatedSourceAttestation:true,event};
  apply(`/claims/${attestationIndex}/2`,claim[2],after,()=>{claim[2]=after;});
  if(scope==='beiqishu/036'){
    const correctUnits=[sourceUnit];
    if(!claim[4].includes('s0078'))throw Error('Expected unrelated funeral citation absent');
    apply(`/claims/${attestationIndex}/4`,claim[4],correctUnits,()=>{claim[4]=correctUnits;});
  }else{
    const relation=candidate.claims[54];
    if(relation[0]!==person||relation[1]!=='family-relationship'||relation[2].personId!=='p001'||relation[2].line!==undefined)throw Error('Expected prior father relation changed');
    apply('/claims/54/2',{...relation[2]},{...relation[2],line:'paternal'},()=>{relation[2].line='paternal';});
    const brother=candidate.claims[55];
    if(brother[0]!==person||brother[2].personId!=='p009'||brother[2].relation!=='sibling-of'||brother[2].subjectRelativeAge!=='uncertain')throw Error('Expected prior sibling relation changed');
    apply('/claims/55/2/subjectRelativeAge',brother[2].subjectRelativeAge,'younger',()=>{brother[2].subjectRelativeAge='younger';});
  }
  const packet=buildPeopleExtractionPacket(book,chapter,{chapterData:JSON.parse(source),chapterFile:resolve(sourcePath),properNounMatcher:matcher});
  const validation=validateCompactPeopleExtraction(candidate,packet,{strictAliasDispositions:true});
  const parsed=peopleForExtraction(validation.normalized);
  const localId=`${book}:${chapter}:${person}`;
  const units=new Map(packet.units.map(u=>[`${book}:${chapter}:${u.id}`,u.zh]));
  let witnessPassed=false,witnessIssue=null;
  try{assertDossierPrimaryWitness({localId,book,chapter,unitId:sourceUnit,quote},parsed.get(localId),units,localNameKeys,new Map(),parsed,new Map()); witnessPassed=true;}
  catch(error){if(!(error instanceof DossierWitnessError))throw error; witnessIssue=error.message;}
  const oldDate=buildDateAuditPacket(book,chapter,{extraction:before});
  const newDate=buildDateAuditPacket(book,chapter,{extraction:candidate});
  const previousItems=new Map(oldDate.items.map(row=>[row.id,row]));
  const changedDateItems=newDate.items.filter(row=>JSON.stringify(row)!==JSON.stringify(previousItems.get(row.id))).map(row=>row.id);
  if(oldDate.sourceHash!==newDate.sourceHash||oldDate.extractionHash===newDate.extractionHash)throw Error('Unexpected chronology boundary');
  rows.push({scope,localId,sourceUnit,quote,reason,sourceSha256:sha(source),previousExtractionSha256:sha(raw),previousDateAuditSha256:sha(dates),
             exactProposedChanges:changed,strictExtractionPassed:true,witnessPassed,witnessIssue,changedDateItems,
             independentReauditRequired:true,reviewerReapprovalGranted:false,canonicalFilesWritten:0});
}
const result={master:revision,results:rows};
writeFileSync(join(process.env.TMPDIR,'unnamed-kinship-chronology-rehearsal.json'),JSON.stringify(result,null,2)+'\n');
console.log(JSON.stringify(rows.map(({scope,changedDateItems,witnessPassed,witnessIssue})=>({scope,changedDateItems,witnessPassed,witnessIssue})),null,2));
