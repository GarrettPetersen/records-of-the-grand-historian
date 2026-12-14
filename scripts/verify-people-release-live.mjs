#!/usr/bin/env node
import assert from 'node:assert/strict';
import { existsSync, realpathSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { load } from 'cheerio';
import { personIdSlugSuffix } from '../functions/lib/people-shards.js';
import { personPageHtmlHash } from './lib/people-release-web-proof.mjs';
import { verifyPeopleReleaseSearch } from './verify-people-release-search.mjs';

const statusRoute = '/data/people/site-status.json';
const slugPattern = /^[a-z0-9]+(?:-[a-z0-9]+)*$/u;
const hashPattern = /^sha256:[a-f0-9]{64}$/u;
const profileRoute = slug => '/people/' + slug + '.html';

export async function verifyPeopleReleaseLive(read, redirect, origin, receipts) {
  assert(receipts.length, 'Supply at least one protected website contribution receipt');
  const before = await read(statusRoute);
  const status = JSON.parse(before);
  assert(status.published === true && status.preview === false &&
    status.publication?.mode === 'certified-scope' && status.certificate?.kind === 'certified-website-people',
  'Live site is missing certified production people data');
  const { inputs, projection, gates } = status.certificate;
  const chapterRoutes = new Set();
  const profiles = new Map();
  const redirects = new Map();
  let verifiedMentionTargets = 0;

  for (const receipt of receipts) {
    const { book, chapter } = receipt.scope ?? {};
    assert(receipt.schemaVersion === 1 && receipt.dataQualified === true &&
      /^[a-z0-9_-]+$/u.test(book ?? '') && /^\d{3}$/u.test(chapter ?? ''), 'Invalid chapter receipt');
    const route = '/' + book + '/' + chapter;
    assert(!chapterRoutes.has(route), 'Duplicate receipt for ' + route);
    chapterRoutes.add(route);
    assert.equal(receipt.websiteContribution?.projection, projection, 'Live projection differs for ' + route);
    assert.equal(receipt.websiteContribution.inputs, inputs, 'Live identity inputs differ for ' + route);
    assert.deepEqual(gates.filter(g => g.book === book && g.chapter === chapter),
      receipt.qualifiedGateEvidence, 'Live gate evidence differs for ' + route);
    assert(receipt.qualifiedGateEvidence.length === 1 && receipt.personTargets?.length && receipt.mentionTargets?.length,
      'Expected a certified nonempty chapter with mentions: ' + route);
    assert.equal(receipt.websiteContribution.pages.length, receipt.personTargets.length);
    const pageProofs = new Map(receipt.websiteContribution.pages.map(page => [page.id, page]));
    const people = new Map();
    for (const person of receipt.personTargets) {
      const { id, slug, retiredIds } = person;
      assert(slugPattern.test(slug ?? '') && !people.has(id), 'Invalid or duplicate profile target for ' + route);
      const proof = pageProofs.get(id);
      assert(proof?.slug === slug && hashPattern.test(proof.htmlSha256), 'Missing exact person page proof for ' + id);
      if (profiles.has(slug)) assert.deepEqual(profiles.get(slug), proof, 'Conflicting profile proof for ' + slug);
      profiles.set(slug, proof);
      people.set(id, slug);
      for (const retired of retiredIds) {
        const from = profileRoute(personIdSlugSuffix(retired));
        const to = profileRoute(slug);
        if (redirects.has(from)) assert.equal(redirects.get(from), to, 'Conflicting retired ID ' + retired);
        redirects.set(from, to);
      }
    }

    const document = load(await read(route));
    assert.equal(document('link[rel="canonical"]').attr('href'), new URL(route, origin).href, 'Missing canonical chapter ' + route);
    const links = new Set();
    document('a[data-person-id], a[data-nested-person-id]').each((_, node) => {
      const link = document(node);
      const anchor = link.closest('[id^="zh-"], [id^="en-"]').attr('id');
      const direct = link.attr('data-person-id');
      const id = direct ?? link.attr('data-nested-person-id');
      if (people.has(id) && link.attr('href') === '..' + profileRoute(people.get(id))) {
        links.add(JSON.stringify([anchor, id, Boolean(direct)]));
      }
    });
    function verifyTarget({ unitId, personId }, language, direct) {
      assert((language === 'zh' || language === 'en') && links.has(JSON.stringify([language + '-' + unitId, personId, direct])),
        'Missing live chapter link for ' + route + '#' + language + '-' + unitId + ' to ' + personId);
      verifiedMentionTargets++;
    }
    for (const mention of receipt.mentionTargets) {
      for (const language of mention.languages) verifyTarget(mention, language, true);
    }
    for (const mention of receipt.nestedNameTargets ?? []) verifyTarget(mention, mention.language, false);
  }

  const sitemap = load(await read('/sitemap.xml'), { xmlMode: true });
  const sitemapCounts = new Map();
  for (const node of sitemap('urlset > url > loc')) {
    const url = sitemap(node).text().trim();
    sitemapCounts.set(url, (sitemapCounts.get(url) ?? 0) + 1);
  }
  for (const route of chapterRoutes) {
    assert.equal(sitemapCounts.get(new URL(route, origin).href), 1, 'Expected one chapter entry in sitemap: ' + route);
  }
  for (const [slug, proof] of profiles) {
    // The protected receipt pins the public slug. It may be an explicitly
    // preserved URL with a suffix unrelated to the current identity ID.
    const route = profileRoute(slug);
    const canonical = new URL(route, origin).href;
    assert.equal(sitemapCounts.get(canonical), 1, 'Expected one profile entry in sitemap: ' + route);
    const html = await read(route);
    assert.equal(personPageHtmlHash(html), proof.htmlSha256, 'Live profile differs from protected build: ' + route);
    const page = load(html);
    const links = page('link[rel="canonical"]');
    assert.equal(links.length, 1, 'Expected one canonical profile link: ' + route);
    assert.equal(links.attr('href'), canonical, 'Incorrect canonical profile URL: ' + route);
  }
  for (const [from, to] of redirects) {
    assert.equal(await redirect(from), new URL(to, origin).href, 'Invalid retired person redirect: ' + from);
  }
  const search = await verifyPeopleReleaseSearch(read, { projection, slugs: [...profiles.keys()] });
  assert.equal(await read(statusRoute), before, 'Certified live site changed during verification');
  return { ...search, identityInputs: inputs, chapters: [...chapterRoutes], profiles: profiles.size,
    verifiedMentionTargets, retiredRedirects: redirects.size, liveContentVerified: true };
}

const entry = process.argv[1];
if (entry && existsSync(entry) && pathToFileURL(realpathSync(entry)).href === import.meta.url) {
  const { values } = parseArgs({ options: {
    origin: { type: 'string', default: 'https://24histories.com' },
    receipt: { type: 'string', multiple: true },
  } });
  const origin = new URL(values.origin);
  assert(origin.protocol === 'https:' && origin.href === origin.origin + '/', 'Supply an HTTPS origin only');
  assert(values.receipt?.length, 'Usage: --receipt FILE [--receipt FILE ...] [--origin HTTPS_ORIGIN]');
  const receipts = await Promise.all(values.receipt.map(async file => JSON.parse(await readFile(file, 'utf8'))));
  const get = route => fetch(new URL(route, origin), { redirect: 'manual', signal: AbortSignal.timeout(25_000) });
  const read = async route => {
    const response = await get(route);
    assert.equal(response.status, 200, 'Unexpected HTTP status at ' + route);
    return response.text();
  };
  const redirect = async route => {
    const response = await get(route);
    assert.equal(response.status, 301, 'Expected a permanent redirect at ' + route);
    const location = response.headers.get('location');
    assert(location, 'Missing redirect location at ' + route);
    return new URL(location, origin).href;
  };
  console.log(JSON.stringify(await verifyPeopleReleaseLive(read, redirect, origin, receipts)));
}
