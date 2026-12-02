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
assert.equal(gates.length,153);assert.equal(cert.gates.length,154);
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
