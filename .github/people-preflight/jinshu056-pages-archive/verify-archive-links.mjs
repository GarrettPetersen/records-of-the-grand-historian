import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createHash } from 'node:crypto';
import { load } from 'cheerio';

const origin = 'https://24histories.com';
const expectations = {
  'jinshu/032': { input: 'sha256:41d2921976eed97764672fa2920ce589e96e03937b20b3a83f45ded932693a0b',
    profiles: 182, links: 826, nested: 2 },
  'jinshu/056': { input: 'sha256:7ea51df111dc98c986e6da5cfb2c51af8f3f7ef75cca408cca8d1ea7a2475129',
    profiles: 154, links: 598, nested: 0 },
};
const statusRoute = '/data/people/site-status.json';
const empressDu = 'per_50Z2PBW3KF3E37FJCF4S';
const digest = bytes => 'sha256:' + createHash('sha256').update(bytes).digest('hex');
const linkSelector = 'a[data-person-id], a[data-nested-person-id]';
const profileRoute = slug => '/people/' + slug + '.html';

function appearance(document, link, anchor) {
  const direct = document(link).attr('data-person-id');
  const nested = document(link).attr('data-nested-person-id');
  assert(Boolean(direct) !== Boolean(nested), 'A link must have exactly one person ID');
  assert(/^(zh|en)-/u.test(anchor), 'Missing source anchor for person link');
  const label = document(link).text();
  return { anchor, id: direct ?? nested, nested: Boolean(nested),
    label: anchor.startsWith('zh-') ? label.replace(/\s/gu, '') : label };
}

export function expectedJinshuAppearances(input) {
  const expectation = expectations[input.scope];
  assert(expectation, 'Unexpected release scope');
  const profileRows = input.scope === 'jinshu/032' ? input.proof.website.profiles : input.proof.website.profileEvidence;
  const profileHashes = new Map(profileRows.map(row => [row.id, row]));
  assert.equal(profileRows.length, expectation.profiles);
  const targets = new Map(input.contribution.personTargets.map(row => [row.id, row.slug]));
  assert.equal(profileHashes.size, expectation.profiles);
  assert.equal(targets.size, expectation.profiles);
  for (const [id, row] of profileHashes) {
    assert.equal(row.slug, targets.get(id));
    assert.match(row.sha256, /^[a-f0-9]{64}$/u);
  }
  const expected = input.marks.flatMap(({ unitId, language, html }) => {
    const document = load(html);
    return document(linkSelector).toArray().map(link => {
      const item = appearance(document, link, `${language}-${unitId}`);
      assert(targets.has(item.id));
      assert.equal(document(link).attr('href'), 'glossary-001.xhtml#person-' + item.id);
      return item;
    });
  });
  assert.equal(expected.length, expectation.links);
  assert.equal(expected.filter(row => row.nested).length, expectation.nested);
  return { expected, profileHashes };
}

export function verifyJinshuChapterLinks(document, expected, profileHashes, route) {
  const actual = document(linkSelector).toArray().map(link => {
    const anchor = document(link).closest('[id^="zh-"], [id^="en-"]').attr('id');
    const item = appearance(document, link, anchor);
    const profile = profileHashes.get(item.id);
    assert(profile, 'Unknown person ID ' + item.id);
    assert.equal(new URL(document(link).attr('href'), origin + route).href, origin + profileRoute(profile.slug));
    return item;
  });
  const serialize = rows => rows.map(row => JSON.stringify(row)).sort();
  const expectedKeys = serialize(expected), actualKeys = serialize(actual);
  const counts = new Map();
  for (const key of expectedKeys) counts.set(key, (counts.get(key) ?? 0) + 1);
  for (const key of actualKeys) counts.set(key, (counts.get(key) ?? 0) - 1);
  const differences = [...counts].filter(([, count]) => count);
  assert(differences.length === 0, 'Live links differ from reviewed appearances: ' + JSON.stringify(differences.slice(0, 8)));
  return actual.length;
}

function jinshuPassageBacklinks(page, profileUrl, route) {
  return new Set(page('a.person-reference-en, a.person-reference-zh').toArray().map(node => {
    const target = new URL(page(node).attr('href'), profileUrl);
    return target.origin === origin && [route, route + '.html'].includes(target.pathname) ? target.hash.slice(1) : null;
  }).filter(Boolean));
}


const [archiveFile, inputFile, sample] = process.argv.slice(2);
const inputBytes = fs.readFileSync(inputFile);
const input = JSON.parse(inputBytes);
assert.equal(input.scope,'jinshu/056');
assert.equal(digest(inputBytes),expectations[input.scope].input);
const archive=JSON.parse(fs.readFileSync(archiveFile));
assert.equal(archive.qualificationProjection,input.proof.website.projection);
assert.deepEqual(archive.gate,input.proof.website.gate);
const route='/'+input.scope;
const chapter=fs.readFileSync(sample+'/chapter.html');
assert.equal(digest(chapter),'sha256:'+archive.chapterHtmlSha256);
const document=load(chapter.toString('utf8'));
assert.equal(document('link[rel="canonical"]').attr('href'),origin+route);
const {expected,profileHashes}=expectedJinshuAppearances(input);
const links=verifyJinshuChapterLinks(document,expected,profileHashes,route);
const byPerson=Map.groupBy(expected,item=>item.id);
let backlinks=0;
for(const [id,profile] of profileHashes){
  const path=profileRoute(profile.slug);
  const bytes=fs.readFileSync(sample+'/'+profile.slug+'.html');
  assert.equal(digest(bytes),'sha256:'+profile.sha256);
  assert.equal(archive.profileHtmlSha256[profile.slug],profile.sha256);
  const page=load(bytes.toString('utf8'));
  assert.equal(page('link[rel="canonical"]').attr('href'),origin+path);
  const anchors=jinshuPassageBacklinks(page,origin+path,route);
  for(const anchor of new Set((byPerson.get(id)??[]).map(item=>item.anchor))){
    assert(anchors.has(anchor),'Missing reciprocal mention '+id+' '+anchor);
    backlinks++;
  }
}
assert.equal(links,598);
assert.equal(backlinks,543);
assert.equal(profileHashes.size,154);
console.log(JSON.stringify({scope:input.scope,revision:archive.revision,projection:archive.projection,
  chapterSha256:archive.chapterHtmlSha256,links,backlinks,profiles:profileHashes.size}));
