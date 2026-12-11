import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { verifyPeopleReleaseSearch } from './verify-people-release-search.mjs';
import { verifyPeopleReleaseLive } from './verify-people-release-live.mjs';
import { personPageHtmlHash } from './lib/people-release-web-proof.mjs';

test('runs the live verifier CLI through a symlink', () => {
  const directory = mkdtempSync(path.join(tmpdir(), 'people-release-live-test-'));
  try {
    const entry = path.join(directory, 'verify-live.mjs');
    symlinkSync(fileURLToPath(new URL('./verify-people-release-live.mjs', import.meta.url)), entry);
    const invocation = spawnSync(process.execPath, [entry], { encoding: 'utf8' });
    assert.ifError(invocation.error);
    assert.equal(invocation.status, 1, 'A CLI invocation without a receipt must fail');
    assert.match(invocation.stderr, /Usage: --receipt FILE/u);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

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

function liveFixture() {
  const origin = new URL('https://24histories.com');
  const route = '/jinshu/053';
  const profile = '/people/' + slug + '.html';
  const nested = '/people/' + secondSlug + '.html';
  const gate = { book: 'jinshu', chapter: '053', personCount: 2 };
  const data = fixture();
  const inputs = 'sha256:' + 'b'.repeat(64);
  data.status.publication = { mode: 'certified-scope' };
  Object.assign(data.status.certificate, { inputs, kind: 'certified-website-people', gates: [gate] });
  const personId = 'per_0MAAZYKG4KS7435R2V5Z';
  const nestedId = 'per_56WGYTJ4CK2KWTW889QE';
  const formerId = 'per_0123456789ABCDEFGHJK';
  const pages = new Map([[route, '<link rel="canonical" href="https://24histories.com/jinshu/053">' +
    '<p id="zh-s0001"><a href="..' + profile + '" data-person-id="' + personId + '">名</a></p>' +
    '<p id="en-s0001"><a href="..' + profile + '" data-person-id="' + personId + '">Name</a>' +
    '<sup><a href="..' + nested + '" data-nested-person-id="' + nestedId + '">Other</a></sup></p>'],
  [profile, '<link rel="canonical" href="' + new URL(profile, origin).href + '"><h1>Name</h1>'],
  [nested, '<link rel="canonical" href="' + new URL(nested, origin).href + '"><h1>Other</h1>'],
  ['/sitemap.xml', '<urlset>' + [route, profile, nested].map(p => '<url><loc>' + new URL(p, origin).href + '</loc></url>').join('') + '</urlset>']]);
  const receipt = {
    schemaVersion: 1, scope: { book: gate.book, chapter: gate.chapter }, dataQualified: true,
    qualifiedGateEvidence: [{ ...gate }],
    personTargets: [{ id: personId, slug, retiredIds: [formerId] }, { id: nestedId, slug: secondSlug, retiredIds: [] }],
    mentionTargets: [{ personId, unitId: 's0001', languages: ['zh', 'en'] }],
    nestedNameTargets: [{ personId: nestedId, unitId: 's0001', language: 'en' }],
    websiteContribution: { projection, inputs, pages: [
      { id: personId, slug, htmlSha256: personPageHtmlHash(pages.get(profile)) },
      { id: nestedId, slug: secondSlug, htmlSha256: personPageHtmlHash(pages.get(nested)) },
    ] },
  };
  const redirect = new Map([['/people/01234567.html', new URL(profile, origin).href]]);
  return { origin, route, profile, receipt, pages, redirect, data, run: () =>
    verifyPeopleReleaseLive(async p => pages.has(p) ? pages.get(p) : data.read(p),
      async p => redirect.get(p), origin, [receipt]) };
}

test('checks published chapter links, exact sealed profiles, search, sitemap and redirects to a preserved URL', async () => {
  const result = await liveFixture().run();
  assert.deepEqual(result.chapters, ['/jinshu/053']);
  assert.equal(result.profiles, 2);
  assert.equal(result.verifiedMentionTargets, 3);
  assert.equal(result.retiredRedirects, 1);
  assert.equal(result.liveContentVerified, true);
});

for (const [name, corrupt, error] of [
  ['a different certificate', ({ receipt }) => { receipt.websiteContribution.inputs = null; }, /identity inputs differ/u],
  ['changed chapter evidence', ({ data }) => { data.status.certificate.gates[0].personCount++; }, /gate evidence differs/u],
  ['a stale chapter missing a mention', ({ pages, route }) => {
    pages.set(route, pages.get(route).replace('id="zh-s0001"', 'id="zh-s0002"'));
  }, /Missing live chapter link/u],
  ['a fallback profile served with HTTP 200', ({ pages, profile }) => { pages.set(profile, '<h1>People</h1>'); }, /profile differs/u],
  ['a missing sitemap profile', ({ pages, profile }) => {
    pages.set('/sitemap.xml', pages.get('/sitemap.xml').replace(profile, '/people/other.html'));
  }, /one profile entry in sitemap/u],
  ['a duplicated sitemap profile', ({ pages, profile, origin }) => {
    pages.set('/sitemap.xml', pages.get('/sitemap.xml').replace('</urlset>', '<url><loc>' +
      new URL(profile, origin).href + '</loc></url></urlset>'));
  }, /one profile entry in sitemap/u],
  ['a certified HTML file naming a different canonical URL', ({ pages, profile, receipt }) => {
    const html = pages.get(profile).replace(profile, '/people/cache-alias.html');
    pages.set(profile, html);
    receipt.websiteContribution.pages[0].htmlSha256 = personPageHtmlHash(html);
  }, /Incorrect canonical profile URL/u],
  ['an incorrect retired redirect', ({ redirect }) => { redirect.clear(); }, /Invalid retired person redirect/u],
]) {
  test('live verification rejects ' + name, async () => {
    const f = liveFixture();
    corrupt(f);
    await assert.rejects(f.run(), error);
  });
}
