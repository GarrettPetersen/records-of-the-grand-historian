import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { REPO_ROOT } from './people-content.mjs';

export function stableJson(value) {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(',')}]`;
  if (value && typeof value === 'object') return `{${Object.keys(value).sort().map(key =>
    `${JSON.stringify(key)}:${stableJson(value[key])}`).join(',')}}`;
  return JSON.stringify(value);
}

export function peopleDigest(value) {
  const hash = crypto.createHash('sha256');
  // Keep the legacy stableJson byte representation, without materializing a
  // catalog-sized string (V8 strings have a hard length limit independent of RAM).
  let pending = [];
  let pendingLength = 0;
  const flush = () => {
    if (pendingLength) hash.update(pending.join(''));
    pending = [];
    pendingLength = 0;
  };
  const emit = text => {
    if (text.length >= 65_536) {
      flush();
      hash.update(text);
    } else {
      pending.push(text);
      pendingLength += text.length;
      if (pendingLength >= 65_536) flush();
    }
  };
  const visit = (item, context = 'root') => {
    if (Array.isArray(item)) {
      emit('[');
      for (let index = 0; index < item.length; index += 1) {
        if (index) emit(',');
        visit(item[index], 'array');
      }
      emit(']');
    } else if (item && typeof item === 'object') {
      emit('{');
      const keys = Object.keys(item).sort();
      for (let index = 0; index < keys.length; index += 1) {
        if (index) emit(',');
        const key = keys[index];
        emit(JSON.stringify(key));
        emit(':');
        visit(item[key], 'object');
      }
      emit('}');
    } else {
      const text = JSON.stringify(item);
      // Preserve stableJson's historical interpolation/join behavior even for
      // non-JSON undefined entries. Root undefined still fails loudly.
      if (text !== undefined) emit(text);
      else if (context === 'object') emit('undefined');
      else if (context === 'root') hash.update(text);
    }
  };
  visit(value);
  flush();
  return `sha256:${hash.digest('hex')}`;
}

// A global identity generation is reusable only while every input that could
// change identity membership or candidate ambiguity is unchanged. Hash bytes,
// inventories and code; mtime and catalog.generatedAt are not evidence pins.
function identityInputFiles(root) {
  const files = [];
  const visit = (relative, select) => {
    const directory = path.join(root, relative);
    if (!fs.existsSync(directory)) throw new Error(`Missing identity input directory ${relative}`);
    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
      const item = path.join(relative, entry.name);
      if (entry.isDirectory()) visit(item, select);
      else if (entry.isFile() && select(item)) files.push(item);
      else if (entry.isSymbolicLink()) throw new Error(`Identity input must be a regular file: ${item}`);
    }
  };
  visit('scripts', file => /\.(?:mjs|js)$/u.test(file));
  for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
    if (entry.isFile() && /\.(?:mjs|js)$/u.test(entry.name)) files.push(entry.name);
  }
  for (const entry of fs.readdirSync(path.join(root, 'data'), { withFileTypes: true })) {
    if (!entry.isDirectory() || entry.name === 'people') continue;
    const relative = path.join('data', entry.name);
    for (const name of fs.readdirSync(path.join(root, relative))) {
      if (/^\d{3}\.json$/u.test(name)) files.push(path.join(relative, name));
    }
  }
  for (const directory of ['extractions', 'resolutions', 'curation', 'chronology', 'schema']) {
    visit(path.join('data', 'people', directory), file => file.endsWith('.json'));
  }
  if (fs.existsSync(path.join(root, 'data/people/identity-reviews'))) visit('data/people/identity-reviews', file => file.endsWith('.json'));
  files.push('data/people/config.json', 'data/glossary.json', 'package.json');
  return files.sort();
}

function fingerprintInputFiles(root, files) {
  // Rechecking the seal runs alongside the resident compiled catalog. Reuse one
  // bounded buffer rather than allocating a whole-file Buffer for every input;
  // external-memory pressure can otherwise force repeated full-heap collections.
  const buffer = Buffer.allocUnsafe(64 * 1024);
  return peopleDigest(files.map(file => {
    const digest = crypto.createHash('sha256');
    const fd = fs.openSync(path.join(root, file), 'r');
    try {
      let bytes;
      while ((bytes = fs.readSync(fd, buffer, 0, buffer.length, null)) !== 0) {
        digest.update(buffer.subarray(0, bytes));
      }
    } finally {
      fs.closeSync(fd);
    }
    return [file.split(path.sep).join('/'), digest.digest('hex')];
  }));
}

export function identityInputSeal(root = REPO_ROOT) {
  return fingerprintInputFiles(root, identityInputFiles(root));
}

// A renderer may keep the certificate it just qualified while writing output.
// Recheck all qualification bytes, including holds and the generated inputs,
// before accepting that output. Do not issue certificates from this hash.
export function websiteQualificationInputSeal(root = REPO_ROOT) {
  const files = identityInputFiles(root);
  const generated = 'data/people/generated';
  for (const file of ['catalog.json', 'site-index.json']) {
    files.push(path.join(generated, file));
    const manifest = JSON.parse(fs.readFileSync(path.join(root, generated, file)));
    if (!manifest.shards) continue;
    for (const parts of Object.values(manifest.shards)) for (const part of parts) {
      const shard = path.resolve(root, generated, part.file);
      if (!shard.startsWith(`${path.resolve(root, generated)}${path.sep}`)) {
        throw new Error(`Qualification shard escapes its manifest directory: ${part.file}`);
      }
      files.push(path.relative(root, shard));
    }
  }
  files.push(path.join(generated, 'catalog.json.identity-seal.json'));
  const visit = directory => {
    if (!fs.existsSync(path.join(root, directory))) return;
    for (const entry of fs.readdirSync(path.join(root, directory), { withFileTypes: true })) {
      const file = path.join(directory, entry.name);
      if (entry.isDirectory()) visit(file);
      else if (entry.isFile() && file.endsWith('.json')) files.push(file);
      else if (entry.isSymbolicLink()) throw new Error(`Qualification input must be a regular file: ${file}`);
    }
  };
  for (const directory of ['data/people/date-audits', 'data/people/editorial-decisions']) visit(directory);
  return fingerprintInputFiles(root, files.sort());
}

// Recording a retained-identity review changes publication authority, not name
// retrieval or accepted canonical membership. Reuse the immutable index then.
export function identityDossierInputs(root = REPO_ROOT) {
  return fingerprintInputFiles(root, identityInputFiles(root).filter(file =>
    !file.split(path.sep).join('/').startsWith('data/people/identity-reviews/')));
}

export function assertIdentitySeal(seal, catalog, siteIndex, currentInputs) {
  if (seal?.schemaVersion !== 2 || seal.kind !== 'people-accepted-identity-seal' ||
      seal.inputs !== currentInputs || seal.catalog !== peopleDigest(catalog) ||
      seal.siteIndex !== peopleDigest(siteIndex) || seal.identityReviews !== peopleDigest(catalog.identityReviewByChapter)) {
    throw new Error('Missing, stale or invalid accepted identity seal; rerun people:catalog');
  }
}
