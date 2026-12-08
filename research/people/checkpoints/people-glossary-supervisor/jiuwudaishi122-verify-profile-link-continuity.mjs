import assert from 'node:assert/strict';
import fs from 'node:fs';
import { load } from 'cheerio';
import { personIdSlugSuffix, personPageShardName } from './functions/lib/people-shards.js';
import { personPageHtmlHash } from './scripts/lib/people-release-web-proof.mjs';

const [baselineFile, oldStatusFile, expectedProjection] = process.argv.slice(2);
assert(baselineFile && oldStatusFile && /^sha256:[a-f0-9]{64}$/u.test(expectedProjection ?? ''),
  'Supply the chapter baseline, prior site status, and protected expected projection');
const baseline = JSON.parse(fs.readFileSync(baselineFile));
const previous = JSON.parse(fs.readFileSync(oldStatusFile));
assert.equal(previous.certificate.projection, baseline.projection);
const origin = 'https://24histories.com';
const preflight = expectedProjection === baseline.projection;

async function get(route, accept = 'application/json') {
  assert(route.startsWith('/') && !route.startsWith('//'));
  return await fetch(origin + route, { headers: { accept }, redirect: 'manual', signal: AbortSignal.timeout(15000) });
}
async function certificate() {
  const response = await get('/data/people/site-status.json');
  assert(response.ok);
  const state = await response.json();
  assert(state.published && !state.preview && state.certificate?.projection === expectedProjection,
    'Production has not reached the requested protected projection');
  return state.certificate;
}
const initial = await certificate();
const oldGates = new Map(previous.certificate.gates.map(row => [row.book + '/' + row.chapter, row]));
const newGates = new Map(initial.gates.map(row => [row.book + '/' + row.chapter, row]));
assert(!oldGates.has(baseline.scope));
if (preflight) assert(!newGates.has(baseline.scope));
else assert.equal(newGates.get(baseline.scope)?.personCount, baseline.people.length);
const gateChanges = [];
for (const [scope, before] of oldGates) {
  const after = newGates.get(scope);
  assert(after, 'A previously published chapter lost certification: ' + scope);
  if (JSON.stringify(after) !== JSON.stringify(before)) gateChanges.push(scope);
}

const shards = new Map();
const preserved = [];
for (const person of baseline.people) {
  const suffix = personIdSlugSuffix(person.id), name = personPageShardName(suffix);
  if (!shards.has(name)) {
    const response = await get('/data/people/redirects/' + name + '.json');
    assert(response.ok);
    const payload = await response.json();
    assert(payload.v === 1 && payload.redirects);
    shards.set(name, payload.redirects);
  }
  const currentSlug = shards.get(name)[suffix];
  if (!person.publishedBefore && preflight) {
    assert.equal(currentSlug, undefined);
    continue;
  }
  assert(/^[a-z0-9-]+$/u.test(currentSlug ?? ''), 'Missing canonical route for ' + person.id);
  const currentRoute = '/people/' + currentSlug + '.html';
  if (person.publishedBefore && currentSlug !== person.slug) {
    const oldRoute = '/people/' + person.slug + '.html';
    const response = await get(oldRoute, 'text/html');
    assert([301, 308].includes(response.status) && response.headers.get('location') === origin + currentRoute,
      'Earlier profile route did not redirect to its current canonical page: ' + oldRoute);
  }
  const response = await get(currentRoute, 'text/html');
  assert(response.ok, currentRoute + ' HTTP ' + response.status);
  const body = await response.text();
  const page = load(body);
  assert.equal(page('link[rel=canonical]').attr('href'), origin + currentRoute);
  const links = new Set(page('a.person-reference-zh,a.person-reference-en').map((_, link) => {
    const url = new URL(page(link).attr('href'), origin + currentRoute);
    assert.equal(url.origin, origin);
    return url.pathname.replace(/^\//u, '').replace(/\.html$/u, '') + url.hash;
  }).get());
  for (const link of person.priorBacklinks ?? []) assert(links.has(link), person.id + ' lost earlier backlink ' + link);
  if (preflight) assert.equal(personPageHtmlHash(body), person.htmlSha256);
  preserved.push({ id: person.id, priorSlug: person.slug ?? null, currentSlug,
    priorBacklinksPreserved: person.priorBacklinks?.length ?? 0 });
}
assert.deepEqual(await certificate(), initial, 'Production changed during backlink verification');
console.log(JSON.stringify({ scope: baseline.scope, preflight, projection: expectedProjection,
  priorGatesPreserved: oldGates.size, priorGatesChanged: gateChanges,
  publicProfilesVerified: preserved.length, priorBacklinksPreserved: preserved.reduce((n, row) => n + row.priorBacklinksPreserved, 0),
  profiles: preserved }, null, 2));
