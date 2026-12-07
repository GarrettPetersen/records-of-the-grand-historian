import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const imports = path => import(pathToFileURL(resolve('scripts/lib', path)).href);
const { identityArtifactHash: hash } = await imports('people-identity-artifacts.mjs');
const { peopleDigest } = await imports('people-identity-seal.mjs');
const { compactChapterIdentityReviewPacket, splitChapterIdentityReviewTransport, identityReviewTransportMaxBytes } =
  await imports('people-identity-review-transport.mjs');

const root = process.argv[2];
const dir = join(root, 'v5-identity-compact-review-134');
const load = path => readFileSync(path);
const read = path => JSON.parse(load(path));
const native = read(join(root, 'v5-native-identity-reconciliation-134.json'));
const rawPacket = load(join(dir, 'remaining-native-source-packet.json'));
const packet = JSON.parse(rawPacket);
const sourceHash = hash(rawPacket);
assert.deepEqual(packet.plan, native.plan);
assert.deepEqual(packet.reviewCaseIds, native.result.remainingCaseIds);
assert.deepEqual(native.result.held, []);
const planIds = new Set(packet.plan.cases.map(row => row.id));
const selectedIds = native.result.selections.flatMap(row => row.caseIds);
assert.equal(new Set([...selectedIds, ...packet.reviewCaseIds]).size, planIds.size);
assert.equal(selectedIds.length + packet.reviewCaseIds.length, planIds.size);
assert([...selectedIds, ...packet.reviewCaseIds].every(id => planIds.has(id)));

const compact = compactChapterIdentityReviewPacket(packet);
assert.equal(compact.sourcePacketSha256, sourceHash);
const parts = splitChapterIdentityReviewTransport(compact, identityReviewTransportMaxBytes(packet.transportPolicy));
const auditParts = [];
for (const [index, part] of parts.entries()) {
  const prefix = join(dir, `part-${index + 1}`);
  const transport = load(prefix + '-transport.json');
  assert.deepEqual(transport, Buffer.from(JSON.stringify(part) + '\n'));
  const prompt = load(prefix + '-prompt.txt');
  const routing = read(prefix + '-routing.json');
  const { seal, promptSha256, ...promptDeck } = routing;
  assert.equal(seal, 'sha256:' + hash(Buffer.from(JSON.stringify(promptDeck))));
  assert.equal(promptSha256, 'sha256:' + hash(prompt));
  assert.deepEqual(JSON.parse(prompt.toString('utf8').trimEnd().split('\n').at(-1)), { ...promptDeck, seal });
  const caseIds = part.reviewCases.map(c => c.caseId);
  assert.deepEqual(routing.caseIds, caseIds);
  assert.equal(routing.planFingerprint, packet.plan.fingerprint);
  assert.equal(routing.partSha256, hash(transport));
  assert.equal(routing.sourcePacketSha256, sourceHash);
  assert.equal(routing.part, index + 1);
  assert.equal(routing.parts, parts.length);
  const units = new Map(part.units.map(unit => [[unit.book, unit.chapter, unit.id].join(':'), unit]));
  const people = new Set(part.people.map(person => person.localId));
  assert.equal(routing.cases.length, part.reviewCases.length);
  let exactQuotes = 0;
  for (const [number, deck] of routing.cases.entries()) {
    const row = part.reviewCases[number];
    assert.equal(deck.ordinal, number + 1);
    assert.equal(deck.canonicalPersonId, row.canonicalPersonId);
    assert.deepEqual(deck.members, row.localPeople);
    assert.equal(deck.anchor, row.canonicalMembership.anchorLocalId);
    assert.equal(deck.protectedMemberCount, row.canonicalMembership.protectedLocalPeople.length);
    assert(deck.ownerEvidence.some(evidence => evidence.id === deck.anchor));
    assert(deck.members.every(id => deck.ownerEvidence.some(evidence => evidence.id === id)));
    for (const evidence of deck.ownerEvidence) {
      assert(people.has(evidence.id));
      assert(evidence.quotes.length > 0);
      for (const quote of evidence.quotes) {
        const unit = units.get([quote.book, quote.chapter, quote.unitId].join(':'));
        assert.equal(quote.localId, evidence.id);
        assert(unit && quote.quote.length && unit.zh.includes(quote.quote), quote.key + ' does not match the sealed Chinese');
        exactQuotes += 1;
      }
    }
  }
  let returned = null;
  if (existsSync(prefix + '-native-capture.json')) {
    const capture = read(prefix + '-native-capture.json');
    const run = read(prefix + '-run.json');
    const provider = load(prefix + '-exact-provider-return.txt');
    assert.equal(run.state, 'finished');
    assert.equal(capture.promptSha256, run.promptSha256);
    assert.equal(capture.runId, run.runId);
    assert.equal(capture.reviewer, run.agentId);
    assert.equal(capture.author, run.proofOwner);
    assert.equal(capture.raw.sha256, 'sha256:' + hash(provider));
    assert.equal(capture.raw.bytes, provider.length);
    assert.deepEqual(capture.raw, run.raw);
    const compactResponse = JSON.parse(provider.toString('utf8').match(/```json\s*([\s\S]+?)```/u)[1]);
    assert.equal(compactResponse.seal, seal);
    assert.equal(compactResponse.decisions.length, caseIds.length);
    const { id, ...component } = capture.component;
    const receipt = component.receipt;
    assert.equal(id, peopleDigest(component));
    assert.equal(receipt.actualReviewerAgentId, run.agentId);
    assert.equal(receipt.runId, run.runId);
    assert(receipt.authorAgentIds.includes(run.proofOwner));
    assert(!receipt.authorAgentIds.includes(run.agentId));
    assert.equal(receipt.sourcePacketSha256, sourceHash);
    assert.equal(receipt.transportSha256, hash(transport));
    assert.equal(receipt.reportSha256, hash(Buffer.from(component.reportText)));
    assert.deepEqual(receipt.reviewedCaseIds, caseIds);
    const report = JSON.parse(component.reportText);
    assert.equal(report.reviewer.agentId, run.agentId);
    assert.equal(report.planFingerprint, packet.plan.fingerprint);
    assert.deepEqual(report.reviews.map(row => row.caseId), caseIds);
    const decisions = new Map(compactResponse.decisions.map(row => [row.ordinal, row]));
    assert.equal(decisions.size, caseIds.length);
    for (const [ordinal, row] of report.reviews.entries()) {
      const choice = decisions.get(ordinal + 1);
      const deck = routing.cases[ordinal];
      const witnesses = new Map(deck.ownerEvidence.flatMap(entry => entry.quotes).map(({ key, ...witness }) => [key, witness]));
      assert(choice && ['approve', 'hold'].includes(choice.verdict));
      assert.equal(row.verdict, choice.verdict);
      assert.equal(row.reason, choice.reason);
      assert.equal(row.unresolvedIdentity, choice.unresolvedIdentity);
      assert.equal(row.membershipFingerprint, part.reviewCases[ordinal].canonicalMembership.fingerprint);
      assert.deepEqual(row.sourceWitnesses, choice.witnessKeys.map(key => witnesses.get(key)));
      assert([...new Set([...deck.members, deck.anchor])].every(id => row.sourceWitnesses.some(witness => witness.localId === id)));
    }
    returned = { cases: caseIds.length, exactProviderResponseSha256: capture.raw.sha256,
      componentId: id, tokensObserved: run.usage.totalTokens, cacheReadTokens: run.usage.cacheReadTokens,
      held: report.reviews.filter(row => row.verdict === 'hold').length };
  }
  auditParts.push({ partition: index + 1, cases: caseIds.length, promptBytes: prompt.length, transportBytes: transport.length, exactQuotes, promptSha256, transportSha256: routing.partSha256, returned });
}
console.log(JSON.stringify({scope: packet.scope, planFingerprint: packet.plan.fingerprint, sourcePacketSha256: sourceHash,
  alreadyCoveredCases: selectedIds.length, focusedCases: packet.reviewCaseIds.length, auditParts, approved: false}, null, 2));
