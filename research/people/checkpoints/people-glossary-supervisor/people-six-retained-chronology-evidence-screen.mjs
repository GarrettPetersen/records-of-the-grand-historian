import fs from 'node:fs';
import {execFileSync} from 'node:child_process';
import assert from 'node:assert/strict';
import {pathToFileURL} from 'node:url';
const revision='6d3f2a231e0d4277de4467123520e45ef7f67a3f';
const scripts=pathToFileURL(process.cwd()+'/scripts/').href;
const {dateAuditItems}=await import(scripts+'lib/people-date-audit.mjs');
const {buildPeopleExtractionPacket}=await import(scripts+'build-people-extraction-packet.mjs');
const {validateCompactPeopleExtraction}=await import(scripts+'validate-people-extraction.mjs');
const scopes=['houhanshu/031','liangshu/026','jiutangshu/104','jiuwudaishi/035','liangshu/012','liangshu/047'];
const json=file=>JSON.parse(execFileSync('git',['show',revision+':'+file]));
const norm=text=>text.normalize('NFKC').replace(/[\p{P}\p{Z}\s]/gu,'');
const dateTerm=/[元一二三四五六七八九十百廿卅]+年|[帝王]時/u;
const rows=[];
for(const scope of scopes) {
 const [book,chapter]=scope.split('/');
 const source=json('data/'+scope+'.json');
 const extraction=json('data/people/extractions/'+scope+'.json');
 const report=json('data/people/date-audits/'+scope+'.json');
 assert.equal(report.status,'audited');
 const packet=buildPeopleExtractionPacket(book,chapter,{chapterData:source});
 const native=validateCompactPeopleExtraction(extraction,packet,{strictAliasDispositions:true});
 const items=dateAuditItems(extraction).items;
 const checks=new Map(report.itemChecks.map(check=>[check.id,check]));
 const units=packet.units.map(u=>({id:u.id,zh:u.zh,text:norm(u.zh)}));
 const people=new Map(native.normalized.people.map(p=>[p.localId.split(':').at(-1),p]));
 const namesById=new Map();
 for(const c of native.normalized.claims) if(c.predicate==='name'&&typeof c.value?.zh==='string'&&[...norm(c.value.zh)].length>=2) {
  const id=c.subject.split(':').at(-1);
  const names=namesById.get(id)??new Set();
  names.add(norm(c.value.zh));namesById.set(id,names);
 }
 const leads=[];
 let dateExpressionsInspected=0;
 for(const item of items) {
  const term=item.value?.sourceDate?.text;
  if(typeof term!=='string'||!dateTerm.test(term))continue;
  const check=checks.get(item.id);
  if(check?.verdict!=='supported'||!check.evidence?.length)continue;
  dateExpressionsInspected++;
  if(check.evidence.some(e=>typeof e.quote==='string'&&norm(e.quote).includes(norm(term))))continue;
  if(check.evidence.some(e=>typeof e.quote==='string'&&dateTerm.test(e.quote)))continue;
  const matches=units.filter(u=>u.text.includes(norm(term)));
  if(!matches.length)continue;
  const names=namesById.get(item.personId)??new Set();
  const exactOwnerMatches=matches.filter(u=>[...names].some(n=>u.text.includes(n)));
  leads.push({item:item.id,term,person:item.personId,name:people.get(item.personId)?.preferredNameSuggestion?.en,
   reviewWitnesses:check.evidence,candidateSourceCount:matches.length,sourceMatches:matches.slice(0,4).map(({id,zh})=>({id,zh})),
   candidateSameUnitOwnerName:exactOwnerMatches.map(u=>u.id).slice(0,4)});
 }
 rows.push({scope,sourceUnits:packet.units.length,dateExpressionsInspected,leadCount:leads.length,
  leads:leads.sort((a,b)=>b.candidateSameUnitOwnerName.length-a.candidateSameUnitOwnerName.length)});
}
const record={observedAt:new Date().toISOString(),revision,rows,
 limitations:'A literal source screen only. A missing exact term in stored quotes can be supported by adjacent context or historical reference. Leads grant no date, quote, or person-attribution approval.'};
fs.writeFileSync(process.env.TMPDIR+'/people-six-retained-chronology-evidence-screen.json',JSON.stringify(record,null,2)+'\n');
console.log(JSON.stringify(rows.map(r=>({scope:r.scope,dateExpressionsInspected:r.dateExpressionsInspected,leadCount:r.leadCount,
 top:r.leads.slice(0,3).map(l=>({item:l.item,person:l.person,name:l.name,term:l.term,sourceMatches:l.sourceMatches.map(x=>x.id),sameUnit:l.candidateSameUnitOwnerName}))}))));
