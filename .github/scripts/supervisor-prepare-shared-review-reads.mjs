import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFileSync,writeFileSync} from 'node:fs';
import {parseArgs} from 'node:util';
import {pack,replay} from './supervisor-shared-review-transport.mjs';

const {values:opts}=parseArgs({
 options:{plan:{type:'string'},part:{type:'string',multiple:true},out:{type:'string'}}
});
assert(opts.plan&&opts.part?.length&&opts.out,'Pass the current native --plan, each --part in plan order, and a new --out.');
assert.equal(new Set(opts.part).size,opts.part.length);
const digest=bytes=>createHash('sha256').update(bytes).digest('hex');
const plan=JSON.parse(readFileSync(opts.plan));
assert.match(plan.fingerprint,/^sha256:[a-f0-9]{64}$/u);
const original=opts.part.map(file=>readFileSync(file));
const parts=original.map(bytes=>JSON.parse(bytes));
const source=parts[0].sourcePacketSha256;
assert.match(source,/^[a-f0-9]{64}$/u);
for(const part of parts){
 assert.equal(part.kind,'bounded-dossier-source-review-part');
 assert.equal(part.schemaVersion,1);
 assert.equal(part.sourcePacketSha256,source);
 assert.equal(part.planFingerprint,plan.fingerprint);
 assert.deepEqual(part.scope,plan.scope);
 assert(part.reviewCases.length>0);
}
const expected=plan.cases.map(row=>row.id);
assert.equal(new Set(expected).size,expected.length);
assert.deepEqual(parts.flatMap(row=>row.reviewCases.map(entry=>entry.caseId)),expected);
const packed=pack(parts);
assert(replay(packed).every((part,index)=>digest(JSON.stringify(part)+'\n')===digest(original[index])),
 'Shared transport must reconstruct the exact native part bytes');
const output={
 schemaVersion:1,scope:plan.scope,sourcePacketSha256:source,planFingerprint:plan.fingerprint,
 shared:Object.fromEntries(Object.entries(packed.shared).map(([key,table])=>[key,JSON.stringify(table)])),
 parts:packed.parts.map(part=>JSON.stringify(part))
};
const bytes=Buffer.from(JSON.stringify(output)+'\n');
writeFileSync(opts.out,bytes,{flag:'wx',mode:0o600});
console.log(JSON.stringify({
 scope:output.scope,sourcePacketSha256:source,planFingerprint:plan.fingerprint,cases:expected.length,
 file:opts.out,sha256:'sha256:'+digest(bytes),bytes:bytes.length,
 nativePartSha256:original.map(digest),reviewApprovalGranted:false,
 commonPointers:Object.keys(output.shared).map(key=>'/shared/'+key),
 partPointers:parts.map((_,index)=>'/parts/'+index)
}));
