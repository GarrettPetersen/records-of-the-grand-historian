import fs from 'node:fs';
import path from 'node:path';
import { digest, ownerDirectory } from './people-chapter-owner.mjs';
import { contentUnits } from './people-content.mjs';

export const chapterIdentityCheckFields = [
  'unitChecks', 'personChecks', 'nameClaimChecks',
  'familyRelationshipChecks', 'mentionChecks', 'candidateChecks',
];

export function readChapterIdentityInventory(root, dir, job, id, source, extraction) {
  const pin = job.artifacts.find(item => item.id === id);
  if (!pin || pin.use !== 'chapter-only-source-grouped-current-native-skeletons-not-approval') {
    throw new Error('Select the current host-sealed identity inventory from the chapter manifest');
  }
  const file = path.resolve(root, pin.file);
  if (path.dirname(file) !== path.resolve(dir) || fs.realpathSync(file) !== file) {
    throw new Error('Identity inventory must be a sealed artifact in this chapter job');
  }
  const bytes = fs.readFileSync(file);
  if (bytes.length !== pin.bytes || digest(bytes) !== pin.sha256) throw new Error('Sealed identity inventory changed');

  const inventory = JSON.parse(bytes);
  const units = contentUnits(source).map(({ id, zh, en, literal, blockIndex }) => ({ id, zh, en, literal, blockIndex }));
  if (inventory.kind !== 'scope-limited-source-grouped-native-identity-inventory' ||
      inventory.scope !== job.book + '/' + job.chapter ||
      inventory.sourceHash !== digest(JSON.stringify(units)) ||
      inventory.extractionHash !== digest(JSON.stringify(extraction))) {
    throw new Error('Identity inventory does not match the current chapter source and extraction');
  }

  return {inventory, units};
}

export function chapterIdentityContracts(inventory, field) {
  const contracts = new Map();
  for (const group of inventory.pages.flat()) {
    for (const row of group[field]) {
      if (contracts.has(row.id)) throw new Error('Duplicate identity contract for ' + row.id);
      contracts.set(row.id, row);
    }
  }
  if (contracts.size !== inventory.counts[field]) throw new Error('Incomplete identity inventory for ' + field);
  return contracts;
}

export function prepareChapterIdentityAppend(root, id, role, args) {
  if (role !== 'reviewer') throw new Error('Only the independent reviewer can save identity judgments');
  if (!chapterIdentityCheckFields.includes(args.field)) throw new Error('Unknown native identity check field');
  const dir = ownerDirectory(root, id);
  const read = name => JSON.parse(fs.readFileSync(path.join(dir, name + '.json')));
  const job = read('job');
  if (job.status !== 'reviewing' || job.revision !== args.revision) {
    throw new Error('Identity writes require the current independent review revision');
  }
  const {inventory, units} = readChapterIdentityInventory(root, dir, job, args.inventory, read('source'), read('extraction'));
  const contracts = chapterIdentityContracts(inventory, args.field);

  const existing = read('identity-review')[args.field];
  if (!Array.isArray(existing)) throw new Error('Initialize the top-level identity array /' + args.field + ' before appending');
  if (existing.length !== args.expectedLength) {
    throw new Error('Identity array length changed. Use expectedLength ' + existing.length + ' at revision ' + job.revision + '.');
  }

  const seen = new Set(existing.map(row => row.id));
  const chinese = new Map(units.map(unit => [unit.id, unit.zh]));
  const records = args.judgments.map(judgment => {
    const { id, verdict, reason, evidence } = judgment;
    const contract = contracts.get(id);
    if (!contract) throw new Error('Unknown identity contract ' + id + ' in ' + args.field);
    if (seen.has(id)) throw new Error('Identity judgment already exists for ' + id + '. Use exact-before replacement.');
    if (reason.trim().length < 20) throw new Error('Provide substantive source reasoning for ' + id);
    for (const { unit, quote } of evidence) {
      if (!quote.trim() || !chinese.get(unit)?.includes(quote)) {
        throw new Error('Identity quotation for ' + id + ' must match source unit ' + unit + ' verbatim');
      }
    }
    seen.add(id);
    const { routing: _routing, ...native } = contract;
    return { ...native, verdict, reason, evidence };
  });

  return { revision: args.revision, target: 'identity-review', pointer: '/' + args.field, expectedLength: args.expectedLength, records };
}
