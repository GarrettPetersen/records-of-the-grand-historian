import assert from 'node:assert/strict';
import test from 'node:test';
import { proveDossierClaimOrdinals, replayDossierClaimOrdinals } from './people-identity-ordinal-proof.mjs';
import { peopleDigest } from './people-identity-seal.mjs';

const target = { localId: 'shiji:003:p001', promptVersion: 7, names: [], claims: [] };
const anchorLocalId = 'shiji:004:p001';
const canonicalPersonId = 'per_fixture';
const claimId = ordinal => `shiji:004:c${String(ordinal).padStart(4, '0')}`;
const anchor = (first, second) => ({
  localId: anchorLocalId, promptVersion: 7,
  names: [{ key: 'zh:甲', sources: ['preferred', claimId(first)] }],
  claims: [{ id: claimId(first), predicate: 'name', value: { zh: '甲' }, evidence: ['u1'] },
    { id: claimId(second), predicate: 'death', value: 'BC 100', evidence: ['u2'] }],
});
const seal = contracts => {
  const members = contracts.map(contract => contract.localId);
  const anchorVersion = peopleDigest(contracts[1]);
  return { id: 'case', canonicalPersonId, localPeople: [target.localId],
    memberVersions: { [target.localId]: peopleDigest(target) }, candidateDossiers: [], retrieval: { queries: [] },
    dossierVersion: peopleDigest({ canonicalPersonId, contracts }),
    canonicalMembership: { protectedLocalPeople: members, anchorLocalId, anchorVersion,
      fingerprint: peopleDigest({ members, anchorLocalId, anchorVersion }) } };
};
const before = [target, anchor(1, 2)];
const after = () => [target, anchor(2, 3)];
const prove = (current, currentCase = seal(current)) =>
  proveDossierClaimOrdinals(seal(before), currentCase, before, current);

test('reproduces both native seals with overlapping old and new ordinals', () => {
  const result = prove(after());
  assert.deepEqual(result.adapters, [{ localId: anchorLocalId, pairs: [
    { current: claimId(2), original: claimId(1) }, { current: claimId(3), original: claimId(2) },
  ] }]);
  assert.equal(result.grantsReviewReuse, false);
});

test('rejects a correctly sealed factual change and altered name provenance', () => {
  const changedDate = after();
  changedDate[1].claims[1].value = 'BC 101';
  assert.throws(() => prove(changedDate), /Changed claim or name evidence/);
  const changedSource = after();
  changedSource[1].names[0].sources[1] = claimId(3);
  assert.throws(() => prove(changedSource), /Changed claim or name evidence/);
});

test('rejects duplicate or foreign claim IDs', () => {
  assert.throws(() => prove([target, anchor(2, 2)]), /Duplicate current claim ID/);
  const foreign = after();
  foreign[1].claims[1].id = 'shiji:005:c0003';
  assert.throws(() => prove(foreign), /Changed non-ordinal claim ID/);
});

test('rejects mismatched seals and changed candidate dossiers', () => {
  const current = after();
  assert.throws(() => prove(current, { ...seal(current), dossierVersion: seal(before).dossierVersion }), /Dossier version/);
  assert.throws(() => prove(current, { ...seal(current), candidateDossiers: [{ id: 'other' }] }), /candidate dossier window/);
  const badAnchor = seal(current);
  badAnchor.canonicalMembership.fingerprint = 'stale';
  assert.throws(() => prove(current, badAnchor), /Membership seal/);
});

test('flags a changed retrieval inventory separately from dossier equivalence', () => {
  const current = after();
  const result = prove(current, { ...seal(current), retrieval: { queries: [{ totalDossiers: 42 }] } });
  assert.equal(result.retrievalChanged, true);
  assert.equal(result.grantsReviewReuse, false);
});

test('replays a retained mapping with current contracts alone', () => {
  const current = after();
  const proof = prove(current);
  assert.deepEqual(replayDossierClaimOrdinals(seal(before), seal(current), current, proof.adapters), proof);
});

test('rejects incomplete mappings, unknown members and collisions during replay', () => {
  const current = after();
  const run = adapters => replayDossierClaimOrdinals(seal(before), seal(current), current, adapters);
  const [adapter] = prove(current).adapters;
  assert.throws(() => run([{ ...adapter, pairs: [adapter.pairs[0]] }]), /Dossier version did not reproduce/);
  assert.throws(() => run([{ ...adapter, localId: 'shiji:004:p999' }]), /Unknown or duplicate mapped member/);
  assert.throws(() => run([{ ...adapter, pairs: [{ current: claimId(3), original: claimId(2) }] }]), /Duplicate restored claim ID/);
  assert.throws(() => run([adapter, adapter]), /Unknown or duplicate mapped member/);
});
