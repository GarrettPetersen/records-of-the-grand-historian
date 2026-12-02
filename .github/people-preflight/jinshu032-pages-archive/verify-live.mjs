import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import path from 'node:path';
const require = createRequire(path.join(process.cwd(), 'package.json'));
const { load } = require('cheerio');

const [mode, proofFile] = process.argv.slice(2);
assert(mode === 'baseline' || (mode === 'release' && proofFile), 'Use baseline or release QUALIFICATION_RECEIPT');
const origin = 'https://24histories.com';
const pathName = '/jinshu/032';
const unit = 's0218';
const empress = 'per_50Z2PBW3KF3E37FJCF4S';
const people = ['per_B84EAA4KDT7YN3FT5GKG', 'per_H0QGMDPGS57M4QCNATQH', 'per_7TJ3P498WR00C72P0BVG', 'per_8RSM11NSMQZ3Z2HP2QCR'].sort();
const before = "Duke Yin of Lu honored Huan's mother in a separate shrine to Zhongzi rather than beside Duke Hui's tablet.";
const after = "Duke Yin of Lu honored Huan's mother by establishing a separate shrine for Zhongzi, without including her in the offerings at Duke Hui’s temple.";
const source = '魯隱尊桓母，別考仲子之宮而不配食于惠廟。';
const sha256 = bytes => 'sha256:' + createHash('sha256').update(bytes).digest('hex');
async function get(destination) {
  const url = new URL(destination, origin);
  assert.equal(url.origin, origin);
  const response = await fetch(url, { signal: AbortSignal.timeout(15000), cache: 'no-cache', redirect: 'error' });
  assert.equal(response.status, 200, url.pathname);
  const bytes = Buffer.from(await response.arrayBuffer());
  return { text: bytes.toString('utf8'), digest: sha256(bytes) };
}
const [chapter, statusArtifact] = await Promise.all([get(pathName), get('/data/people/site-status.json')]);
const status = JSON.parse(statusArtifact.text);
assert(status.published && !status.preview && status.publication?.mode === 'certified-scope');
const gate = status.certificate.gates.find(g => g.book === 'jinshu' && g.chapter === '032');
const $ = load(chapter.text);
assert.equal($('link[rel="canonical"]').attr('href'), origin + pathName);
function witnessText(language, unitId = unit) {
  const passage = $('#' + language + '-' + unitId).clone();
  passage.find('sup.person-nested-link').remove();
  return passage.text().trim();
}
assert.equal(witnessText('zh'), source);
assert.equal(witnessText('en'), mode === 'baseline' ? before : after, 's0218 English does not match the requested generation');
assert.equal(witnessText('zh', 's0050'), '改宣城陵陽縣為廣陽縣。');
assert.equal(witnessText('en', 's0050'), "Lingyang county in Xuancheng commandery was renamed Guangyang to avoid the empress's personal name.");
const links = (language, unitId = unit) => $('#' + language + '-' + unitId + ' a.person-link').toArray();
const linkPerson = node => $(node).attr('data-person-id') ?? $(node).attr('data-nested-person-id');
const profiles = [];
if (mode === 'baseline') {
  assert.equal(gate, undefined);
  assert.equal($('a.person-link').length, 0, 'Existing chapter already has glossary links');
} else {
  const proof = JSON.parse(fs.readFileSync(proofFile));
  assert.deepEqual(proof.scope, { book: 'jinshu', chapter: '032' });
  assert.equal(proof.ebookContribution.verified, true);
  assert.equal(proof.websiteContribution.inputs, status.certificate.inputs);
  assert.equal(proof.websiteContribution.projection, status.certificate.projection);
  assert.deepEqual(proof.qualifiedGateEvidence, [gate]);
  const pageProof = new Map(proof.websiteContribution.pages.map(page => [page.id, page]));
  for (const language of ['zh', 'en']) {
    assert.deepEqual([...new Set(links(language).map(linkPerson))].sort(), people);
    assert.equal(links(language).filter(a => $(a).attr('data-nested-person-id') === 'per_8RSM11NSMQZ3Z2HP2QCR').length, 1);
    assert.equal($('#' + language + '-' + unit + ' a a').length, 0);
  }
  const targets = [...people.map(id => ({ id, unitId: unit })), { id: empress, unitId: 's0044' }];
  for (const language of ['zh', 'en']) {
    assert.equal(links(language, 's0050').filter(node => linkPerson(node) === empress).length, 0);
    const namedEmpressLinks = links(language, 's0044').filter(node => linkPerson(node) === empress);
    const expectedName = language === 'zh' ? '陵陽' : 'Lingyang';
    assert.equal(namedEmpressLinks.filter(node => $(node).text() === expectedName).length, 1);
  }
  const profileResults = await Promise.all(targets.map(async ({ id, unitId }) => {
    const { slug, htmlSha256 } = pageProof.get(id);
    const url = origin + '/people/' + slug + '.html';
    for (const node of ['zh', 'en'].flatMap(language => links(language, unitId)).filter(a => linkPerson(a) === id)) {
      assert.equal(new URL($(node).attr('href'), origin + pathName).href, url);
    }
    const profile = await get(url);
    assert.equal(profile.digest, htmlSha256, 'Live profile does not match its exact hosted HTML');
    const page = load(profile.text);
    assert.equal(page('link[rel="canonical"]').attr('href'), url);
    const anchors = new Set(page('a.person-reference-en[href], a.person-reference-zh[href]').toArray().map(a => new URL(page(a).attr('href'), url))
      .filter(h => h.origin === origin && h.pathname.replace(/\.html$/u, '') === pathName).map(h => h.hash));
    for (const language of ['zh', 'en']) assert(anchors.has('#' + language + '-' + unitId), 'Missing exact chapter backlink from ' + id + '/' + language);
    if (id === empress) {
      assert(!anchors.has('#zh-s0050') && !anchors.has('#en-s0050'), 'The county still appears as a person mention backlink');
      const supportedCitation = page('.person-fact-source a[title]').toArray().some(node =>
        page(node).attr('title').split(', ').includes('jinshu:032:s0050'));
      assert(supportedCitation, 'The reviewed namesake fact lost its source citation');
    }
    return { id, url, htmlSha256, unitId };
  }));
  profiles.push(...profileResults);
}
console.log(JSON.stringify({ checkedAt: new Date().toISOString(), mode, scope: 'jinshu/032', unit,
  chapterSha256: chapter.digest, siteStatusSha256: statusArtifact.digest, projection: status.certificate.projection,
  countyUnit: 's0050', empressNameUnit: 's0044', chapterGate: gate ?? null, chapterLinks: $('a.person-link').length, focusedLinks: { zh: links('zh').length, en: links('en').length }, profiles }, null, 2));
