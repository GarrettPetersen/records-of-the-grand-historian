import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {readFileSync,writeFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {join} from 'node:path';
import {extractionAuthorAgentIds} from './scripts/lib/people-extraction-authorship.mjs';
const tmp=process.env.TMPDIR;
const inventory=JSON.parse(readFileSync(join(tmp,'retained-archive-preparation-census.json')));
const registry='a8b5bf79f39c400f8adb2360f03d6aa6fa2f20d9';
const rows=inventory.results.filter(r=>r.registryRevision===registry);
if(rows.length!==35||rows.some(r=>!r.exactOriginalCoverageInHeadReports))throw Error('Expected exactly 35 complete original scopes');
const command=promisify(execFile);
const repo='repos/GarrettPetersen/records-of-the-grand-historian';
const sha=b=>'sha256:'+createHash('sha256').update(b).digest('hex');
async function exact(ref,path){
  const {stdout}=await command('gh',['api','-H','Accept: application/vnd.github.raw+json',`${repo}/contents/${path}?ref=${ref}`],{encoding:'buffer',timeout:23000,maxBuffer:5*1024*1024});
  return stdout;
}
const output=[];
for(let start=0;start<rows.length;start+=6){
 const group=rows.slice(start,start+6);
 const probes=await Promise.allSettled(group.map(async row=>{
  const path=`data/people/extractions/${row.scope}.json`;
  const [before,after]=await Promise.all([exact(registry,path),exact(inventory.masterRevision,path)]);
  const originalAuthors=extractionAuthorAgentIds(JSON.parse(before));
  const currentAuthors=extractionAuthorAgentIds(JSON.parse(after));
  const authorSet=new Set([...originalAuthors,...currentAuthors]);
  if(row.declaredReviewers.some(id=>!/^bc-[a-f0-9-]{36}$/u.test(id)))throw Error('Missing declared historical reviewer');
  const collisions=row.declaredReviewers.filter(id=>authorSet.has(id));
  return {scope:row.scope,originalCases:row.requiredCases,heldCases:row.preservedHolds,
    originalExtractionSha:sha(before),currentExtractionSha:sha(after),originalAndCurrentExtractionIdentical:before.equals(after),
    originalAuthors,currentAuthors,declaredReviewers:row.declaredReviewers,
    distinctFromBothExtractionAuthorLists:collisions.length===0,collisions};
 }));
 for(const [i,result] of probes.entries())output.push(result.status==='fulfilled'?result.value:{scope:group[i].scope,error:String(result.reason.message).slice(0,230)});
}
const result={registry,master:inventory.masterRevision,scopes:output,
  originalExtractionByteComparisons:output.filter(r=>!r.error).length,byteIdentical:output.filter(r=>r.originalAndCurrentExtractionIdentical).length,
  reviewerDistinctFromBothLists:output.filter(r=>r.distinctFromBothExtractionAuthorLists).length,providerReportBindingsNotTested:true,nativeReuseGranted:false};
writeFileSync(join(tmp,'second-registry-extraction-independence-audit.json'),JSON.stringify(result,null,2)+'\n');
console.log(JSON.stringify({compared:result.originalExtractionByteComparisons,byteIdentical:result.byteIdentical,reviewerDistinct:result.reviewerDistinctFromBothLists,changes:output.filter(r=>r.error||!r.originalAndCurrentExtractionIdentical||!r.distinctFromBothExtractionAuthorLists).map(({scope,error,originalAndCurrentExtractionIdentical,collisions})=>({scope,error,originalAndCurrentExtractionIdentical,collisions}))},null,2));
