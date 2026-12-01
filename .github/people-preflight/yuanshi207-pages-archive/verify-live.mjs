import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import path from 'node:path';

const require = createRequire(path.join(process.cwd(), 'package.json'));
const { load } = require('cheerio');
const [fixtureFile, mode] = process.argv.slice(2);
assert.ok(fixtureFile && ['baseline', 'corrected'].includes(mode), 'Supply the pinned scope and baseline or corrected');
const fixtureBytes = fs.readFileSync(fixtureFile);
const fixture = JSON.parse(fixtureBytes);
assert.equal(fixture.scope, 'yuanshi/207');
assert.equal(fixture.rows.length, 15);
const origin = 'https://24histories.com';
const sha256 = value => 'sha256:' + createHash('sha256').update(value).digest('hex');
const chapterUrl = origin + '/yuanshi/207';

async function get(url) {
  const response = await fetch(url, { signal: AbortSignal.timeout(15000), cache: 'no-cache' });
  assert.equal(response.status, 200, url);
  assert.equal(new URL(response.url).origin, origin);
  const bytes = Buffer.from(await response.arrayBuffer());
  return { $: load(bytes.toString('utf8')), sha256: sha256(bytes) };
}

const chapter = await get(chapterUrl);
const controls = {};
for (const [name, canonical] of [['tieShi', 'per_52T0ZA2FPRY9GVBV0N55'], ['princeOfJin', 'per_90012S815ZSR4M29Z8SQ']]) {
  const link = chapter.$('#en-s0095 a.person-link').toArray().find(node => chapter.$(node).attr('data-person-id') === canonical);
  assert.ok(link, `Missing accession passage link for ${name}`);
  const url = new URL(chapter.$(link).attr('href'), chapterUrl);
  assert.equal(url.origin, origin);
  const profile = await get(url);
  const { $ } = profile;
  const hasBorrowedOrGenuineDate = $('.person-fact-date-source').toArray().some(node => {
    if ($(node).text().trim() !== fixture.controls.accessionDay) return false;
    return $(node).closest('li').find('.person-fact-source a').toArray().some(a =>
      ($(a).attr('title') ?? '').split(', ').includes('yuanshi:207:s0095'));
  });
  controls[name] = { url: url.href, sha256: profile.sha256,
    passed: name === 'princeOfJin' || mode === 'baseline' ? hasBorrowedOrGenuineDate : !hasBorrowedOrGenuineDate };
}
const profiles = [];
for (let offset = 0; offset < fixture.rows.length; offset += 4) {
  profiles.push(...await Promise.all(fixture.rows.slice(offset, offset + 4).map(async entry => {
    const url = new URL(entry.href);
    assert.equal(url.origin, origin);
    assert.match(url.pathname, /^\/people\/[a-z0-9-]+\.html$/u);
    const profile = await get(url);
    const { $ } = profile;
    const pathOf = (href, base) => new URL(href, base).pathname.replace(/\.html$/u, '');
    const deathHeading = $('#life-and-dates h3').filter((_, node) => $(node).text().trim() === 'Death');
    const localDeaths = deathHeading.next('ul').children('li').toArray().flatMap(node => {
      const row = $(node);
      const local = row.find('.person-fact-source a[href]').toArray().filter(a => pathOf($(a).attr('href'), url) === '/yuanshi/207');
      if (!local.length) return [];
      const evidence = local.flatMap(a => ($(a).attr('title') ?? '').split(', ').filter(ref => ref.startsWith('yuanshi:207:')));
      return [{ sourceDate: row.find('.person-fact-date-source').text().trim(), cause: row.find('.person-fact-detail').text().trim(),
        evidence }];
    });
    const mention = (id) => chapter.$('#' + id).find('a.person-link[href]').toArray().some(node => {
      const a = chapter.$(node);
      return a.attr('data-person-id') === entry.canonicalPersonId && pathOf(a.attr('href'), chapterUrl) === pathOf(url, url);
    });
    const backlinks = $('a[href]').toArray().map(node => new URL($(node).attr('href'), url)).some(location =>
      pathOf(location, url) === '/yuanshi/207' && ['#zh-s0094', '#en-s0094'].includes(location.hash));
    const checks = {
      canonical: $('link[rel="canonical"]').attr('href') === entry.href,
      chineseMention: mention('zh-s0094'), englishMention: mention('en-s0094'), reciprocalBacklink: backlinks,
    };
    const copiedAccessionDeath = localDeaths.some(row => row.sourceDate === fixture.controls.accessionDay &&
      /executed with Tie Shi faction/iu.test(row.cause));
    if (mode === 'baseline') checks.oldClaimDetected = copiedAccessionDeath;
    else {
      checks.copiedDateRemoved = !copiedAccessionDeath;
      checks.localDeathCount = localDeaths.length === entry.expected.deathClaims.length;
      checks.supportedDeathContext = entry.expected.deathClaims.every(claim =>
        localDeaths.some(row => row.sourceDate === (claim[2].dateContext?.sourceDate?.text ?? '') &&
          claim[4].every(unit => row.evidence.includes('yuanshi:207:' + unit))));
    }
    return { person: entry.person, url: entry.href, sha256: profile.sha256, checks, localDeaths };
  })));
}

const failedProfiles = profiles.filter(profile => Object.values(profile.checks).some(ok => !ok));
console.log(JSON.stringify({ at: new Date().toISOString(), mode, fixtureSha256: sha256(fixtureBytes), chapterSha256: chapter.sha256,
  controls, profiles, passed: profiles.length - failedProfiles.length, failed: failedProfiles.length }, null, 2));
if (failedProfiles.length || Object.values(controls).some(control => !control.passed)) process.exitCode = 1;
