import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {load} from 'cheerio';
import {loadCertifiedPeopleSite} from './scripts/lib/people-certified-site.mjs';
import {peopleDigest} from './scripts/lib/people-identity-seal.mjs';
import {onRequestGet} from './functions/people/[slug].js';

const temp=process.env.RUNNER_TEMP, prefix='https://24histories.com';
const read=name=>JSON.parse(fs.readFileSync(path.join(temp,name)));
const baseline=read('live-site-status.json'), profiles=read('live-profile-baseline.json');
const runtime=JSON.parse(fs.readFileSync('public/data/people/site-status.json'));
const certified=loadCertifiedPeopleSite();
assert(certified.active&&runtime.published&&!runtime.preview);
assert.equal(certified.certificate.projection,runtime.certificate.projection);
const scope=row=>row.book+'/'+row.chapter;
const allowed=new Set(['jiuwudaishi/042','jiuwudaishi/062','jiuwudaishi/066','jiuwudaishi/070']);
const oldRows=new Map(baseline.certificate.gates.map(row=>[scope(row),row]));
const nowRows=new Map(runtime.certificate.gates.map(row=>[scope(row),row]));
assert.deepEqual(new Set(nowRows.keys()),new Set(oldRows.keys()));
const differences=[];
for(const [key,old] of oldRows){
  const current=nowRows.get(key);
  if(!allowed.has(key))assert.deepEqual(current,old,'Unrelated live gate changed: '+key);
  else {
    assert.notDeepEqual(current,old);
    assert.equal(current.personCount,old.personCount-(key==='jiuwudaishi/066'?1:0));
    differences.push({scope:key,before:peopleDigest(old),after:peopleDigest(current),people:current.personCount});
  }
}
assert.equal(differences.length,4);
assert.deepEqual([runtime.publication.publishedNonemptyChapters,runtime.publication.zeroPersonReviews,runtime.publication.publishedPeople],
  [136,15,8458]);
const falseUrl=profiles.publicBefore.falsePerson.url;
const liUrl=profiles.publicBefore.realLi.url;
const configured=profiles.targetedProfileRequirements.kinshipProfiles;
const site=load(fs.readFileSync('public/sitemap.xml','utf8'),{xml:true});
const urls=site('loc').map((_,node)=>site(node).text()).get().filter(url=>url.startsWith(prefix+'/people/')&&url.endsWith('.html'));
assert.equal(urls.length,8458);
assert.equal(new Set(urls).size,urls.length);
assert(!urls.includes(falseUrl));
assert(urls.includes(liUrl));
const canonical=new Map(certified.catalog.people.map(person=>[person.id,person]));
assert.equal(canonical.size,8458);
assert(![...canonical.values()].some(record=>record.id==='per_JT7FQ9V8PCSFBZ6MF8CC'||record.retiredIds.includes('per_JT7FQ9V8PCSFBZ6MF8CC')));
for(const row of configured){
  const person=canonical.get(row.canonicalId);
  assert(person&&person.preferredName.en===row.intendedHeading);
  assert([row.oldSlug,row.newSlug].includes(person.slug));
  assert(urls.includes(prefix+'/people/'+person.slug+'.html'));
}
const restoreBefore=urls.map(url=>{
  const row=configured.find(r=>url===prefix+'/people/'+r.newSlug+'.html');
  return row?prefix+'/people/'+row.oldSlug+'.html':url;
});
restoreBefore.push(falseUrl);
assert.equal(peopleDigest(restoreBefore.sort()).slice(7),process.env.BASE_ROUTE_DIGEST,'Other public canonical routes changed');
const assets={async fetch(request){
  const local=path.join(process.cwd(),'public',new URL(request.url).pathname);
  try {return new Response(fs.readFileSync(local),{status:200,headers:{'content-type':'application/json'}});}
  catch(error){if(error.code!=='ENOENT')throw error;return new Response('',{status:404});}
}};
const call=async url=>onRequestGet({request:new Request(url),params:{slug:url.split('/').at(-1)},env:{ASSETS:assets}});
const retired=await call(falseUrl);
assert.equal(retired.status,404);
assert.equal(retired.headers.get('location'),null);
const li=await call(liUrl);
assert.equal(li.status,200);
const liPage=load(await li.text());
assert.match(liPage('h1').text(),/Li Congzhang/);
const actual=[];
for(const row of configured){
  const incoming=prefix+'/people/'+row.oldSlug+'.html';
  const target=prefix+'/people/'+canonical.get(row.canonicalId).slug+'.html';
  const response=await call(incoming);
  assert.equal(response.status,incoming===target?200:301);
  if(incoming!==target)assert.equal(response.headers.get('location'),target);
  const hit=await call(target);
  assert.equal(hit.status,200);
  const html=load(await hit.text());
  assert.equal(html('h1').text().trim(),row.intendedHeading);
  actual.push({canonicalId:row.canonicalId,previous:incoming,current:target,oldRouteStatus:response.status,heading:row.intendedHeading});
}
const chapterHtml=load(fs.readFileSync('public/jiuwudaishi/066.html','utf8'));
for(const row of configured){
  const sourceSurface = row.canonicalId==='per_C59NWXNVJQXBFNZP9AFD' ? '君之女' : '吾兒';
  const exact=chapterHtml('#zh-s0098 a[data-person-id="'+row.canonicalId+'"]');
  assert.equal(exact.length,1);
  assert.equal(exact.text(),sourceSurface);
  const page=load(await (await call(prefix+'/people/'+canonical.get(row.canonicalId).slug+'.html')).text());
  assert.equal(page('a.person-reference-zh[href="../jiuwudaishi/066.html#zh-s0098"]').length,1);
}
assert.equal(chapterHtml('#zh-s0098 a').filter((_,element)=>chapterHtml(element).text()==='吾兒婦').length,0);
// Insert after chapterHtml loads and before the corrected website receipt is emitted.
// The workflow must pin this exact expectation file and verify its SHA-256.
const outgoing = read('live-066-outgoing-links.json');
assert.equal(outgoing.previous.length, 449);
assert.equal(outgoing.removed.length, 2);
assert.equal(outgoing.expected.length, 460);
const outgoingTargets = new Set();
chapterHtml('a[data-person-id],a[data-nested-person-id]').each((_, item) => {
  const link=chapterHtml(item), unit=link.closest('[id]').attr('id');
  if(!/^(?:zh|en)-s\d+[a-z]*$/u.test(unit??'')) return;
  outgoingTargets.add(unit+':'+(link.attr('data-person-id')??link.attr('data-nested-person-id')));
});
const missing = outgoing.expected.filter(key=>!outgoingTargets.has(key));
const unexpected = [...outgoingTargets].filter(key=>!outgoing.expected.includes(key));
assert.deepEqual({missing,unexpected},{missing:[],unexpected:[]},'Previous legitimate chapter links and exact corrected links');
const elderId='per_349RREXBD53HSC5DWM3F', brotherId='per_ZQ7R1ZDJM2BN6ERE46VN';
const siblingSurfaces={zh:{elder:'李虔徽',brother:'李虔徽弟'},en:{elder:'Li Qianhui',brother:'younger brother of Li Qianhui'}};
for(const [language,surfaces] of Object.entries(siblingSurfaces)){
  const direct=chapterHtml('#'+language+'-s0019 a[data-person-id="'+brotherId+'"]');
  const nested=chapterHtml('#'+language+'-s0019 a[data-nested-person-id="'+elderId+'"]');
  assert.equal(direct.length,1);
  assert.equal(nested.length,1);
  assert.equal(direct.text(),surfaces.brother);
  assert.equal(nested.text(),surfaces.elder);
  assert.equal(nested.parents('a').length,0);
}
for(const id of [elderId,brotherId]){
  const target=canonical.get(id);
  assert(target);
  const profileRoute=await call(prefix+'/people/'+target.slug+'.html');
  assert.equal(profileRoute.status,200);
  const profile=load(await profileRoute.text());
  for(const language of ['en','zh'])
    assert.equal(profile('a.person-reference-'+language+'[href="../jiuwudaishi/066.html#'+language+'-s0019"]').length,1);
}

const realLi='li-congzhang-1hrw260e.html';
for(const lang of ['en','zh']){
  assert.equal(chapterHtml('#'+lang+'-s0061 a[href$="'+realLi+'"]').length,1,'Missing corrected Li mention: '+lang);
  assert.equal(liPage('a.person-reference-'+lang+'[href="../jiuwudaishi/066.html#'+lang+'-s0061"]').length,1);
  assert.equal(chapterHtml('#'+lang+'-s0061 a[href*="bai-congzhang"]').length,0);
}
console.log(JSON.stringify({revision:process.env.SOURCE,tree:process.env.TREE,protectedGateRows:147,scopeUpdates:differences,
 nonempty:136,zeroPerson:15,personPages:8458,retiredFalseRoute:{url:falseUrl,status:retired.status},preservedLi:liUrl,
 kinshipRoutes:actual,outgoingLinks:outgoingTargets.size,s0019BilingualVerified:true,exactPriorRouteDigest:process.env.BASE_ROUTE_DIGEST,identityInputs:runtime.certificate.inputs,projection:runtime.certificate.projection},null,2));
