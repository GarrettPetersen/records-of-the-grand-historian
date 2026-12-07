import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createHash } from 'node:crypto';
import { registerHooks } from 'node:module';
import { execFileSync } from 'node:child_process';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { performance } from 'node:perf_hooks';

const root = resolve('.');
const home = dirname(fileURLToPath(import.meta.url));
const mode = process.argv[2];
const master = '5e9fbbce2b7709e8bfd55f320e89f359fa80d7e3';
const changes = new Set(execFileSync('git', ['diff','--name-only','-z',master,'--','scripts','data'], {encoding:'utf8'}).split('\0'));
const affected = new Set(['scripts/lib/people-corpus-reader.mjs','scripts/lib/people-validated-chapter.mjs']);
registerHooks({load(url,context,next) {
  if (!url.startsWith('file:')) return next(url,context);
  const name = relative(root,fileURLToPath(url));
  if (mode === 'candidate' && affected.has(name)) return {format:'module',source:fs.readFileSync(join(home,name)),shortCircuit:true};
  if ((affected.has(name) || changes.has(name)) && name.endsWith('.mjs')) {
    return {format:'module',source:execFileSync('git',['show',master + ':' + name]),shortCircuit:true};
  }
  return next(url,context);
}});

const { loadPinnedPeopleChapter } = await import(pathToFileURL(join(root,'scripts/lib/people-corpus-reader.mjs')).href);
const { loadProperNounMatcher } = await import(pathToFileURL(join(root,'scripts/lib/people-candidates.mjs')).href);
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const read = fs.readFileSync.bind(fs);
const tracked = execFileSync('git',['ls-tree','-r','--name-only','-z',master,'data/people/extractions'],{encoding:'utf8'}).split('\0');
const variants = new Map([[1,[]],[2,[]]]);
for (const name of tracked) {
  if (!name.endsWith('.json') || changes.has(name)) continue;
  const [,book,chapter] = /^data\/people\/extractions\/([^/]+)\/(\d{3})\.json$/u.exec(name) ?? [];
  if (!book) continue;
  const source = `data/${book}/${chapter}.json`;
  if (changes.has(source) || !fs.existsSync(source)) continue;
  const size = fs.statSync(name).size + fs.statSync(source).size;
  if (size > 500000) continue;
  const version = JSON.parse(read(name)).schemaVersion;
  if (variants.has(version)) variants.get(version).push({book,chapter,file:resolve(name),source:resolve(source),size,version});
}
for (const variant of variants.values()) variant.sort((left,right) => left.size - right.size);
const pins = [...variants.values()].flatMap(rows => {
  const take = Math.min(28, rows.length);
  return rows.filter((_,i) => new Set(Array.from({length:take},(_,j)=>Math.floor((j+.5)*rows.length/take))).has(i));
}).map(pin => ({...pin,sourceHash:hash(read(pin.source)),extractionHash:hash(read(pin.file))}));
assert(pins.length >= 20, JSON.stringify([...variants].map(([version, rows]) => [version,rows.length])));
const pinnedFiles = new Set(pins.flatMap(({file,source}) => [file,source]));
const matcher = loadProperNounMatcher();
const passes = [];
for (let i=0;i<3;i+=1) {
  let reads = 0;
  fs.readFileSync = (name,...args) => {
    if (typeof name==='string' && pinnedFiles.has(name)) reads+=1;
    return read(name,...args);
  };
  const digests = [];
  let elapsed = 0;
  try {
    for (const pin of pins) {
      const start = performance.now();
      const result = loadPinnedPeopleChapter(pin,matcher);
      elapsed += performance.now() - start;
      digests.push({chapter:`${pin.book}:${pin.chapter}`,version:pin.version,
        digest:hash(JSON.stringify({...result,localPeople:[...result.localPeople]}))});
    }
  } finally { fs.readFileSync = read; }
  assert.equal(reads,pins.length*(mode==='candidate'?2:6));
  passes.push({reads,ms:Math.round(elapsed),digests});
}
console.log(JSON.stringify({mode,sourceRevision:master,count:pins.length,passes},null,2));
