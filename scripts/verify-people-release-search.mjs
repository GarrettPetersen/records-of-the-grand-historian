#!/usr/bin/env node
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

const statusRoute = '/data/people/site-status.json';
const searchRoute = '/data/people/search/';
const validSlug = slug => typeof slug === 'string' && /^[a-z0-9]+(?:-[a-z0-9]+)*$/u.test(slug);

export function peopleSearchPartEntries(shard, part) {
  assert(shard?.v === 4 && Array.isArray(shard.entries), `Invalid version 4 people search shard ${part.file}`);
  assert.equal(shard.entries.length, part.entries, `People search entry count mismatch in ${part.file}`);
  for (const entry of shard.entries) {
    assert(Array.isArray(entry) && entry.length >= 12 && validSlug(entry[0]),
      `Invalid version 4 people search tuple in ${part.file}`);
  }
  return shard.entries;
}

export async function verifyPeopleReleaseSearch(read, { projection, slugs }) {
  assert.match(projection ?? '', /^sha256:[a-f0-9]{64}$/u, 'An exact release projection is required');
  assert(slugs?.length && slugs.every(validSlug), 'Supply at least one valid expected person slug');
  const statusBytes = await read(statusRoute);
  const status = JSON.parse(statusBytes);
  assert(status.published === true && status.preview === false, 'People release is not published');
  assert.equal(status.certificate?.projection, projection, 'People release projection mismatch');
  const index = JSON.parse(await read(`${searchRoute}index.json`));
  assert(index.v === 4 && Array.isArray(index.parts), 'Invalid version 4 people search index');
  assert(typeof status.generatedAt === 'string' && status.generatedAt, 'Missing people release generation');
  assert.equal(index.generatedAt, status.generatedAt, 'People search index belongs to another build');
  assert.equal(index.people, status.people, 'People search and release counts differ');

  const files = new Set();
  const found = new Set();
  for (const part of index.parts) {
    assert(typeof part?.file === 'string' && /^part-\d+\.json$/u.test(part.file) && !files.has(part.file),
      'Invalid or duplicate people search shard filename');
    files.add(part.file);
    for (const [slug] of peopleSearchPartEntries(JSON.parse(await read(`${searchRoute}${part.file}`)), part)) {
      assert(!found.has(slug), `Duplicate people search slug ${slug}`);
      found.add(slug);
    }
  }
  assert.equal(found.size, index.people, 'People search index count mismatch');
  const missing = [...new Set(slugs)].filter(slug => !found.has(slug));
  assert.equal(missing.length, 0, `Missing expected search profiles: ${missing.join(', ')}`);
  assert.equal(await read(statusRoute), statusBytes, 'People release changed during search verification');
  return { projection, searchEntries: found.size, expectedProfiles: new Set(slugs).size };
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  const { values } = parseArgs({ options: {
    root: { type: 'string' }, origin: { type: 'string' }, projection: { type: 'string' },
    slug: { type: 'string', multiple: true },
  } });
  assert(Boolean(values.root) !== Boolean(values.origin), 'Supply --root DIRECTORY or --origin HTTPS_URL');
  let read;
  if (values.root) {
    read = route => readFile(path.join(values.root, route.slice(1)), 'utf8');
  } else {
    const origin = new URL(values.origin);
    assert(origin.protocol === 'https:' && origin.href === `${origin.origin}/`, 'Supply an HTTPS origin only');
    read = async route => {
      const response = await fetch(new URL(route, origin), { redirect: 'error', signal: AbortSignal.timeout(25_000) });
      assert(response.ok, `Cannot read ${route} (${response.status})`);
      return response.text();
    };
  }
  console.log(JSON.stringify(await verifyPeopleReleaseSearch(read, { projection: values.projection, slugs: values.slug })));
}
