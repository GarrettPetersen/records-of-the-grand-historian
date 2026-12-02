import assert from 'node:assert/strict';
import fs from 'node:fs';
import {createHash} from 'node:crypto';
import {load} from 'cheerio';

const origin='https://24histories.com',route='/jiuwudaishi/062',statusRoute='/data/people/site-status.json';
const selector='a[data-person-id],a[data-nested-person-id]';
const sha=bytes=>createHash('sha256').update(bytes).digest('hex');
const profileRoute=slug=>'/people/'+slug+'.html';
const canonical=(document,path)=>assert.equal(document('link[rel="canonical"]').attr('href'),origin+path);
const text=(document,node,lang)=>lang==='zh'?document(node).text().replace(/\s/gu,''):document(node).text();
function linkRow(document,node,anchor){
 const id=document(node).attr('data-person-id'),nested=document(node).attr('data-nested-person-id');
 assert(Boolean(id)!==Boolean(nested));
 assert.match(anchor??'',/^(en|zh)-s\d+$/u);
 return {anchor,id:id??nested,nested:Boolean(nested),label:text(document,node,anchor.slice(0,2))};
}
const expectedRows=(marks,byId)=>marks.flatMap(({unitId,language,html})=>{
 const d=load(html);
 const wang='per_CADBG3V10JZ8ZAB1CMQ1';
 for(const unit of ['s0019','s0020','s0052','s0053']){
  for(const [lang,label] of [['en','Wang Qianyu'],['zh','王虔裕']]){
   const anchors=d('#'+lang+'-'+unit+' a[data-person-id="'+wang+'"]');
   assert.equal(anchors.length,1);
   assert.equal(text(d,anchors[0],lang),label);
  }
 }
 const qian='per_56WGYTJ4JW9FDC5HVQQ2';
 const retained=d('#zh-s0054 a[data-person-id="'+qian+'"]');
 assert.equal(retained.length,1);
 assert.equal(text(d,retained[0],'zh'),'遷');
 d(retained[0]).prepend('【checked】');
 assert(d('#zh-s0054').text().replace(/\s/gu,'').includes('以【checked】遷'));
 d(retained[0]).text('遷');
 return d(selector).toArray().map(node=>{
  const row=linkRow(d,node,language+'-'+unitId);
  assert(byId.has(row.id));
  assert.equal(d(node).attr('href'),'glossary-001.xhtml#person-'+row.id);
  return row;
 });
});
function chapterLinks(bytes,profiles){
 const d=load(bytes.toString('utf8')); canonical(d,route);
 assert(d('#en-s0064').text().includes('claiming that none of Sun Wu, Wu Qi, Han Xin, or Bai Qi could match him.'));
 assert(d('#en-s0026').text().includes('Cheng Lin returned to take control of Luzhou. The troops were furious, and Fangli led soldiers to attack and behead him.'));
 return d(selector).toArray().map(node=>{
  const row=linkRow(d,node,d(node).closest('[id^="zh-"],[id^="en-"]').attr('id'));
  const slug=profiles.get(row.id);
  assert(slug,'Unqualified person '+row.id);
  assert.equal(new URL(d(node).attr('href'),origin+route).href,origin+profileRoute(slug));
  return row;
 });
}
function backlinks(bytes,slug,rows){
 const d=load(bytes.toString('utf8')),p=profileRoute(slug);
 canonical(d,p);
 assert(!/noindex/u.test(d('meta[name="robots"]').attr('content')??''));
 const found=new Set(d('a.person-reference-en,a.person-reference-zh').toArray().map(link=>{
  const dest=new URL(d(link).attr('href'),origin+p);
  return dest.origin===origin&&[route,route+'.html'].includes(dest.pathname)?dest.hash.slice(1):null;
 }).filter(Boolean));
 const wanted=new Set((rows??[]).map(row=>row.anchor));
 for(const anchor of wanted)assert(found.has(anchor),'Missing reciprocal mention '+slug+' '+anchor);
 return wanted.size;
}
const sameLinks=(expected,actual)=>assert.deepEqual(
 actual.map(row=>JSON.stringify(row)).sort(),expected.map(row=>JSON.stringify(row)).sort(),'Exact archive link appearances differ from the protected source proof');
async function network(path){
 const r=await fetch(origin+path,{redirect:'error',signal:AbortSignal.timeout(25000),cache:'no-cache'});
 assert(r.ok,'HTTP '+r.status+' for '+path);
 return Buffer.from(await r.arrayBuffer());
}
function checkedStatus(bytes,audit){
 assert.equal(sha(bytes),audit.siteStatusSha256);
 const status=JSON.parse(bytes);
 assert.equal(status.certificate.projection,audit.projection);
 assert.deepEqual(status.certificate.gates.filter(g=>g.book==='jiuwudaishi'&&g.chapter==='062'),[audit.gate]);
 return status;
}
const [mode,auditFile,input]=process.argv.slice(2);
const read=f=>JSON.parse(fs.readFileSync(f));
const audit=read(auditFile);
if(mode==='archive'){
 const profiles=read(input+'/profiles.json'),byId=new Map(profiles.map(row=>[row.id,row.slug]));
 assert.equal(byId.size,92);
 const chapter=fs.readFileSync(input+'/chapter.html');
 assert.equal(sha(chapter),audit.chapterHtmlSha256);
 const actual=chapterLinks(chapter,byId);
 sameLinks(expectedRows(read(input+'/marks.json'),byId),actual);
 const appearances=Object.fromEntries(Map.groupBy(actual,row=>row.id));
 let reciprocal=0;
 for(const [id,slug] of byId) {
  const bytes=fs.readFileSync(input+'/'+slug+'.html');
  assert.equal(sha(bytes),audit.profileHtmlSha256[slug]);
  reciprocal+=backlinks(bytes,slug,appearances[id]);
 }
 console.log(JSON.stringify({scope:'jiuwudaishi/062',revision:audit.revision,projection:audit.projection,
  chapterSha256:audit.chapterHtmlSha256,links:actual.length,backlinks:reciprocal,profiles:byId.size,
  profileIdsBySlug:Object.fromEntries([...byId].map(([id,slug])=>[slug,id]))}));
}else if(mode==='live'){
 const verified=read(input),byId=new Map(Object.entries(verified.profileIdsBySlug).map(([slug,id])=>[id,slug]));
 assert.equal(verified.revision,audit.revision); assert.equal(verified.chapterSha256,audit.chapterHtmlSha256);
 assert.equal(verified.profiles,92);
 const redirect=await fetch(origin+profileRoute(audit.redirect.from),{redirect:'manual',signal:AbortSignal.timeout(25000)});
 assert.equal(redirect.status,301);
 assert.equal(new URL(redirect.headers.get('location'),origin).href,origin+profileRoute(audit.redirect.to));
 const [statusBytes,chapter,sitemap,searchIndex]=await Promise.all([statusRoute,route,'/sitemap.xml','/data/people/search/index.json'].map(network));
 const status=checkedStatus(statusBytes,audit);
 assert.equal(sha(chapter),audit.chapterHtmlSha256);
 const actual=chapterLinks(chapter,byId);
 assert.equal(actual.length,verified.links);
 const routes=[...sitemap.toString('utf8').matchAll(/<loc>(https:\/\/24histories\.com\/people\/[a-z0-9-]+\.html)<\/loc>/gu)].map(x=>x[1]).sort();
 assert.equal(routes.length,audit.profileRoutes);
 assert.equal(sha(JSON.stringify(routes)),audit.routeSetSha256);
 const index=JSON.parse(searchIndex);
 assert.equal(index.generatedAt,status.generatedAt,'People search belongs to another build');
 const needs=new Set(byId.values()),sitemapRoutes=new Set(routes);
 for(const {file} of index.parts) {
  assert.match(file,/^[a-z0-9_-]+\.json$/u);
  const {entries}=JSON.parse(await network('/data/people/search/'+file));
  for(const entry of entries)needs.delete(entry.slug);
  if(!needs.size)break;
 }
 assert.equal(needs.size,0,'Missing scoped search profiles');
 const appearances=Map.groupBy(actual,row=>row.id),tasks=[...byId];
 let reciprocal=0,profiles=0;
 await Promise.all(Array.from({length:8},async()=>{
  while(tasks.length){
   const [id,slug]=tasks.pop();
   assert(sitemapRoutes.has(origin+profileRoute(slug)));
   const bytes=await network(profileRoute(slug));
   assert.equal(sha(bytes),audit.profileHtmlSha256[slug],slug);
   reciprocal+=backlinks(bytes,slug,appearances.get(id));
   profiles++;
  }
 }));
 assert.equal(profiles,verified.profiles);
 assert.equal(reciprocal,verified.backlinks);
 assert.equal(sha(await network(statusRoute)),audit.siteStatusSha256);
 console.log(JSON.stringify({scope:'jiuwudaishi/062',revision:audit.revision,projection:audit.projection,links:actual.length,
  backlinks:reciprocal,profiles,searchEntries:profiles,sitemapEntries:profiles,siteStatusSha256:audit.siteStatusSha256,
  chapterHtmlSha256:audit.chapterHtmlSha256,nonemptyChapters:audit.nonemptyChapters,zeroPersonReviews:audit.zeroPersonReviews,
  totalProfiles:routes.length,verifiedRedirect:audit.redirect,checkedAt:new Date().toISOString()}));
}else throw Error('Expected archive or live verification mode');
