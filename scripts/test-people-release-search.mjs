import assert from 'node:assert/strict';
import test from 'node:test';
import { verifyPeopleReleaseSearch } from './verify-people-release-search.mjs';

const projection = `sha256:${'a'.repeat(64)}`;
const statusRoute = '/data/people/site-status.json';
const searchRoute = '/data/people/search/';
const slug = 'wang-qianyu-cadbg3v1';
const secondSlug = 'meng-qian-56wgytj4';
const tuple = slug => [slug, 'Display name', '名', '', '', '', '', [], [], 1, '', ''];
const options = { projection, slugs: [slug, secondSlug] };

function fixture() {
  const status = { published: true, preview: false, generatedAt: '2026-12-02', people: 2, certificate: { projection } };
  const parts = ['part-001.json', 'part-002.json'].map(file => ({ file, entries: 1 }));
  const index = { v: 4, generatedAt: status.generatedAt, people: 2, parts };
  const first = { v: 4, entries: [tuple(slug)] };
  const second = { v: 4, entries: [tuple(secondSlug)] };
  const files = new Map([[statusRoute, status], [`${searchRoute}index.json`, index],
    [`${searchRoute}${parts[0].file}`, first], [`${searchRoute}${parts[1].file}`, second]]);
  const read = async route => {
    assert(files.has(route), `Missing fixture route ${route}`);
    return JSON.stringify(files.get(route));
  };
  return { status, index, first, second, read };
}

test('checks real version 4 tuple positions across search shards', async () => {
  assert.deepEqual(await verifyPeopleReleaseSearch(fixture().read, options),
    { projection, searchEntries: 2, expectedProfiles: 2 });
});

for (const [name, corrupt, error] of [
  ['formerly assumed object rows', ({ first }) => { first.entries = [{ slug }]; }, /search tuple/u],
  ['wrong projection', ({ status }) => { status.certificate.projection = null; }, /projection mismatch/u],
  ['unpublished preview', ({ status }) => { status.preview = true; }, /not published/u],
  ['mixed search rollout', ({ index }) => { index.generatedAt = 'stale'; }, /another build/u],
  ['missing shard row', ({ second }) => { second.entries = []; }, /count mismatch/u],
  ['unsafe shard path', ({ index }) => { index.parts[0].file = '../index.json'; }, /shard filename/u],
  ['duplicate slug', ({ second }) => { second.entries = [tuple(slug)]; }, /Duplicate people search slug/u],
  ['missing requested profile', ({ first }) => { first.entries = [tuple('unexpected-person')]; }, /Missing expected search profiles.*wang-qianyu/u],
]) {
  test(`fails on ${name}`, async () => {
    const data = fixture();
    corrupt(data);
    await assert.rejects(verifyPeopleReleaseSearch(data.read, options), error);
  });
}

test('fails if the published status changes while fetching shards', async () => {
  const { read, status } = fixture();
  await assert.rejects(verifyPeopleReleaseSearch(async route => {
    const bytes = await read(route);
    if (route === statusRoute) status.generatedAt = 'next-release';
    return bytes;
  }, options), /release changed during search verification/u);
});
