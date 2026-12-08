import fs from 'node:fs';
import assert from 'node:assert/strict';
import {shareIdentitySource,restoreIdentityPart} from './people-shared-identity-source.mjs';
const input=JSON.parse(fs.readFileSync(0,'utf8'));
const rows=[];
for(const {scope, parts, nativeHashes, nativeBytes} of input){
 const {shared,compact}=shareIdentitySource(parts,nativeHashes);
 const bytes=value=>Buffer.byteLength(JSON.stringify(value)+'\n');
 const splitBytes=compact.reduce((sum,row)=>sum+bytes(row),0);
 const sharedBytes=bytes(shared);
 const restoredBytes=compact.map((p,i)=>bytes(restoreIdentityPart(p,shared,nativeHashes[i])));
 assert.deepEqual(restoredBytes,nativeBytes);
 const before=nativeBytes.reduce((sum,count)=>sum+count,0);
 assert(before>splitBytes+sharedBytes);
 rows.push({scope,parts:parts.length,before,after:splitBytes+sharedBytes,sharedBytes,reconstructedNativeHashes:nativeHashes});
 const changedUnit=structuredClone(shared);
 changedUnit.units[0].literal+=' x';
 assert.throws(()=>restoreIdentityPart(compact[0],changedUnit,nativeHashes[0]),/Shared target source hash mismatch/);
 const wrongClaim=structuredClone(compact[0]);
 wrongClaim.reviewCases.pop();
 assert.throws(()=>restoreIdentityPart(wrongClaim,shared,nativeHashes[0]),/Reconstructed native review part hash mismatch/);
 const resigned={...wrongClaim,nativePartSha256:'sha256:'+'0'.repeat(64)};
 assert.throws(()=>restoreIdentityPart(resigned,shared,nativeHashes[0]),/Claimed part hash differs from native receipt/);
 const wrongSeal=structuredClone(parts);
 wrongSeal[0].planFingerprint='wrong';
 assert.throws(()=>shareIdentitySource(wrongSeal,nativeHashes),/Native review part hash mismatch/);
}
console.log(JSON.stringify(rows,null,2));
