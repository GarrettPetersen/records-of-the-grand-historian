import assert from 'node:assert/strict';
import fs from 'node:fs';
import {createHash} from 'node:crypto';
import {load} from 'cheerio';

const [indexFile, root, scope]=process.argv.slice(2);
assert(['beiqishu-048','shiji-051'].includes(scope));
const origin='https://24histories.com',route='/'+scope.replace('-','/');
const selector='a[data-person-id],a[data-nested-person-id]';
const sha=bytes=>createHash('sha256').update(bytes).digest('hex');
const profileRoute=slug=>'/people/'+slug+'.html';
const canonical=(document,path)=>assert.equal(document('link[rel="canonical"]').attr('href'),origin+path);
const text=(document,node,lang)=>lang==='zh'?document(node).text().replace(/\s/gu,''):document(node).text();
function linkRow(document,node,anchor){
 const id=document(node).attr('data-person-id'),nested=document(node).attr('data-nested-person-id');
 assert(Boolean(id)!==Boolean(nested));
 assert.match(anchor??'',/^(en|zh)-s\d+(?:[a-z]\d+)?$/u);
 return {anchor,id:id??nested,nested:Boolean(nested),label:text(document,node,anchor.slice(0,2))};
}
const expectedRows=(marks,byId)=>marks.flatMap(({unitId,language,html})=>{
 const d=load(html);
 return d(selector).toArray().map(node=>{
  const row=linkRow(d,node,language+'-'+unitId);
  assert(byId.has(row.id));
  assert.equal(d(node).attr('href'),'glossary-001.xhtml#person-'+row.id);
  return row;
 });
});
function chapterLinks(bytes,profiles){
 const d=load(bytes.toString('utf8')); canonical(d,route);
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

const index=JSON.parse(fs.readFileSync(indexFile));
const audit=index.scopes[scope];
const input=root+'/'+scope;
const profiles=JSON.parse(fs.readFileSync(input+'/profiles.json'));
const byId=new Map(profiles.map(row=>[row.id,row.slug]));
assert.equal(byId.size,audit.people);
const chapter=fs.readFileSync(input+'/chapter.html');
assert.equal('sha256:'+sha(chapter),audit.chapterHtmlSha256);
const actual=chapterLinks(chapter,byId);
assert.equal(actual.length,audit.bilingualLinks);
sameLinks(expectedRows(JSON.parse(fs.readFileSync(input+'/marks.json')),byId),actual);
const appearances=Map.groupBy(actual,row=>row.id);
let reciprocal=0;
for(const [id,slug] of byId) {
 const bytes=fs.readFileSync(input+'/'+slug+'.html');
 assert.equal('sha256:'+sha(bytes),audit.profileHashes[slug]);
 reciprocal+=backlinks(bytes,slug,appearances.get(id));
}
console.log(JSON.stringify({scope,revision:index.revision,projection:index.projection,links:actual.length,backlinks:reciprocal,profiles:byId.size}));
