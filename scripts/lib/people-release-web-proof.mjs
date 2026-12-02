import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { personPageShardName } from '../../functions/lib/people-shards.js';
import { readJson } from './people-content.mjs';

export function personPageHtmlHash(html) {
  return 'sha256:' + createHash('sha256').update(html, 'utf8').digest('hex');
}

export function readChapterWebsiteProof({ outputRoot, identityInputs, gateEvidence, personTargets }) {
  const root = path.join(outputRoot, 'data', 'people');
  const { published, preview, publication, certificate } = readJson(path.join(root, 'site-status.json'));
  assert(published && !preview && publication?.mode === 'certified-scope' &&
    certificate?.kind === 'certified-website-people', 'Expected a certified production website build');
  assert.equal(certificate.inputs, identityInputs, 'Website and ebook proof inputs differ');
  assert.match(certificate.projection, /^sha256:[a-f0-9]{64}$/u, 'Missing certified website projection');
  const gates = certificate.gates.filter(gate => gate.book === gateEvidence.book && gate.chapter === gateEvidence.chapter);
  assert.deepEqual(gates, [gateEvidence], 'Website gate differs from the chapter qualification');

  const certification = { inputs: certificate.inputs, projection: certificate.projection };
  const shards = new Map();
  const pages = personTargets.map(({ id, slug }) => {
    const shardName = personPageShardName(slug);
    if (!shards.has(shardName)) {
      const shard = readJson(path.join(root, 'pages', shardName + '.json'));
      assert.equal(shard.v, 2, 'Expected a certified person page shard');
      assert.deepEqual(shard.certification, certification, 'Person page shard has a different certificate');
      shards.set(shardName, shard.pages);
    }
    const html = shards.get(shardName)[slug];
    assert(typeof html === 'string' && html.length > 0, `Missing website page for ${id} (${slug})`);
    return { id, slug, htmlSha256: personPageHtmlHash(html) };
  });
  return { ...certification, pages };
}
