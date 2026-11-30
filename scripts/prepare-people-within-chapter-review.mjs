import { execFileSync } from 'node:child_process';
import { parseArgs } from 'node:util';
import { contentUnits, REPO_ROOT, sha256 } from './lib/people-content.mjs';
import { peopleDigest } from './lib/people-identity-seal.mjs';

const {values:{book,chapter,revision}}=parseArgs({options:{
  book:{type:'string'}, chapter:{type:'string'}, revision:{type:'string'},
}});
if (!/^[a-z0-9_-]+$/u.test(book??'') || !/^\d{3}$/u.test(chapter??'') ||
    !/^[a-f0-9]{40}$/u.test(revision??'')) {
  throw new Error('Supply --book BOOK --chapter NNN --revision FULL_COMMIT_SHA');
}
const read=relative=>JSON.parse(execFileSync('git',['show',revision+':'+relative],{
  encoding:'utf8',cwd:REPO_ROOT,maxBuffer:16*1024*1024,timeout:15000,
}));
const scope=book+'/'+chapter+'.json';
const source=read('data/'+scope);
const extraction=read('data/people/extractions/'+scope);
if (extraction.book!==book || extraction.chapter!==chapter || ![1,2].includes(extraction.schemaVersion)) {
  throw new Error('Extraction scope or schema does not match the requested chapter');
}
const units=contentUnits(source);
const byId=new Map(units.map((unit,index)=>[unit.id,{unit,index}]));
if (byId.size!==units.length) throw new Error('Duplicate source unit IDs');
const compact=extraction.schemaVersion===2;
const local=id=>id.split(':').at(-1);
const people=compact ? extraction.people.map(row=>({id:row[0],zh:row[1][1],en:row[1][0]})) :
  extraction.people.map(row=>({id:local(row.localId),zh:row.preferredNameSuggestion?.zh,en:row.preferredNameSuggestion?.en}));
const mentions=compact ? extraction.surfaces.flatMap(row=>row[4].map(mention=>[row[0],mention[0]])) :
  extraction.mentions.map(row=>[local(row.person),local(row.unit.id)]);
const byPerson=Map.groupBy(mentions,entry=>entry[0]);
const chunks=extraction.run?.chunks??[];
const names=Map.groupBy(people.filter(person=>person.zh?.trim()),person=>person.zh.trim().normalize('NFC'));
const evidenceUnits=new Set();
const groups=[];
for (const [name,records] of names) {
  if (records.length<2) continue;
  const members=records.map(person=>{
    const mentionIds=[...new Set((byPerson.get(person.id)??[]).map(row=>row[1]))];
    for (const id of mentionIds) if (!byId.has(id)) throw new Error('Unknown source unit '+id);
    mentionIds.sort((a,b)=>byId.get(a).index-byId.get(b).index);
    const samples=[...new Set([...mentionIds.slice(0,2),...mentionIds.slice(-1)])];
    for (const id of samples) evidenceUnits.add(id);
    const recordedChunks=[...new Set(mentionIds.map(id=>{
      const {index}=byId.get(id);
      return chunks.find(chunk=>index>=chunk.startOrder&&index<chunk.endOrderExclusive)?.chunkId;
    }).filter(Boolean))];
    return {...person,mentionIds,samples,recordedChunks};
  });
  groups.push({name,members});
}
console.log(JSON.stringify({
  schemaVersion:1,kind:'within-chapter-identity-triage',scope:{book,chapter},revision,
  sourceHash:peopleDigest(source),extractionHash:peopleDigest(extraction),sourceUnitCount:units.length,
  groups,sources:units.filter(unit=>evidenceUnits.has(unit.id)).map(({id,zh,literal,en})=>({
    id,zh,literal,idiomatic:en,sourceHash:sha256(zh),
  })),
  instruction:'Use the exact source to check actual recurrence and genuine namesakes. Same spelling, title, or recorded chunk does not decide identity. Read the full chapter, preserve reviewed uncertainty, and route approved membership changes through native validation.',
},null,2));
