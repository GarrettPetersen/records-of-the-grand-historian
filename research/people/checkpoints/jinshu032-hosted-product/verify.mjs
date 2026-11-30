import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { load } from 'cheerio';
import { loadCertifiedPeopleSite } from '../../scripts/lib/people-certified-site.mjs';
import { peopleDigest } from '../../scripts/lib/people-identity-seal.mjs';
import { onRequestGet } from '../../functions/people/[slug].js';

const publicRoot=path.resolve('public'), origin='https://24histories.com';
const read=name=>JSON.parse(fs.readFileSync(name,'utf8'));
const baseline=read(path.join(process.env.RUNNER_TEMP,'jinshu032-prior-site.json'));
const status=read(path.join(publicRoot,'data/people/site-status.json'));
const certified=loadCertifiedPeopleSite();
assert(certified.active && status.published && !status.preview);
assert.equal(status.certificate.projection,certified.certificate.projection);
const scope=row=>row.book+'/'+row.chapter;
const gates=new Map(status.certificate.gates.map(gate=>[scope(gate),gate]));
assert.equal(baseline.certificate.gates.length,151);
assert.equal(gates.size,152);
for (const row of baseline.certificate.gates) assert.deepEqual(gates.get(scope(row)),row,'Changed existing gate '+scope(row));
const gate=gates.get('jinshu/032');
assert(gate && gate.personCount===199);
assert.equal(gate.identityReview,peopleDigest(read('data/people/identity-reviews/jinshu/032.json')));
assert.equal(status.publication.publishedNonemptyChapters,137);
assert.equal(status.publication.zeroPersonReviews,15);
const byID=new Map(certified.catalog.people.map(person=>[person.id,person]));
const personUrl=person=>origin+'/people/'+person.slug+'.html';
const sitemap=load(fs.readFileSync(path.join(publicRoot,'sitemap.xml'),'utf8'),{xmlMode:true});
const urls=sitemap('loc').map((_,node)=>sitemap(node).text()).get().filter(url=>url.startsWith(origin+'/people/')&&url.endsWith('.html'));
assert.equal(urls.length,status.publication.publishedPeople);
assert.equal(new Set(urls).size,urls.length);
assert.deepEqual(new Set(urls),new Set([...byID.values()].map(personUrl)));
const newProfiles=certified.catalog.people.filter(person=>person.localPeople.every(id=>id.startsWith('jinshu:032:')));
const newUrls=new Set(newProfiles.map(personUrl));
const preserved=urls.filter(url=>!newUrls.has(url)).sort();
assert.equal(preserved.length,8459);
assert.equal(peopleDigest(preserved),'sha256:fed9699fbf347a6d5dab6732feea355e4b847f2a07cfeac91025d3f7ed183de3','Prior public routes changed');
const chapter=load(fs.readFileSync(path.join(publicRoot,'jinshu/032.html'),'utf8'));
const assets={async fetch(request){
  try {return new Response(fs.readFileSync(path.join(publicRoot,new URL(request.url).pathname)),{status:200,headers:{'content-type':'application/json'}});}
  catch(error){if(error.code!=='ENOENT')throw error;return new Response('',{status:404});}
}};
const proofDirectory=path.join(process.env.RUNNER_TEMP,'jinshu032-website');
const expected=[
  ['per_8RSM11NSMQZ3Z2HP2QCR','Duke Huan of Lu','data-nested-person-id',{zh:'桓',en:'Huan'}],
  ['per_H0QGMDPGS57M4QCNATQH','Zhongzi','data-person-id',{zh:'桓母',en:"Huan's mother"}],
];
const exactLinks=[];
for(const [id,heading,attr,surfaces] of expected){
  const person=byID.get(id);
  assert(person && person.preferredName.en===heading);
  const url=personUrl(person);
  const response=await onRequestGet({request:new Request(url),params:{slug:url.split('/').at(-1)},env:{ASSETS:assets}});
  assert.equal(response.status,200);
  const profile=await response.text();
  fs.writeFileSync(path.join(proofDirectory,id+'.html'),profile,{flag:'wx'});
  const page=load(profile);
  assert.equal(page('h1').length,1);
  const headingNode=page('h1').clone();
  assert.equal(headingNode.find('span[lang="zh-Hant"]').text().trim(),person.preferredName.zh);
  headingNode.find('span[lang="zh-Hant"]').remove();
  assert.equal(headingNode.text().trim(),heading);
  for(const [lang,surface] of Object.entries(surfaces)){
    const key=lang+'-s0218';
    const live=chapter('#'+key+' a['+attr+'="'+id+'"]').filter((_,element)=>chapter(element).text()===surface);
    assert.equal(live.length,1,id+' at '+key+' '+surface);
    assert.equal(new URL(live.attr('href'),origin+'/jinshu/032.html').href,url);
    assert.equal(live.parents('a').length,0);
    assert.equal(page('a.person-reference-'+lang+'[href="../jinshu/032.html#'+key+'"]').length,1,heading+' source link '+key);
    exactLinks.push({id,url,language:lang,source:'s0218',surface});
  }
}
const inferred=certified.catalog.people.filter(person=>person.localPeople.every(id=>id.startsWith('jinshu:032:')) &&
  person.references.some(ref=>ref.book==='jinshu' && ref.chapter==='032' && ref.reviewedCaseId && ref.mentionRefs.length===0))
  .map(person=>({id:person.id,slug:person.slug,references:person.references.filter(ref=>ref.book==='jinshu' && ref.chapter==='032' && ref.reviewedCaseId)}));
const requiredInferred = new Map([
  ['per_5BATCEMQHW1709NEJHZB','s0191'],
  ['per_8RSM11NSMQZ3Z2HP2QCR','s0218'],
  ['per_4PHNX1WK42X58M0D6DCW','s0063'],
  ['per_Q8NFCP42Z870CPFETCYQ','s0320'],
  ['per_QH1NH94MW6MNZEBKXCBK','s0044'],
]);
for(const [id,unitId] of requiredInferred){
  assert(inferred.some(person=>person.id===id && person.references.some(ref=>ref.unitId===unitId &&
    ref.languages.includes('en') && ref.languages.includes('zh'))),'Missing bilingual inferred source reference '+id);
}
console.log(JSON.stringify({revision:process.env.SOURCE,tree:process.env.TREE,scope:'jinshu/032',
  gate,projection:status.certificate.projection,preservedGates:151,preservedProfiles:preserved.length,
  newProfiles:newProfiles.length,publishedPeople:urls.length,nonemptyChapters:137,zeroPersonReviews:15,exactLinks,inferred},null,2));
