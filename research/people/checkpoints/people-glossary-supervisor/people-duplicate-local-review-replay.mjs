import fs from 'node:fs';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {pathToFileURL} from 'node:url';
import {duplicateLocalReviewLeads} from './people-duplicate-local-review-leads.mjs';
const master='3d0448ed4cc204fc13f19252874861c9ff6efceb';
const lib=pathToFileURL(process.cwd()+'/scripts/').href;
const {buildPeopleExtractionPacket}=await import(lib+'build-people-extraction-packet.mjs');
const {validateCompactPeopleExtraction}=await import(lib+'validate-people-extraction.mjs');
function inspect(book,chapter,source,extraction) {
 const packet=buildPeopleExtractionPacket(book,chapter,{chapterData:source});
 assert.equal(packet.input.chapterFingerprint,extraction.input.chapterFingerprint);
 return duplicateLocalReviewLeads(validateCompactPeopleExtraction(extraction,packet).normalized);
}
const owner='data/people/generated/chapter-owners/jinshu-056-c2426b09da9f/review-history';
const pilot=[1,2,3].map(n=>{
 const dir=owner+'/round-'+n;
 const read=(file)=>JSON.parse(fs.readFileSync(dir+'/'+file+'.json'));
 return {round:n,leads:inspect('jinshu','056',read('source'),read('extraction'))};
});
for (const [subject,linked] of [['p153','p095'],['p154','p114']]) {
 assert(pilot[2].leads.some(l=>l.subject.endsWith(subject)&&l.linked.endsWith(linked)),subject);
}
const current=['jinshu/056','jinshu/074','liaoshi/117','jiuwudaishi/122','xintangshu/012','liangshu/008'].map(scope=>{
 const [book,chapter]=scope.split('/');
 const read=(path)=>JSON.parse(execFileSync('git',['show',master+':'+path]));
 return {scope,leads:inspect(book,chapter,read('data/'+scope+'.json'),read('data/people/extractions/'+scope+'.json'))};
});
assert(!current[0].leads.some(l=>l.subject.endsWith('p153')||l.subject.endsWith('p154')));
console.log(JSON.stringify({master,pilot,current},null,2));
