import { scopedProductOverrideErrors } from './lib/people-product-override-support.mjs';
import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import os from 'node:os';import path from 'node:path';import {applyEbookPreferredNames,loadPeopleProductInputs,projectQualifiedPeopleProduct} from './lib/people-product-inputs.mjs';
function fixture(t){const sandbox=fs.mkdtempSync(path.join(os.tmpdir(),'people-product-inputs-'));const root=path.join(sandbox,'data','people');t.after(()=>fs.rmSync(sandbox,{recursive:true}));fs.mkdirSync(path.join(root,'curation'),{recursive:true});const write=(name,value)=>fs.writeFileSync(path.join(root,'curation',name),JSON.stringify(value));write('role-vocabulary.json',{roles:[{id:'ruler',label:'Ruler'}]});const id='per_07SZN5KVE9K5SEAVHGF2',local='jinshu:117:p085',unit={id:'s0103',kind:'paragraph-sentence',blockIndex:0,collection:'sentences',itemIndex:0},mention={id:'m1',person:local,kind:'personal-name',unit,spans:{zh:[{exact:'成湯',occurrence:0}],en:[{exact:'Cheng Tang',occurrence:0}]}};const person={localId:local,book:'jinshu',chapter:'117',promptVersion:7,preferredNameSuggestion:{en:'Cheng Tang',zh:'成湯'},historicity:'historical',descriptorSuggestion:'Ruler',identityHints:{nativePlaces:[],relatedLocalPeople:[],activeDateHints:[]},claims:[{id:'n1',subject:local,predicate:'name',value:{kind:'personal',en:'Cheng Tang',zh:'成湯'},certainty:'explicit',evidence:['jinshu:117:s0103']},{id:'r1',subject:local,predicate:'role',value:{roleId:'ruler'},certainty:'explicit',evidence:['jinshu:117:s0103']}],mentions:[mention]};const corpus={localPeople:new Map([[local,person]]),chapters:[{extraction:{book:'jinshu',chapter:'117',run:{promptVersion:7},mentions:[mention]}}]},catalog={generatedAt:'2026-11-17T00:00:00.000Z',complete:false,currentPromptVersion:7,people:[{id,slug:'tang-07szn5kv',localPeople:[local],retiredIds:[]}],localPersonMap:{[local]:id}};const run=(ebookBook=null)=>projectQualifiedPeopleProduct(corpus,catalog,[],{peopleDirectory:root,ebookBook,getDateStatus:()=>({status:'audited',auditVersion:1})});return{sandbox,root,write,id,run};}
test('missing required curation cannot become an empty override projection',t=>{const f=fixture(t);assert.throws(()=>f.run(),/ENOENT/);f.write('overrides.json',{people:{}});fs.unlinkSync(path.join(f.root,'curation/role-vocabulary.json'));assert.throws(()=>f.run(),/ENOENT/);});
test('actual Tang override fails through the shared production projection, and supported curation is retained',t=>{const f=fixture(t);f.write('overrides.json',{people:{[f.id]:{preferredDescription:'Founding king of the Shang dynasty',preferredName:{kind:'title',en:'King Tang',zh:'湯'},preferredSlug:'tang-07szn5kv'}}});assert.throws(()=>f.run(),/Preferred description.*lacks scoped source support/);f.write('overrides.json',{people:{[f.id]:{preferredDescription:'Ruler',preferredName:{kind:'title',en:'King Tang',zh:'湯'}}}});assert.throws(()=>f.run(),/Preferred name.*lacks scoped source support/);f.write('overrides.json',{people:{[f.id]:{preferredDescription:'Ruler',preferredName:{kind:'personal',en:'Cheng Tang',zh:'成湯'},preferredSlug:'tang-07szn5kv'}}});const p=f.run();assert.equal(p.catalog.people[0].description.en,'Ruler');assert.equal(p.catalog.people[0].preferredName.en,'Cheng Tang');assert.equal(p.catalog.people[0].slug,'tang-07szn5kv');assert(p.productInputs.overrides);});
test('malformed required overrides and duplicate roles fail loudly',t=>{const f=fixture(t);f.write('overrides.json',{people:[]});assert.throws(()=>loadPeopleProductInputs(f.root),/Invalid required/);f.write('overrides.json',{people:{}});f.write('role-vocabulary.json',{roles:[{id:'ruler',label:'Ruler'},{id:'ruler',label:'King'}]});assert.throws(()=>loadPeopleProductInputs(f.root),/duplicate/);});

test('ebook labels are confined to their pinned current source claim and never alter website display', t => {
  const f = fixture(t);
  const config = path.join(f.sandbox, 'ebooks', 'people-preferred-names.json');
  const entry = {
    book: 'jinshu', personId: f.id, localId: 'jinshu:117:p085', unit: 's0103',
    name: { kind: 'personal', en: 'Cheng Tang', zh: '成湯' },
  };
  f.write('overrides.json', {
    people: { [f.id]: { preferredName: { kind: 'title', en: 'King Tang', zh: '湯' } } },
  });
  assert.throws(() => f.run('jinshu'), /ENOENT/);
  fs.mkdirSync(path.dirname(config));
  const use = names => fs.writeFileSync(config, JSON.stringify({ schemaVersion: 1, names }));
  use([entry]);
  assert.throws(() => f.run(), /lacks scoped source support/);
  const projected = f.run('jinshu');
  assert.equal(projected.catalog.people[0].preferredName.en, 'Cheng Tang');
  assert.equal(projected.catalog.people[0].slug, 'tang-07szn5kv');
  assert.deepEqual(projected.catalog.people[0].preferredName.claimRefs, ['n1']);
  assert.match(projected.productInputs.ebookPreferredNames, /^sha256:[a-f0-9]{64}$/u);
  use([{ ...entry, unit: 's0104' }]);
  assert.throws(() => f.run('jinshu'), /lacks its exact current source claim/);
  use([{ ...entry, personId: 'per_ANOTHER' }]);
  assert.throws(() => f.run('jinshu'), /lacks its exact current source claim/);
  use([{ ...entry, localId: 'jinshu:119:p010' }]);
  assert.throws(() => f.run('jinshu'), /lacks scoped source support/);
  use([entry, { ...entry }]);
  assert.throws(() => f.run('jinshu'), /duplicate ebook preferred name/);
});

test('chapter contribution labels use their own exact source without changing whole-book labels', () => {
  const id = 'per_07SZN5KVE9K5SEAVHGF2';
  const localId = 'jinshu:117:p085';
  const name = { kind: 'personal', en: 'Cheng Tang', zh: '成湯' };
  const member = { book: 'jinshu', chapter: '117', descriptorSuggestion: 'Ruler',
    claims: [{ predicate: 'name', subject: localId, value: name, evidence: ['jinshu:117:s0103'] }] };
  const catalog = { localPersonMap: { [localId]: id } };
  const overrides = { [id]: { preferredName: { kind: 'title', en: 'King Tang', zh: '湯' },
    preferredDescription: 'Founding king of the Shang dynasty', preferredSlug: 'tang-07szn5kv' } };
  const corpus = { localPeople: new Map([[localId, member]]) };
  const entry = { book: 'jinshu', personId: id, localId, unit: 's0103', name, chapterOnly: true, preferredDescription: 'Ruler' };
  const apply = (source, change = {}) => applyEbookPreferredNames(source, catalog, overrides, 'jinshu',
    { schemaVersion: 1, names: [{ ...entry, ...change }] });
  assert.deepEqual(apply(corpus)[id], { ...overrides[id], preferredName: name, preferredDescription: 'Ruler' });
  const multi = { localPeople: new Map([[localId, member], ['jinshu:118:p001', { ...member, chapter: '118' }]]) };
  assert.deepEqual(apply(multi), overrides);
  assert.throws(() => apply(corpus, { preferredDescription: 'Grand Ruler' }), /description lacks its exact current source support/);
  assert.throws(() => apply(corpus, { chapterOnly: 'yes' }), /Invalid or duplicate ebook preferred name/);
});

test('ebook overrides preserve inherited website fields and allow a sourced description-only replacement', () => {
  const personId = 'per_ACTIVE';
  const overrideId = 'per_RETIRED';
  const localId = 'jinshu:117:p085';
  const name = { kind: 'personal', en: 'Cheng Tang', zh: '成湯' };
  const person = { book: 'jinshu', chapter: '117', descriptorSuggestion: 'Ruler',
    claims: [{ predicate: 'name', subject: localId, value: name, evidence: ['jinshu:117:s0103'] }] };
  const corpus = { localPeople: new Map([[localId, person]]) };
  const catalog = { people: [{ id: personId, retiredIds: [overrideId] }], localPersonMap: { [localId]: personId } };
  const website = { [overrideId]: { preferredName: { kind: 'title', en: 'King Tang', zh: '湯' },
    preferredDescription: 'Founding king of the Shang dynasty', preferredSlug: 'tang-stable' } };
  const entry = { book: 'jinshu', personId, overrideId, localId, unit: 's0103', chapterOnly: true };
  const apply = (fields, mapping = catalog) => applyEbookPreferredNames(corpus, mapping, website, 'jinshu',
    { schemaVersion: 1, names: [{ ...entry, ...fields }] });
  assert.deepEqual(apply({ preferredDescription: 'Ruler' }), {
    [overrideId]: { ...website[overrideId], preferredDescription: 'Ruler' },
  });
  assert.deepEqual(apply({ name, preferredDescription: 'Ruler' }), {
    [overrideId]: { ...website[overrideId], preferredName: name, preferredDescription: 'Ruler' },
  });
  assert.equal(website[overrideId].preferredDescription, 'Founding king of the Shang dynasty');
  assert.throws(() => apply({ name }, { ...catalog, people: [{ id: personId, retiredIds: [] }] }), /lacks its exact current source claim/);
  assert.throws(() => apply({ unit: 's0104', preferredDescription: 'Ruler' }), /description lacks its exact current source support/);
  assert.throws(() => apply({}), /Invalid or duplicate ebook preferred name/);
});


test('early curation diagnostics mirror production checks and require one name claim', () => {
  const id = 'per_TEST';
  const members = [
    { descriptorSuggestion: 'General and Official', claims: [
      { predicate: 'name', value: { en: 'Han Qinhu', zh: '韓擒虎', pinyin: 'Han Qinhu' } },
      { predicate: 'name', value: { en: 'Qinhu', zh: '擒虎', pinyin: 'Hán Qínhǔ' } },
    ] },
  ];
  assert.deepEqual(scopedProductOverrideErrors(id, members, {
    preferredDescription: 'Northern Zhou and Sui general',
    preferredName: { en: 'Han Qinhu', zh: '韓擒虎', pinyin: 'Hán Qínhǔ' },
  }), [
    'Preferred description for per_TEST lacks scoped source support',
    'Preferred name for per_TEST lacks scoped source support',
  ]);
  assert.deepEqual(scopedProductOverrideErrors(id, members, {
    preferredDescription: 'General and Official',
    preferredName: { en: 'Han Qinhu', zh: '韓擒虎', pinyin: 'Han Qinhu' },
    preferredSlug: 'han-qinhu-existing-slug',
  }), []);
});


test('distinct chapter-only names for the same person coexist and overlapping scopes fail', () => {
  const id = 'per_GAOYIN';
  const first = { book: 'beiqishu', chapter: '034', localId: 'beiqishu:034:p034' };
  const second = { book: 'beiqishu', chapter: '048', localId: 'beiqishu:048:p040' };
  const name = { kind: 'title', en: 'Prince of Jinan', zh: '濟南王' };
  const entries = [first, second].map(({book, localId}, i) => ({
    book, personId: id, localId, unit: i === 0 ? 's0192' : 's0054', chapterOnly: true, name,
  }));
  const members = [first, second].map((person, i) => [person.localId, {
    ...person, claims: [{ predicate: 'name', subject: person.localId, value: name,
      evidence: [`beiqishu:${person.chapter}:${entries[i].unit}`] }],
  }]);
  const catalog = { localPersonMap: { [first.localId]: id, [second.localId]: id } };
  const website = { [id]: { preferredName: { kind: 'personal-name', en: 'Gao Yin', zh: '高殷' },
    preferredSlug: 'gao-yin-existing' } };
  const apply = (rows, people) => applyEbookPreferredNames({ localPeople: new Map(people) },
    catalog, website, 'beiqishu', { schemaVersion: 1, names: rows });
  for (const member of members) {
    assert.deepEqual(apply(entries, [member])[id], { ...website[id], preferredName: name });
  }
  assert.deepEqual(apply(entries, members), website);
  assert.throws(() => apply([entries[0], { ...entries[0], unit: 's0193' }], members), /duplicate/);
  const bookWide = { ...entries[0], chapterOnly: false };
  assert.throws(() => apply([bookWide, entries[1]], members), /duplicate/);
  assert.throws(() => apply([entries[1], bookWide], members), /duplicate/);
  assert.throws(() => apply([{ ...entries[0], unit: 's0193' }, entries[1]], [members[0]]), /exact current source claim/);
});
