import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync, writeFileSync, mkdtempSync, rmSync, existsSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import Ajv2020 from 'ajv/dist/2020.js';
import { personClaimReception, personReceptionErrors } from './lib/people-reception.mjs';
import { reconcileRetrospectiveValue } from './lib/people-reception-reconciliation.mjs';
import { dateAuditDiagnostics, dateAuditItems } from './lib/people-date-audit.mjs';
import { personLifeSummary, representativePersonYear } from './lib/people-presentation.mjs';
import { personDetailClaimSections } from './generate-people-pages.mjs';
import { validateClaimVocabulary } from './validate-people-extraction.mjs';
import { deathOnlyChronology } from './lib/people-date-values.mjs';

const year = value => ({ era: 'AD', year: value, precision: 'year' });
const reception = {
  id: 'c1', predicate: 'event-participation',
  value: { kind: 'retrospective-reference', role: 'honoree', dateContext: {
    sourceDate: { text: 'dated later commemoration' }, westernYear: year(320),
  } }, evidence: ['s1'],
};

test('only explicit reception semantics classify a claim', () => {
  assert.equal(personClaimReception(reception), 'retrospective');
  assert.equal(personClaimReception({ value: { kind: 'retrospective-reference' } }), 'retrospective');
  assert.equal(personClaimReception({ value: { receptionType: 'posthumous' } }), 'retrospective');
  assert.equal(personClaimReception({ value: { action: 'posthumous-commemoration' } }), 'retrospective');
  assert.equal(personClaimReception({ value: { westernYear: year(1200), note: 'possibly posthumous' } }), null);
  assert.equal(personClaimReception({ predicate: 'name', value: { kind: 'posthumous-name' } }), null);
});

test('validation rejects reception as living attestation and removed categories', () => {
  assert.deepEqual(personReceptionErrors(reception), []);
  assert.match(personReceptionErrors({ ...reception, predicate: 'attestation' }).join(), /not life events/);
  for (const value of ['posthumous', 'alive', null, {}, []]) {
    assert.match(personReceptionErrors({ value: { receptionType: value } }).join(), /must be retrospective/);
  }
  for (const kind of ['posthumous-reference', 'posthumous-commemoration']) {
    assert.match(personReceptionErrors({ predicate: 'event-participation', value: { kind } }).join(), /Removed posthumous/);
    assert.match(personReceptionErrors({ predicate: 'honor', value: { kind } }).join(), /Removed posthumous/);
    const actionOnly = { id: 'obsolete-action', predicate: 'honor', value: { action: kind } };
    assert.match(personReceptionErrors(actionOnly).join(), /Removed posthumous/);
    const actionErrors = [];
    validateClaimVocabulary(actionOnly, {}, actionErrors);
    assert.ok(actionErrors.some(error => error.includes('Removed posthumous')));
    assert.ok(dateAuditDiagnostics({ items: [actionOnly] }).some(item => item.problem.includes('Removed posthumous')));
  }
  assert.deepEqual(personReceptionErrors({ predicate: 'name', value: { kind: 'posthumous-name' } }), []);
  assert.deepEqual(personReceptionErrors({ predicate: 'honor', value: { action: 'received posthumous honors' } }), []);
  assert.deepEqual(personReceptionErrors({ predicate: 'honor', value: { action: 'retrospective-reference' } }), []);
  const errors = [];
  validateClaimVocabulary({ ...reception, predicate: 'attestation' }, {}, errors);
  assert.ok(errors.some(error => error.includes('not life events')));
  assert.ok(dateAuditDiagnostics({ items: [{ ...reception, predicate: 'attestation' }] })
    .some(item => item.problem.includes('not life events')));
});

test('invalid legacy reception cannot turn a later date into living chronology during recovery', () => {
  const death = { predicate: 'death', value: { westernYear: year(220) } };
  for (const value of [{ kind: 'posthumous-reference' }, { kind: 'posthumous-commemoration' },
    { receptionType: 'posthumous' }, { action: 'posthumous-reference' }]) {
    const later = { predicate: 'event-participation', value: { ...value, westernYear: year(320) } };
    assert.equal(deathOnlyChronology([death, later]), true);
  }
});

test('explicit reconciliation converts obsolete action labels without changing the supplied evidence', () => {
  for (const action of ['posthumous-reference', 'posthumous-commemoration']) {
    const submitted = { action, dateContext: { westernYear: year(320) } };
    const reconciled = reconcileRetrospectiveValue(submitted);
    assert.deepEqual(reconciled, { action: 'retrospective-reference', dateContext: submitted.dateContext });
    assert.equal(submitted.action, action);
    assert.deepEqual(personReceptionErrors({ predicate: 'honor', value: reconciled }), []);
  }
});

test('compact submission normalization reports known repairs and retains strict validation', t => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'reception-submission-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const fixture = JSON.parse(readFileSync(new URL('../data/people/extractions/beiqishu/005.json', import.meta.url)));
  const index = fixture.claims.findIndex(row => row[2]?.kind === 'retrospective-reference');
  assert(index >= 0, 'The reception submission fixture requires an approved retrospective claim');
  const label = fixture.claims[index][2];
  label.kind = 'posthumous-reference';
  label.action = 'posthumous-commemoration';
  label.receptionType = 'posthumous';
  const input = path.join(root, 'submitted.json'), output = path.join(root, 'validated.json');
  const bytes = JSON.stringify(fixture);
  writeFileSync(input, bytes);
  const command = fileURLToPath(new URL('./validate-people-extraction.mjs', import.meta.url));
  const run = args => spawnSync(process.execPath, [command, ...args], { encoding: 'utf8' });
  assert.notEqual(run([input]).status, 0);
  const normalized = run([input, '--normalize', '--out', output]);
  assert.equal(normalized.status, 0, normalized.stderr);
  assert.match(normalized.stdout, /Reconciled compact reception labels/);
  assert.equal(readFileSync(input, 'utf8'), bytes);
  const result = JSON.parse(readFileSync(output));
  const reviewed = structuredClone(fixture.claims);
  reviewed[index][2] = { ...label, kind: 'retrospective-reference', action: 'retrospective-reference', receptionType: 'retrospective' };
  assert.deepEqual(result.claims, reviewed);
  assert.equal(run([output]).status, 0);
  label.receptionType = 'invented-category';
  writeFileSync(input, JSON.stringify(fixture));
  const rejectedOutput = path.join(root, 'rejected.json');
  assert.notEqual(run([input, '--normalize', '--out', rejectedOutput]).status, 0);
  assert.equal(existsSync(rejectedOutput), false);
});

test('both extraction schemas constrain the category but retain descriptive values and chronology', () => {
  const expanded = JSON.parse(readFileSync(new URL('../data/people/schema/extraction.schema.json', import.meta.url)));
  const compact = JSON.parse(readFileSync(new URL('../data/people/schema/compact-extraction.schema.json', import.meta.url)));
  const ajv = new Ajv2020({ strict: false });
  for (const schema of [expanded.$defs.claim.properties.value, compact.$defs.claim.prefixItems[2]]) {
    const validate = ajv.compile(schema);
    for (const value of [{}, { receptionType: 'retrospective', action: 'posthumous-name', note: 'posthumous' },
      { kind: 'posthumous-name', action: 'posthumous-reference' }]) assert.equal(validate(value), true);
    for (const value of ['posthumous', 'alive', null, {}, []]) assert.equal(validate({ receptionType: value }), false);
  }
  assert.ok(expanded.$defs.externalPrimaryChronology);
});

test('undated reception is still included in the independent date audit', () => {
  const extraction = { schemaVersion: 2, people: [['p001', {}, 'historical', '', {}]],
    claims: [['p001', 'event-participation', { kind: 'retrospective-reference', role: 'quoted author' }, 'explicit', ['s1']]] };
  assert.equal(dateAuditItems(extraction).items[0].predicate, 'event-participation');
  extraction.claims[0][2].kind = 'posthumous-reference';
  const packet = dateAuditItems(extraction);
  assert.equal(packet.items[0].predicate, 'event-participation');
  assert.ok(dateAuditDiagnostics(packet).some(item => item.problem.includes('Removed posthumous')));
});

test('later reception retains its evidence without extending life, activity or search period', () => {
  const person = { life: { birth: [], death: [{ value: { westernYear: year(220) } }], ageClaims: [],
    attestedActivity: [{ value: { westernYear: year(200) } }] }, events: [reception],
    titlesAndHonors: [{ id: 'c2', predicate: 'honor', value: { receptionType: 'retrospective', title: 'honor' } }] };
  const baseline = { ...person, events: [], titlesAndHonors: [] };
  assert.equal(personLifeSummary(person), personLifeSummary(baseline));
  assert.deepEqual(representativePersonYear(person), representativePersonYear(baseline));
  const sections = new Map(personDetailClaimSections(person));
  assert.deepEqual(sections.get('Later references and commemoration'), [person.titlesAndHonors[0], reception]);
  assert.deepEqual(sections.get('Events and relationships'), []);
  assert.deepEqual(sections.get('Career and standing'), []);
  assert.equal(sections.get('Later references and commemoration')[1].evidence[0], 's1');
});
