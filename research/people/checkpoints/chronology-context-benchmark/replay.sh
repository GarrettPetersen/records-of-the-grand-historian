#!/bin/bash
set -euo pipefail
python3 - <<'PY' | node --input-type=module -e '
import fs from "node:fs";
import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {dateReviewJobs} from "./scripts/lib/people-date-workflow.mjs";
import {dateWorkerInput} from "./scripts/lib/people-date-worker.mjs";
import {dateAuditItems} from "./scripts/lib/people-date-audit.mjs";
import {contentUnits} from "./scripts/lib/people-content.mjs";
const chunks=[];for await(const chunk of process.stdin)chunks.push(chunk);
const cohort=JSON.parse(Buffer.concat(chunks).toString("utf8"));
for (const [scope, {source,extraction,audit}] of Object.entries(cohort)) {
const [book,chapter]=scope.split("/");
const units=contentUnits(source).map(({id,zh,en,literal,blockIndex})=>({id,zh,en,literal,blockIndex}));
const {people,items}=dateAuditItems(extraction);
const unitPeople=Object.fromEntries(units.map(u=>[u.id,[]]));
for(const [p,k,l,t,occurrences] of extraction.surfaces)for(const [unit] of occurrences)if(unitPeople[unit]&&!unitPeople[unit].includes(p))unitPeople[unit].push(p);
const sourceHash="sha256:"+createHash("sha256").update(JSON.stringify(units)).digest("hex");
const extractionHash="sha256:"+createHash("sha256").update(JSON.stringify(extraction)).digest("hex");
const storedReportPinsCurrent=sourceHash===audit.sourceHash&&extractionHash===audit.extractionHash;
const packet={schemaVersion:1,auditVersion:1,book,chapter,sourceHash,extractionHash,sourceUrl:source.meta?.url??null,people,items,units,unitPeople};
const size=x=>Buffer.byteLength(JSON.stringify(x));
const variants=[["library-limits",{}],["runner-default",{maxUnits:1000,maxBytes:512*1024-8192}]].map(([name,options])=>{
 let jobs;
 try{jobs=dateReviewJobs(packet,options)}catch(e){return{name,unavailable:e.message}}

 const attached=jobs.map(job=>dateWorkerInput({kind:"review",job}));
 return {name,workers:jobs.length,workerInputBytes:attached.reduce((n,x)=>n+size(x),0),largestWorkerBytes:Math.max(...attached.map(size)),sourceUnitAppearances:jobs.reduce((n,j)=>n+j.units.length,0),personAppearances:jobs.reduce((n,j)=>n+j.people.length,0),claimAppearances:jobs.reduce((n,j)=>n+j.items.length+j.contextItems.length,0)};
});
const columns={units:["id","zh","en","literal","blockIndex","unitPeople"],people:["id","names","historicity","descriptor","hints"],items:["id","personId","predicate","value","certainty","evidence"]};
const encoded={instructions:dateWorkerInput({kind:"review",job:{}}).instructions,phase:"independent-review",scope:{book:packet.book,chapter:packet.chapter,sourceHash,extractionHash,sourceUrl:packet.sourceUrl},columns,
 units:units.map(u=>[u.id,u.zh,u.en,u.literal,u.blockIndex,unitPeople[u.id]]),
 people:people.map(p=>columns.people.map(k=>p[k])),
 items:items.map(({id,personId,predicate,value,certainty,evidence})=>[id,personId,predicate,value,certainty??null,evidence])};
const hostOnly=new Map(items.map(({id,claimIndex,claimHash})=>[id,{claimIndex,claimHash}]));
assert.deepEqual(encoded.units.map(([id,zh,en,literal,blockIndex])=>({id,zh,en,literal,blockIndex})),units);
assert.deepEqual(Object.fromEntries(encoded.units.map(row=>[row[0],row[5]])),unitPeople);
assert.deepEqual(encoded.people.map(row=>Object.fromEntries(columns.people.map((col,i)=>[col,row[i]]))),people);
const restored=encoded.items.map(([id,personId,predicate,value,certainty,evidence])=>{
 const {claimIndex,claimHash}=hostOnly.get(id);
 return {id,...(claimIndex!==undefined?{claimIndex}:{}),personId,predicate,value,...(certainty!==null?{certainty}:{}),evidence,...(claimHash?{claimHash}:{})};
});
assert.deepEqual(restored,items);
const full=size(encoded);
const withoutLiteral=size({...encoded,units:encoded.units.map(([id,zh,en,literal,blockIndex,people])=>[id,zh,en,blockIndex,people]),columns:{...columns,units:columns.units.filter(col=>col!=="literal")}});
console.log(JSON.stringify({scope,storedReportPinsCurrent,variants,compactAllThreeFieldsBytes:full,compactSameLanguageFieldsBytes:withoutLiteral,claimHashBytesKeptHost:items.reduce((n,i)=>n+Buffer.byteLength(i.claimHash??""),0),units:units.length,people:people.length,items:items.length,losslessWithHostPins:true,modelCalled:false}));
}
'
import subprocess,json,concurrent.futures
ref='e8eaae2e1551586c4ccd9c0def9784d40a343836'
scopes=['jiuwudaishi/034','liangshu/014','liangshu/038','houhanshu/031','jinshu/032']
paths={s:{'source':'data/'+s+'.json','extraction':'data/people/extractions/'+s+'.json','audit':'data/people/date-audits/'+s+'.json'} for s in scopes}
def read(task):
 scope,k,p=task
 b=subprocess.check_output(['gh','api','repos/{owner}/{repo}/contents/'+p+'?ref='+ref,'-H','Accept: application/vnd.github.raw+json'])
 return scope,k,json.loads(b)
out={s:{} for s in scopes}
with concurrent.futures.ThreadPoolExecutor(max_workers=8) as p:
 for scope,k,row in p.map(read,[(s,k,f) for s,rows in paths.items() for k,f in rows.items()]):out[scope][k]=row
print(json.dumps(out))
PY
