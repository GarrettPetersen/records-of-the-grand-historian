import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';

const encode = value => Buffer.from(JSON.stringify(value) + '\n');
const digest = value => 'sha256:' + createHash('sha256').update(encode(value)).digest('hex');
const targetUnit = (unit, scope) => unit.book === scope.book && unit.chapter === scope.chapter;

export function shareIdentitySource(parts, nativeHashes) {
  assert(parts.length > 0 && parts.length === nativeHashes.length);
  const {scope, sourcePacketSha256} = parts[0];
  const units = parts[0].units.filter(unit => targetUnit(unit, scope));
  assert(units.length > 0 && new Set(units.map(unit => unit.id)).size === units.length);
  const shared = {schemaVersion:1, kind:'sealed-target-chapter-units', scope, sourcePacketSha256, units};
  const sharedHash = digest(shared);
  const compact = parts.map((part,index) => {
    assert.equal(part.kind,'bounded-dossier-source-review-part');
    assert.deepEqual(part.scope,scope);
    assert.equal(part.sourcePacketSha256,sourcePacketSha256);
    assert.equal(digest(part),nativeHashes[index],'Native review part hash mismatch');
    assert.deepEqual(part.units.slice(0,units.length),units,'Target source prefix differs between parts');
    const externalUnits = part.units.slice(units.length);
    assert(!externalUnits.some(unit => targetUnit(unit,scope)),'Duplicate target unit outside shared prefix');
    const encoded = {
      ...part,
      kind:'bounded-dossier-review-with-shared-target-source',
      units:externalUnits,
      sharedTargetSourceSha256:sharedHash,
      nativePartSha256:nativeHashes[index],
    };
    assert.deepEqual(restoreIdentityPart(encoded,shared,nativeHashes[index]),part);
    return encoded;
  });
  return {shared,compact};
}

export function restoreIdentityPart(review,shared,expectedNativeHash) {
  assert.match(expectedNativeHash,/^sha256:[a-f0-9]{64}$/,'Sealed native receipt hash required');
  assert.equal(review.nativePartSha256,expectedNativeHash,'Claimed part hash differs from native receipt');
  assert.equal(review.kind,'bounded-dossier-review-with-shared-target-source');
  assert.equal(shared.kind,'sealed-target-chapter-units');
  assert.deepEqual(review.scope,shared.scope);
  assert.equal(review.sourcePacketSha256,shared.sourcePacketSha256);
  assert.equal(review.sharedTargetSourceSha256,digest(shared),'Shared target source hash mismatch');
  const {sharedTargetSourceSha256, nativePartSha256, ...part}=review;
  part.kind='bounded-dossier-source-review-part';
  part.units=[...shared.units,...review.units];
  assert.equal(digest(part),expectedNativeHash,'Reconstructed native review part hash mismatch');
  return part;
}
