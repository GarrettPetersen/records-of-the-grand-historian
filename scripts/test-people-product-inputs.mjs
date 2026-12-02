import { scopedPreferredDisplayErrors } from './compile-people-catalog.mjs';
import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import os from 'node:os';import path from 'node:path';import {loadPeopleProductInputs,projectQualifiedPeopleProduct} from './lib/people-product-inputs.mjs';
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

  use([entry]);
  f.write('overrides.json', { people: { [f.id]: { preferredSlug: 'tang-07szn5kv' } } });
  assert.equal(f.run().catalog.people[0].slug, 'tang-07szn5kv');
  assert.throws(() => f.run('jinshu'), /Ebook preferred name lacks its exact current source claim/);
  f.write('overrides.json', { people: { [f.id]: { preferredSlug: 'tang-07szn5kv', preferredName: entry.name } } });
  assert.equal(f.run('jinshu').catalog.people[0].preferredName.en, 'Cheng Tang');
});

test('website display can use a qualified peer while a chapter-only projection reports missing support', () => {
  const id = 'per_WEBSITE';
  const name = { kind: 'personal', en: 'Gao Yin', zh: '高殷' };
  const allusion = { descriptorSuggestion: 'Ruler', claims: [
    { predicate: 'name', value: { kind: 'title', en: 'Prince of Jinan', zh: '濟南王' } },
  ] };
  const peer = { descriptorSuggestion: 'Ruler', claims: [{ predicate: 'name', value: name }] };
  const override = { preferredName: name, preferredDescription: 'Ruler' };
  assert.deepEqual(scopedPreferredDisplayErrors(id, [allusion], override),
    ['Preferred name for per_WEBSITE lacks scoped source support']);
  assert.deepEqual(scopedPreferredDisplayErrors(id, [allusion, peer], override), []);
  assert.deepEqual(scopedPreferredDisplayErrors(id, [allusion, peer],
    { ...override, preferredDescription: 'General' }),
    ['Preferred description for per_WEBSITE lacks scoped source support']);
});
