import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {load} from 'cheerio';
import {personPageShardName} from '../../functions/lib/people-shards.js';
const read=p=>JSON.parse(fs.readFileSync(p));
const sha=b=>createHash('sha256').update(b).digest('hex');
const temp=process.env.RUNNER_TEMP;
const con=read(path.join(temp,'contribution/qualification-and-contribution.json'));
assert(con.dataQualified && con.ebookContribution.verified && !con.ebookContribution.wholeBookCertified);
assert.equal(con.reviewedCases,182);
const stat=read('public/data/people/site-status.json'),cert=stat.certificate;
assert(stat.published && !stat.preview && cert.kind==='certified-website-people');
assert.equal(cert.inputs,con.identityInputs);
const previous=fs.readFileSync(path.join(temp,'live-before.json'));
assert.equal(sha(previous),'755d7c8717f60089e0eecee43504ed0c354ca0cc9c4e1fb3305200998af37c53');
const gates=JSON.parse(previous).certificate.gates;
assert.equal(gates.length,153);assert.equal(cert.gates.length,155);
for(const gate of gates)assert.deepEqual(cert.gates.find(g=>g.book===gate.book&&g.chapter===gate.chapter),gate);
assert.deepEqual(cert.gates.filter(g=>g.book==='jinshu'&&g.chapter==='032'),con.qualifiedGateEvidence);
const page=load(fs.readFileSync('public/jinshu/032.html','utf8'));
const duke='per_8RSM11NSMQZ3Z2HP2QCR',empress='per_50Z2PBW3KF3E37FJCF4S';
const summaries=[],profiles=new Map();
for(const p of con.personTargets){
 const shard=read('public/data/people/pages/'+personPageShardName(p.slug)+'.json');
 assert.deepEqual(shard.certification,{inputs:cert.inputs,projection:cert.projection});
 const html=shard.pages[p.slug];assert.equal(typeof html,'string');
 profiles.set(p.id,html); summaries.push({id:p.id,slug:p.slug,sha256:sha(html)});
}
assert.equal(profiles.size,182);
for(const lang of ['en','zh']){
 const county=page('#'+lang+'-s0050'),offering=page('#'+lang+'-s0218');
 assert.equal(county.length,1);assert.equal(offering.length,1);
 assert.equal(county.find('a[data-person-id="'+empress+'"],a[data-nested-person-id="'+empress+'"]').length,0);
 assert.equal(offering.find('a[data-nested-person-id="'+duke+'"]').length,1);
 assert.equal(load(profiles.get(duke))('a.person-reference-'+lang+'[href="../jinshu/032.html#'+lang+'-s0218"]').length,1);
 assert(con.nestedNameTargets.some(t=>t.personId===duke&&t.unitId==='s0218'&&t.language===lang));
}
const report={revision:process.env.TARGET,scope:con.scope,dataQualified:true,website:{projection:cert.projection,
 gate:con.qualifiedGateEvidence[0],preservedGates:gates.length,profiles:summaries},
 kdp:{cases:con.reviewedCases,people:con.people,bilingualMentionLinks:con.bilingualMentionLinks,...con.ebookContribution},
 lingyangPlaceChecked:true,dukeBilingualNestedLinksChecked:true,livePublished:false};
fs.writeFileSync(path.join(temp,'jinshu032-built-product-proof.json'),JSON.stringify(report,null,2)+'\n',{flag:'wx'});
console.log(JSON.stringify({scope:con.scope,profiles:profiles.size,priorGates:gates.length,kdp:report.kdp}));

const p56=read(path.join(temp,'contribution056/qualification-and-contribution.json'));
assert(p56.dataQualified && p56.ebookContribution.verified && !p56.ebookContribution.wholeBookCertified);
assert.equal(p56.people,154);assert.equal(p56.reviewedCases,154);assert.equal(cert.inputs,p56.identityInputs);
assert.deepEqual(cert.gates.filter(g=>g.book==='jinshu'&&g.chapter==='056'),p56.qualifiedGateEvidence);
const site056=load(fs.readFileSync('public/jinshu/056.html','utf8'));
const marks=read(path.join(temp,'contribution056/bilingual-mentions.json'));
const byUnit=new Map(marks.map(r=>[r.language+':'+r.unitId,r.html]));
const localRegistry=new Map(read('data/people/identity-reviews/jinshu/056.json').plan.cases.flatMap(c=>c.localPeople.map(id=>[id,c.canonicalPersonId])));
const profileEvidence=[];
for(const p of p56.personTargets){
 const shard=read('public/data/people/pages/'+personPageShardName(p.slug)+'.json');
 assert.deepEqual(shard.certification,{inputs:cert.inputs,projection:cert.projection});
 const html=shard.pages[p.slug];
 assert.equal(typeof html,'string');
 profileEvidence.push({id:p.id,slug:p.slug,sha256:sha(html)});
}
assert.equal(profileEvidence.length,154);
const expected=[["p010","zh","楚","s0267",1],["p097","zh","濟","s0280",2],["p016","en","Sun Tong","s0291",1],["p017","en","Sun Chuo","s0301",1],["p099","zh","山濤","s0304",1],["p017","en","Chuo","s0307",2],["p104","zh","鑿齒","s0317",1],["p107","zh","溫","s0360",1],["p107","zh","溫","s0362",1],["p017","zh","興公","s0364",1],["p017","zh","綽","s0364",1],["p017","zh","綽","s0366",2],["p017","zh","綽","s0367",1],["p017","zh","綽","s0380",1],["p017","zh","綽","s0382",1],["p001","zh","江統","s0370",1],["p004","zh","虨","s0374",1],["p005","zh","惇","s0375",1],["p010","zh","孫楚","s0377",1],["p092","zh","苞","s0379",1],["p001","zh","應元","s0383",1],["p010","zh","子荊","s0383",1],["p017","en","Xinggong","s0364",1]];
let verifiedLinks=0;
for(const [local,lang,label,unit,count] of expected){
 const id=localRegistry.get('jinshu:056:'+local);
 assert(id);
 const selector='a[data-person-id="'+id+'"]';
 const siteCount=site056('#'+lang+'-'+unit).find(selector).toArray().filter(a=>site056(a).text()===label).length;
 const ebook=load(byUnit.get(lang+':'+unit));
 const ebookCount=ebook(selector).toArray().filter(a=>ebook(a).text()===label).length;
 assert(siteCount>=count&&ebookCount>=count, 'Missing restored mention '+[local,lang,unit,label].join(' '));
 verifiedLinks+=count;
}
assert.equal(verifiedLinks,26);
const xiJian=localRegistry.get('jinshu:056:p073'),selector='a[data-person-id="'+xiJian+'"]';
for(const [lang,person,excluded] of [['en','Xi Jian',['Gaoping','worthy and excellent']],['zh','郗鑒',['高平','賢良']]]){
 const ebook=load(byUnit.get(lang+':s0181'));
 for(const labels of [site056('#'+lang+'-s0181').find(selector).toArray().map(a=>site056(a).text()),
  ebook(selector).toArray().map(a=>ebook(a).text())]){
  assert(labels.includes(person));
  assert(!excluded.some(e=>labels.includes(e)));
 }
}
const finalChecks=[
 ['p010','s0278','zh','馮翊太守','馮翊'],
 ['p010','s0278','en','governor of Fengyi','Fengyi'],
 ['p017','s0369','zh','綽','綽風']
];
for(const [local,unit,lang,expected,excluded] of finalChecks){
 const id=localRegistry.get('jinshu:056:'+local);
 const target='a[data-person-id="'+id+'"]';
 const ebook=load(byUnit.get(lang+':'+unit));
 const sources=[site056('#'+lang+'-'+unit).find(target).toArray().map(a=>site056(a).text()),ebook(target).toArray().map(a=>ebook(a).text())];
 for(const labels of sources){
  assert(labels.includes(expected),'Missing corrected occurrence '+unit+':'+lang);
  assert(!labels.includes(excluded),'Earlier erroneous occurrence survived '+unit+':'+lang);
 }
}
const result056={scope:p56.scope,revision:process.env.TARGET,dataQualified:true,website:{projection:cert.projection,
 gate:p56.qualifiedGateEvidence[0],profileEvidence},kdp:p56.ebookContribution,restoredLinks:verifiedLinks,xiJianCorrected:true,finalOccurrenceChecks:finalChecks.length,livePublished:false};
fs.writeFileSync(path.join(temp,'jinshu056-built-product-proof.json'),JSON.stringify(result056,null,2)+'\n',{flag:'wx'});
console.log(JSON.stringify({scope:p56.scope,people:p56.people,reviewedCases:p56.reviewedCases,restoredLinks:verifiedLinks,kdp:p56.ebookContribution}));
