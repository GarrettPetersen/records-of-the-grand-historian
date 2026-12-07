import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
const {chapterOperation,digest,ownerDirectory}=await import(pathToFileURL(path.resolve(process.argv[2])));
const tmp=fs.realpathSync(os.tmpdir());
const draft=fs.mkdtempSync(path.join(tmp,'people-date-transport-fixture-'));
const input=JSON.parse(fs.readFileSync(path.join(tmp,'retained-date-person-review-grouped-source-benchmark.json'),'utf8'));
try {
 const dir=ownerDirectory(draft,'audit-001-cb4e2a77f50a');
 const id=path.basename(dir);
 fs.mkdirSync(dir,{recursive:true});
 const textMode=process.argv[5]==='text';
 const file=path.join(dir,textMode?'packet.txt':'packet.json');
 function deliver(value){
  const bytes=Buffer.from(textMode&&typeof value==='string'?value:JSON.stringify(value));
  fs.writeFileSync(file,bytes);
  fs.writeFileSync(path.join(dir,'job.json'),JSON.stringify({revision:0,artifacts:[{id:'packet',file:path.relative(draft,file),sha256:digest(bytes)}]}));
  let offset=0;
  const pages=[];
  while(offset!==null){
   const page=chapterOperation(draft,id,'reviewer','read',{artifact:'packet',offset});
   assert.equal(page.offset,offset);
   assert.equal(page.sha256,digest(bytes));
   if(page.nextOffset!==null) assert(page.nextOffset>offset);
   pages.push(page);
   offset=page.nextOffset;
  }
  const actual=pages.map(p=>p.text).join('');
  assert.deepEqual(typeof value==='string'?actual:JSON.parse(actual),value);
  const telemetry=fs.readFileSync(path.join(dir,'access.jsonl'),'utf8').trim().split('\n').slice(-pages.length).map(JSON.parse);
  const bytesOnWire=pages.map(p=>Buffer.byteLength(JSON.stringify(p))).reduce((a,b)=>a+b,0);
  assert.equal(bytesOnWire,telemetry.reduce((n,row)=>n+row.responseBytes,0));
  const stranded=pages.filter(p=>/^[\uDC00-\uDFFF]|[\uD800-\uDBFF]$/u.test(p.text)).length;
  return {pages:pages.length,pagedResultBytes:bytesOnWire,pageBoundarySurrogates:stranded};
 }
 const outputs={};
 for(const [scope,data] of Object.entries(input.chapterResults)){
  const {sourceUnits,citations,selectors}=data.packet;
  const unitMap=new Map(sourceUnits.map(row=>[row.id,row]));
  const expanded=selectors.map(({primaryCitation,...row})=>{
   const anchor=citations[primaryCitation];
   return {...row,quote:anchor.quote,source:unitMap.get(anchor.unit)};
  });
  outputs[scope]={grouped:deliver({sourceUnits,citations,selectors}),expanded:deliver(expanded)};
 }
 const synthetic=deliver('a'.repeat(15999)+'𠮷'+'名');
 assert.equal(synthetic.pages,2);
 if(process.argv[4]!==undefined) assert.equal(synthetic.pageBoundarySurrogates,Number(process.argv[4]));
 const result={scope:'Exact chapterOperation read implementation in a synthetic job, excluding JSON-RPC wrapper and tokenizer. No inference or hosting interaction.',outputs,synthetic,
   readCodeSha256:digest(fs.readFileSync(process.argv[2])),approved:false};
 fs.writeFileSync(path.join(tmp,process.argv[3]),JSON.stringify(result,null,2)+'\n');
 console.log(JSON.stringify(result));
} finally {fs.rmSync(draft,{recursive:true,force:true});}
