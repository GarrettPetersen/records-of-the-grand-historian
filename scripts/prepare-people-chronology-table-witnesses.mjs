#!/usr/bin/env node
import { parseArgs } from 'node:util';
import { contentUnits, REPO_ROOT, sha256, validateUnitIds } from './lib/people-content.mjs';
import { validateDateAuditScope } from './lib/people-date-audit.mjs';
import { gitIdentitySnapshot } from './lib/people-pinned-identity-source.mjs';

const usage = 'Usage: node scripts/prepare-people-chronology-table-witnesses.mjs --revision FULL_SHA --book BOOK --chapter NNN --cell ID --cell ID [--cell ID ...]';
const { values: { revision, book, chapter, cell, help } } = parseArgs({
  options: {
    revision: { type: 'string' },
    book: { type: 'string' },
    chapter: { type: 'string' },
    cell: { type: 'string', multiple: true, default: [] },
    help: { type: 'boolean' },
  },
});

if (help) {
  console.log(usage);
} else {
  if (!book || !chapter || !revision || cell.length < 2 || cell.length > 16 || new Set(cell).size !== cell.length) {
    throw new Error(usage + '\nSelect two to sixteen distinct cells from one body row.');
  }
  validateDateAuditScope(book, chapter);
  const source = gitIdentitySnapshot(REPO_ROOT, revision);
  const file = `data/${book}/${chapter}.json`;
  const document = source.json(file);
  const units = contentUnits(document);
  validateUnitIds(units, `${book}/${chapter}`);
  const byId = new Map(units.map(unit => [unit.id, unit]));
  const selection = cell.map(id => byId.get(id));
  if (selection.some(unit => unit?.kind !== 'table-body-cell' || !unit.zh.trim())) {
    throw new Error('Select existing, nonempty table body cells.');
  }
  const row = selection[0].blockIndex;
  if (document.content[row].type !== 'table_row' || selection.some(unit => unit.blockIndex !== row)) {
    throw new Error('Selected cells must all be in the same table body row.');
  }
  const references = selection.sort((a, b) => a.itemIndex - b.itemIndex).map(unit => ({
    kind: 'chapter', book, chapter, unit: unit.id, quote: unit.zh, sourceHash: sha256(unit.zh),
  }));
  const output = JSON.stringify({
    sourceRevision: source.revision,
    sourceBlob: source.regular(file).oid,
    rowBlockIndex: row,
    references,
  }, null, 2);
  if (Buffer.byteLength(output) > 16_000) {
    throw new Error('Selected table cells exceed the 16,000-byte evidence limit.');
  }
  console.log(output);
}
