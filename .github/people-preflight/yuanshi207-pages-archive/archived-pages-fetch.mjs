import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

const directory = process.env.EXACT_PAGES_SAMPLE_DIRECTORY;
assert(directory, 'Missing exact archive sample directory');
globalThis.fetch = async address => {
  const url = new URL(address);
  assert.equal(url.origin, 'https://24histories.com');
  const slug = url.pathname.match(/^\/people\/([a-z0-9-]+)\.html$/u)?.[1];
  assert(slug || url.pathname === '/yuanshi/207', 'Unexpected audit URL: ' + url.href);
  const bytes = await readFile(join(directory, slug ? slug + '.html' : 'chapter.html'));
  const response = new Response(bytes);
  Object.defineProperty(response, 'url', { value: url.href });
  return response;
};
