import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { registerHooks } from 'node:module';
import { pathToFileURL } from 'node:url';

const [batch, epoch, ...extra] = process.argv.slice(2);
assert(['1024', '4096'].includes(batch) && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/u.test(epoch) && !extra.length,
  'Pass the diagnostic batch size and a common catalog timestamp');
const file = path.resolve('scripts/compile-people-catalog.mjs');
const url = pathToFileURL(file).href;
let source = fs.readFileSync(file, 'utf8');
for (const [pattern, replacement] of [
  ['const maxBatchPeople = 1024;', 'const maxBatchPeople = ' + batch + ';'],
  ['generatedAt: new Date().toISOString(),', 'generatedAt: ' + JSON.stringify(epoch) + ','],
]) {
  assert.equal(source.split(pattern).length, 2, 'Pinned compile hook no longer has a unique match: ' + pattern);
  source = source.replace(pattern, replacement);
}
registerHooks({ load(href, context, nextLoad) {
  return href === url ? { format: 'module', source, shortCircuit: true } : nextLoad(href, context);
} });
process.argv = [process.execPath, file];
await import(url);
