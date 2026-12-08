import assert from 'node:assert/strict';
import fs from 'node:fs';
import {load} from 'cheerio';
import {personPageHtmlHash} from './scripts/lib/people-release-web-proof.mjs';

const [baselineFile, expectedProjection] = process.argv.slice(2);
assert(baselineFile && /^sha256:[a-f0-9]{64}$/.test(expectedProjection ?? ''),
  'Usage: node --input-type=module - BASELINE.json EXPECTED_PROJECTION < VERIFY.mjs');
const baseline = JSON.parse(fs.readFileSync(baselineFile, 'utf8'));
const origin = 'https://24histories.com';
const statePath = '/data/people/site-status.json';
async function get(path) {
  assert(path.startsWith('/') && !path.startsWith('//'));
  return await fetch(origin + path, {
    headers: {accept: '*/*'}, redirect: 'manual', signal: AbortSignal.timeout(18000),
  });
}
async function liveStatus() {
  const response = await get(statePath);
  assert(response.ok);
  const status = await response.json();
  assert(status.published && !status.preview && status.certificate?.projection === expectedProjection,
    'Publication projection differs from the expected production generation');
  return status;
}
const status = await liveStatus();
const preflight = baseline.projection === expectedProjection;
const gateCount = status.certificate.gates.length;
const scope = status.certificate.gates.find(row => row.book === 'liaoshi' && row.chapter === '117');
if (preflight) {
  assert.equal(gateCount, baseline.oldGateCount);
  assert.equal(scope, undefined);
} else {
  assert(gateCount >= baseline.oldGateCount + 1 && scope?.personCount === baseline.cases.length,
    'The current production certificate must include all Liaoshi 117 people');
}

const existing = baseline.cases.flatMap(row => row.priorProfile ? [{id:row.id, ...row.priorProfile}] : []);
const unrelated = baseline.earlierCandidateWindowProfiles;
const results = await Promise.all([...existing, ...unrelated].map(async entry => {
  const route = '/people/' + entry.slug + '.html';
  let current = route, response = await get(route);
  const redirected = [301, 308].includes(response.status);
  if (redirected) {
    const target = new URL(response.headers.get('location'), origin);
    assert(target.origin === origin && /^\/people\/[a-z0-9-]+\.html$/.test(target.pathname));
    current = target.pathname;
    response = await get(current);
  }
  assert(response.ok, 'Missing public profile ' + route);
  const text = await response.text(), page = load(text);
  assert.equal(page('link[rel=canonical]').attr('href'), origin + current);
  const references = new Set([...page('a.person-reference-zh,a.person-reference-en')].map(node => {
    const location = new URL(page(node).attr('href'), origin + current);
    assert.equal(location.origin, origin);
    return location.pathname.replace(/^\//, '').replace(/\.html$/, '') + location.hash;
  }));
  for (const ref of entry.references) assert(references.has(ref), entry.id + ' lost previously published source link ' + ref);
  if (preflight) assert.equal(personPageHtmlHash(text), entry.htmlSha256);
  return {id:entry.id, route, current, redirected, priorLinksPreserved:entry.references.length};
}));
await liveStatus();
console.log(JSON.stringify({preflight,projection:expectedProjection,profiles:results,
  priorLinksPreserved:results.reduce((count,row)=>count+row.priorLinksPreserved,0)}));

