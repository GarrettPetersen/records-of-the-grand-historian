import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {registerHooks} from 'node:module';
import {fileURLToPath,pathToFileURL} from 'node:url';

const revision='925a6add9d068566d50138c38889404c3ee354f2';
const historicalHead='ca8b5b30705cdf2ddd2999160ea4dbf4add2176b';
const root=process.cwd(), scope='jinshu/083';
const files=['data/'+scope+'.json','data/people/extractions/'+scope+'.json','data/people/date-audits/'+scope+'.json'];
const read=(ref,file)=>execFileSync('git',['show',ref+':'+file],{maxBuffer:24*1024*1024});
const json=(ref,file)=>JSON.parse(read(ref,file));
const hash=value=>'sha256:'+createHash('sha256').update(value).digest('hex');
const cache=new Map();
registerHooks({load(url,ctx,next){
  if(url.startsWith('file:')){
    const name=path.relative(root,fileURLToPath(url));
    if(/^((scripts|functions)\/.*|[^/]+)\.(mjs|js)$/.test(name)){
      if(!cache.has(name)) cache.set(name,read(revision,name));
      return {format:'module',source:cache.get(name),shortCircuit:true};
    }
  }
  return next(url,ctx);
}});
const moduleAt=file=>import(pathToFileURL(path.join(root,file)));
const {contentUnits}=await moduleAt('scripts/lib/people-content.mjs');
const {dateAuditItems}=await moduleAt('scripts/lib/people-date-audit.mjs');
const {pinnedIdentityChapterContext}=await moduleAt('scripts/lib/people-pinned-identity-source.mjs');
const context=pinnedIdentityChapterContext(root,revision);
assert.equal(context.dates('jinshu','083').status,'audited');
const inputSeals=context.inputs('jinshu','083');
const indexRoot='data/people/generated/chapter-owners/';
const prior=JSON.parse(fs.readFileSync(indexRoot+'supervisor-jinshu083-hint-evidence-pages-20261202.json'));
for (const ref of [historicalHead,prior.revision]) assert.ok(files.every(file=>read(revision,file).equals(read(ref,file))));
const live=JSON.parse(execFileSync('curl',['-fsS','https://24histories.com/data/people/site-status.json'],{maxBuffer:8*1024*1024}));
const gate=live.certificate.gates.find(row=>row.book==='jinshu'&&row.chapter==='083');
for(const key of ['source','extraction','dateAudit']) assert.equal(prior.gate[key],gate[key]);
const [sourceData,extraction,report]=files.map(file=>json(revision,file));
const source=new Map(contentUnits(sourceData).map(unit=>[unit.id,unit.zh]));
const packet=dateAuditItems(extraction);
const checks=new Map(report.itemChecks.map(check=>[check.id,check]));
const items=new Map(packet.items.map(item=>[item.id,item]));
assert.equal(checks.size,items.size);
const historyPaths=execFileSync('git',['ls-tree','-r','--name-only',historicalHead,'--','data/people/date-audit-history/'+scope],{encoding:'utf8'}).trim().split('\n');
const history=historyPaths.map(file=>({file,report:json(historicalHead,file)}));
const outsideHeader=w=>w.unit!=='s0002'&&source.get(w.unit)?.includes(w.quote);
const rows=[], seen=new Set(), pages=[];
for(let i=1;i<=prior.artifacts.length;i++){
  const file='supervisor-jinshu083-hints-page-'+String(i).padStart(2,'0')+'-20261202.json';
  const bytes=fs.readFileSync(indexRoot+file);
  const page=JSON.parse(bytes);
  assert.equal(page.page,i);
  pages.push({file,sha256:hash(bytes),bytes:bytes.length});
  for(const group of page.groups) for(const row of group.rows){
    const item=items.get(row.id);
    assert.ok(item&&!seen.has(item.id),row.id);
    seen.add(item.id);
    assert.deepEqual(row.hints,item.value);
    assert.deepEqual(row.previousWitness,checks.get(row.id).evidence);
    for(const mention of row.mentions) assert.ok(source.get(mention.unit)?.includes(mention.text),row.id+' stale mention');
    const directUnits=[...new Set(row.mentions.map(m=>m.unit).filter(unit=>unit!=='s0002'))];
    const claimLeads=packet.items.filter(claim=>claim.id.startsWith('claim-')&&claim.personId===item.personId)
      .map(claim=>({id:claim.id,predicate:claim.predicate,check:checks.get(claim.id)}))
      .filter(({check})=>check.verdict==='supported'&&check.evidence.some(outsideHeader))
      .map(({id,predicate,check})=>({id,predicate,units:[...new Set(check.evidence.filter(outsideHeader).map(w=>w.unit))]}));
    const olderHintLeads=history.flatMap(({file,report:older})=>older.itemChecks
      .filter(check=>check.id===row.id&&check.verdict==='supported')
      .flatMap(check=>check.evidence.filter(outsideHeader)
        .map(w=>({file,unit:w.unit,quote:w.quote,historicalExtractionBinding:older.extractionHash}))));
    rows.push({id:row.id,personId:item.personId,page:i,directUnits,claimLeads,olderHintLeads});
  }
}
const active=packet.items.filter(item=>item.predicate==='active-date-hints'&&item.value.length);
assert.deepEqual(new Set(active.map(item=>item.id)),seen);
const headerOnly=report.itemChecks.filter(r=>r.id.startsWith('hints-')&&r.evidence.length===1&&r.evidence[0].unit==='s0002'&&r.evidence[0].quote==='顧和');
assert.equal(headerOnly.length,167);
assert.equal(source.get('s0002'),'顧和');
console.log(JSON.stringify({scope,revision,liveProjection:live.certificate.projection,inputSeals,
  historicalPR:5480,historicalHead,historicalPacketRevision:prior.revision,sameReviewedInputBytes:true,olderNativeReports:history.length,
  activeHints:active.length,blankHintChecks:headerOnly.length-active.length,existingIndexedPages:pages,
  activeWithIndexedMentionOutsideHeader:rows.filter(r=>r.directUnits.length).length,
  activeWithCurrentClaimEvidence:rows.filter(r=>r.claimLeads.length).length,
  activeWithOtherHistoricalHintWitness:rows.filter(r=>r.olderHintLeads.length).length,
  activeWithoutCurrentClaimEvidence:rows.filter(r=>!r.claimLeads.length).map(r=>r.id),
  grantsApproval:false,publicationChanged:false,
  interpretation:'The existing pages match the current extraction, report, live chapter gate and indexed Chinese mentions. Other dated claim evidence and older alternate quotes are leads for independent review. Preserve unaffected evidence only through native composition and revalidate affected dependencies if the extraction changes.',
  rows},null,2));
