import test from 'node:test';
import assert from 'node:assert/strict';
import {reviewedInferredSourceReferences} from './lib/people-inferred-source-references.mjs';
import {projectPeopleProduct} from './compile-people-catalog.mjs';
import {loadValidatedPeopleChapter} from './lib/people-validated-chapter.mjs';

function fixture() {
  const prefix='fixture:001:',unit=prefix+'s0001',id=prefix+'p003';
  const claim=(subject,predicate,value,certainty='strongly-inferred')=>({id:subject+':'+predicate,subject,predicate,value,certainty,evidence:[unit]});
  const named=(n,zh)=>({localId:prefix+n,preferredNameSuggestion:{zh},mentions:[],claims:[claim(prefix+n,'name',{kind:'personal',zh},'explicit')]});
  const sibling=named('p001','楊盛'),child=named('p002','倦');
  const person={localId:id,book:'fixture',chapter:'001',preferredNameSuggestion:{zh:'楊盛兄'},mentionException:'Unnamed elder brother, father of Juan.',mentions:[],claims:[
    claim(id,'name',{kind:'descriptive-kinship',zh:'楊盛兄'}),
    claim(id,'family-relationship',{relation:'sibling-of',personId:sibling.localId,kinshipTerm:{zh:'兄'},subjectRole:'elder-brother',objectRole:'younger-sibling',subjectRelativeAge:'elder'}),
    {...claim(id,'family-relationship',{relation:'parent-of',personId:child.localId,kinshipTerm:{zh:'父'},subjectRole:'father',objectRole:'son'}),id:id+':parent'}]};
  const source={id:'s0001',kind:'paragraph-sentence',blockIndex:0,collection:'sentences',itemIndex:0,zh:'楊盛遣兄子倦入寇長蛇。',en:'Yang Sheng sent his elder brother’s son Juan.'};
  const corpus={localPeople:new Map([sibling,child,person].map(p=>[p.localId,p])),chapters:[{extraction:{book:'fixture',chapter:'001',claims:[]},packet:{units:[source]}}]};
  const certificate={scope:{book:'fixture',chapter:'001'},retained:[{caseId:'reviewed-case',canonicalPersonId:'canonical',localPeople:[id],sourceWitnesses:[{localId:id,book:'fixture',chapter:'001',unitId:'s0001',quote:'兄子倦'}]}]};
  const run=(certificates=[certificate])=>reviewedInferredSourceReferences([person],corpus,'canonical',certificates);
  return{person,corpus,certificate,source,run};
}
test('reviewed unnamed kinship yields an explicit inferred citation without fabricating a direct mention',()=>{
  const f=fixture(),before=structuredClone(f.person),refs=f.run();
  assert.equal(refs.length,1);assert.deepEqual(refs[0].mentionRefs,[]);
  assert.equal(refs[0].sourceQuote,'兄子倦');assert.equal(refs[0].reviewedCaseId,'reviewed-case');
  assert.deepEqual(refs[0].languages,['zh','en']);assert.deepEqual(refs[0].kinds,['inferred-kinship']);
  assert(refs[0].inference.includes('inferred'));assert.equal(refs[0].claimRefs.length,3);
  assert.deepEqual(f.person,before);assert.equal(refs[0].unitKind,'paragraph-sentence');
});
test('no independent proof, wrong scope, missing target or changed accepted identity supplies no citation',()=>{
  const f=fixture();assert.deepEqual(f.run([]),[]);
  for(const mutate of [c=>c.scope.chapter='002',c=>c.retained[0].localPeople=[],c=>c.retained[0].canonicalPersonId='other',c=>c.retained[0].sourceWitnesses=[]]){
    const c=structuredClone(f.certificate);mutate(c);assert.deepEqual(f.run([c]),[]);
  }
});
test('named people and arbitrary mention exceptions retain the existing direct-mention requirement',()=>{
  for(const mutate of [p=>p.claims[0].value.kind='personal',p=>p.claims[0].certainty='explicit',p=>delete p.mentionException,p=>p.mentions.push({id:'real-mention'})]){
    const f=fixture();mutate(f.person);assert.deepEqual(f.run(),[]);
  }
});
test('stale quotes, missing named relatives and false kinship edges fail loudly',()=>{
  for(const mutate of [f=>f.source.zh='楊盛遣兵。',f=>f.corpus.localPeople.delete('fixture:001:p002'),f=>f.person.claims[2].value.objectRole='father',f=>f.person.claims[1].evidence=['fixture:001:s0002']]){
    const f=fixture();mutate(f);assert.throws(()=>f.run(),/current primary source/);
  }
});
test('a current source packet is required and external anchor witnesses cannot become scoped facts',()=>{
  const f=fixture();delete f.corpus.chapters[0].packet;assert.throws(()=>f.run(),/Missing current/);
  const g=fixture();g.certificate.retained[0].sourceWitnesses[0].chapter='002';assert.deepEqual(g.run(),[]);
});
test('duplicate exact primary witnesses collapse to one cited passage',()=>{
  const f=fixture();f.certificate.retained[0].sourceWitnesses.push(structuredClone(f.certificate.retained[0].sourceWitnesses[0]));
  const refs=f.run();assert.equal(refs.length,1);assert.equal(refs[0].claimRefs.length,3);
});

function collectiveFixture() {
  const f=fixture(),id=f.person.localId,unit='fixture:001:s0001';
  f.person.preferredNameSuggestion={en:'Yuan Shu'};
  f.person.mentionException='Named only as one of 二袁 in the warning.';
  f.person.claims=[
    {id:'personal',subject:id,predicate:'name',value:{kind:'personal',en:'Yuan Shu'},certainty:'strongly-inferred',evidence:[unit]},
    {id:'collective',subject:id,predicate:'name',value:{kind:'alternate',en:'the two Yuans',zh:'二袁'},certainty:'explicit',evidence:[unit]}];
  f.source.zh='不可追二袁之蹤。';f.source.en='Do not follow the path of the two Yuans.';
  f.certificate.retained[0].sourceWitnesses[0].quote='二袁';
  return f;
}
test('Jinshu 117 Yuan Shu collective reference preserves the person without inventing an individual mention',()=>{
  const f=collectiveFixture(),before=structuredClone(f.person),refs=f.run();
  assert.equal(refs.length,1);assert.equal(refs[0].sourceQuote,'二袁');assert.deepEqual(refs[0].claimRefs,['collective','personal']);
  assert.deepEqual(refs[0].kinds,['reviewed-allusion']);assert.deepEqual(refs[0].mentionRefs,[]);
  assert(refs[0].inference.includes('independently reviewed'));assert.deepEqual(f.person,before);
});
test('Jinshu 117 explicit unnamed brother label retains its reviewed source citation',()=>{
  const f=collectiveFixture();f.person.claims=[{...f.person.claims[1],value:{kind:'descriptive-kinship',zh:'兄',en:"Yang Duo's elder brother"}}];
  f.source.zh='楊多使兄子良國至。';f.certificate.retained[0].sourceWitnesses[0].quote='兄';
  const refs=f.run();assert.equal(refs.length,1);assert.deepEqual(refs[0].kinds,['inferred-kinship']);assert.deepEqual(refs[0].mentionRefs,[]);
});
test('collective citations require current exact Chinese evidence, explicit attribution and an independent scoped proof',()=>{
  for(const mutate of [f=>f.person.claims[1].evidence=['fixture:001:s0002'],f=>f.person.claims[1].certainty='strongly-inferred',f=>f.person.claims[1].value.kind='personal',f=>delete f.person.claims[1].value.zh,f=>f.certificate.retained[0].sourceWitnesses[0].quote='二',f=>f.certificate.retained[0].localPeople=[]]){
    const f=collectiveFixture();mutate(f);assert.deepEqual(f.run(),[]);
  }
  const f=collectiveFixture();f.source.zh='追前人之蹤。';assert.throws(()=>f.run(),/current primary source/);
});

function embeddedTitleFixture() {
  const f = fixture(), unit = 'fixture:001:s0001', motherId = 'fixture:001:p001';
  f.person.mentionException = 'Only named inside the reference to his mother.';
  f.person.claims = [
    {id:'title', subject:f.person.localId, predicate:'name', certainty:'explicit', evidence:[unit], value:{kind:'title', zh:'桓', en:'Huan'}},
  ];
  const mother = f.corpus.localPeople.get(motherId);
  mother.mentions = [{unit:{id:'s0001'}, spans:{zh:[{exact:'桓母'}]}}];
  const relation = {subject:motherId, predicate:'family-relationship', certainty:'explicit', evidence:[unit],
    value:{relation:'parent-of', subjectRole:'mother', objectRole:'son', personId:f.person.localId, kinshipTerm:{zh:'桓母'}}};
  f.corpus.chapters[0].extraction.claims = [relation];
  f.source.zh = '魯隱尊桓母。';
  f.source.en = "Duke Yin honored Huan's mother.";
  f.certificate.retained[0].sourceWitnesses[0].quote = '桓';
  return {...f, mother, relation};
}

test('a reviewed title embedded in the attributed reference to its bearer’s mother has a citation', () => {
  const {run, source} = embeddedTitleFixture();
  const [ref] = run();
  assert.equal(ref.sourceQuote, '桓母');
  assert.deepEqual(ref.kinds, ['inferred-kinship']);
  assert.deepEqual(ref.mentionRefs, []);
  assert.match(ref.inference, /named within a reference to his mother/);
  assert.deepEqual(ref.nestedName, { zh: '桓', en: 'Huan' });
  source.en = 'Duke Yin honored the mother.';
  assert.deepEqual(run()[0].nestedName, { zh: '桓' });
});

test('an embedded title requires the exact linked phrase, explicit parentage and the same evidence unit', () => {
  for (const mutate of [
    f => { f.mother.mentions = []; },
    f => { f.relation.value.personId = f.mother.localId; },
    f => { f.relation.certainty = 'strongly-inferred'; },
    f => { f.relation.evidence = ['fixture:001:s0002']; },
    f => { f.source.zh = '魯隱尊桓。'; },
    f => { f.person.claims[0].value.kind = 'personal'; },
  ]) {
    const f = embeddedTitleFixture();
    mutate(f);
    assert.deepEqual(f.run(), []);
  }
});

function embeddedRelativeFixture({ name, phrase, edge, inverse }) {
  const f = embeddedTitleFixture();
  const relativeId = f.mother.localId;
  const subject = f.person.localId;
  f.person.claims[0].value = { kind: 'personal', zh: name };
  f.source.zh = `故稱${phrase}於此。`;
  f.mother.mentions[0].spans.zh[0].exact = phrase;
  f.relation.value = { ...edge, personId: subject };
  f.certificate.retained[0].sourceWitnesses[0].quote = name;
  if (inverse) f.corpus.chapters[0].extraction.claims.push({
    ...f.relation, subject, value: { ...inverse, personId: relativeId },
  });
  return f;
}
const embeddedBrother = {
  name: '李虔徽', phrase: '李虔徽弟',
  edge: { relation: 'sibling-of', subjectRelativeAge: 'younger', kinshipTerm: { zh: '弟' } },
};
const embeddedFather = {
  name: '竇寧固', phrase: '竇寧固之女',
  edge: { relation: 'child-of', parentage: 'biological', kinshipTerm: { zh: '女' } },
  inverse: { relation: 'parent-of', parentage: 'biological', subjectRole: 'father', objectRole: 'daughter', kinshipTerm: { zh: '女' } },
};
test('full reviewed passages cite a ruler named inside an attributed mother or descendant reference', () => {
  const cases = [
    {kind:'temple', name:'髙祖', phrase:'髙祖母', relationship:'mother', edge:{
      relation:'parent-of', parentage:'biological', subjectRole:'mother', objectRole:'son', kinshipTerm:{zh:'母'},
    }},
    {kind:'personal', name:'堯', phrase:'堯後', relationship:'descendant', edge:{
      relation:'descendant-of', kinshipTerm:{zh:'後'},
    }},
  ];
  for (const example of cases) {
    const f = embeddedRelativeFixture(example);
    f.person.claims[0].value.kind = example.kind;
    f.relation.id = 'linked-relative';
    const witness = f.certificate.retained[0].sourceWitnesses[0];
    witness.quote = f.source.zh;
    const [ref] = f.run();
    assert.equal(ref.sourceQuote, example.phrase);
    assert.deepEqual(ref.nestedName, {zh:example.name});
    assert.deepEqual(ref.mentionRefs, []);
    assert.deepEqual(ref.claimRefs, ['linked-relative', 'title']);
    assert.match(ref.inference, new RegExp(example.relationship));
    witness.quote = example.name;
    assert.deepEqual(f.run(), []);
    witness.quote = f.source.zh;
    f.relation.value.negated = true;
    assert.deepEqual(f.run(), []);
    delete f.relation.value.negated;
    f.mother.mentions = [];
    assert.deepEqual(f.run(), []);
  }
});

test('exact reviewed names inside the linked younger brother and daughter phrases get source citations', () => {
  for (const [fixture, relation] of [[embeddedBrother, 'younger brother'], [embeddedFather, 'daughter']]) {
    const f = embeddedRelativeFixture(fixture);
    const [ref] = f.run();
    assert.equal(ref.sourceQuote, fixture.phrase);
    assert(ref.inference.includes(`reference to his ${relation}`));
    assert.deepEqual(ref.mentionRefs, []);
    assert.deepEqual(ref.kinds, ['inferred-kinship']);
  }
});
test('embedded personal names need exact scoped proof, phrase ownership and correctly directed explicit relations', () => {
  for (const change of [
    f => { f.relation.certainty = 'strongly-inferred'; },
    f => { f.relation.value.subjectRelativeAge = 'elder'; },
    f => { f.relation.subject = 'fixture:002:p001'; },
    f => { f.mother.mentions[0].spans.zh[0].exact = '弟'; },
    f => { f.certificate.retained[0].sourceWitnesses[0].quote = '李'; },
    f => { f.person.claims[0].evidence = ['fixture:001:s0002']; },
  ]) {
    const f = embeddedRelativeFixture(embeddedBrother);
    change(f);
    assert.deepEqual(f.run(), []);
  }
  const father = embeddedRelativeFixture(embeddedFather);
  father.corpus.chapters[0].extraction.claims.pop();
  assert.deepEqual(father.run(), []);
});

function edictFixture() {
  const f = embeddedTitleFixture(), body = 'fixture:001:s0001', intro = 'fixture:001:s0000', subject = f.person.localId;
  f.source.zh = '朕夙荷丕基。';
  f.corpus.chapters[0].packet.units.unshift({ ...f.source, id: 's0000', zh: '命大舉伐蜀，詔曰：' });
  f.certificate.retained[0].sourceWitnesses[0].quote = '朕';
  const title = { id: 'title', subject, predicate: 'name', certainty: 'explicit', evidence: [body], value: { kind: 'title', zh: '朕' } };
  const attribution = { id: 'edict', subject, predicate: 'attribution', certainty: 'explicit', evidence: [intro, body],
    value: { kind: 'edict', role: 'author', action: 'issued' } };
  const issuer = { id: 'issuer', subject, predicate: 'event-participation', certainty: 'explicit', evidence: [intro], value: { role: 'issuer' } };
  f.person.claims = [title, attribution, issuer];
  f.corpus.chapters[0].extraction.claims = f.person.claims;
  return { ...f, attribution, issuer };
}
test('a reviewed imperial pronoun can cite only its uniquely attributed, immediately introduced edict', () => {
  const good = edictFixture();
  const [ref] = good.run();
  assert.equal(ref.sourceQuote, '朕');
  assert.deepEqual(ref.claimRefs, ['edict', 'title']);
  assert.deepEqual(ref.mentionRefs, []);
  assert.match(ref.inference, /preceding passage/);
  for (const mutate of [
    f => { f.corpus.chapters[0].packet.units.shift(); },
    f => { f.corpus.chapters[0].packet.units[0].zh = '使者曰：'; },
    f => { f.attribution.evidence.shift(); },
    f => { f.attribution.subject = f.mother.localId; },
    f => { f.issuer.certainty = 'strongly-inferred'; },
    f => { f.person.claims.push({ ...f.attribution, subject: f.mother.localId }); },
    f => { f.source.zh = '使者引謂朕曰。'; },
  ]) {
    const f = edictFixture();
    mutate(f);
    assert.deepEqual(f.run(), []);
  }
});

function regnalEdictFixture() {
  const fixture = embeddedTitleFixture();
  const { person, source, corpus, certificate } = fixture;
  const intro = 'fixture:001:s0001', continuation = 'fixture:001:s0002';
  source.zh = '同治元年諭曰：「馬政廢弛。';
  corpus.chapters[0].packet.units.push({ ...source, id: 's0002', zh: '著為令。」' });
  certificate.retained[0].sourceWitnesses[0].quote = '同治';
  const name = { id: 'regnal-name', subject: person.localId, predicate: 'name', certainty: 'explicit',
    evidence: [intro], value: { kind: 'regnal-name', zh: '同治' } };
  const author = { id: 'edict-author', subject: person.localId, predicate: 'attribution', certainty: 'explicit',
    evidence: [intro, continuation], value: { kind: 'edict', role: 'author', dateContext: { sourceDate: { text: '同治元年' } } } };
  person.claims = [name, author];
  corpus.chapters[0].extraction.claims = person.claims;
  return { ...fixture, name, author };
}

test('a reign-dated edict cites its independently reviewed attribution without linking the date', () => {
  const f = regnalEdictFixture();
  const before = structuredClone(f.person);
  const [reference] = f.run();
  assert.equal(reference.sourceQuote, '同治元年諭曰');
  assert.deepEqual(reference.kinds, ['reviewed-allusion']);
  assert.deepEqual(reference.claimRefs, ['edict-author', 'regnal-name']);
  assert.deepEqual(reference.mentionRefs, []);
  assert.deepEqual(f.person, before);
});

test('reign dates without a unique same-passage edict attribution give no indirect citation', () => {
  for (const mutate of [
    f => { f.source.zh = '同治二年，著為令。'; },
    f => { f.name.value.kind = 'title'; },
    f => { f.author.certainty = 'strongly-inferred'; },
    f => { f.author.subject = f.mother.localId; },
    f => { f.author.value.dateContext.sourceDate.text = '同治二年'; },
    f => { f.author.evidence.pop(); },
    f => { f.corpus.chapters[0].packet.units[1].zh = '著為令。'; },
    f => { f.person.claims.push({ ...f.author, id: 'competing-author', subject: f.mother.localId }); },
  ]) {
    const f = regnalEdictFixture();
    mutate(f);
    assert.deepEqual(f.run(), []);
  }
});

function captivePairFixture() {
  const f = embeddedTitleFixture(), sourceId = 'fixture:001:s0001';
  f.source.zh = '後破宋都獲二帝。';
  f.certificate.retained[0].sourceWitnesses[0].quote = '二帝';
  f.certificate.retained[0].unresolvedIdentity = true;
  const claims = subject => [
    { id: 'name', subject, predicate: 'name', certainty: 'strongly-inferred', evidence: [sourceId],
      value: { kind: 'descriptive-kinship', zh: '二帝' } },
    { id: 'ruler', subject, predicate: 'name', certainty: 'strongly-inferred', evidence: [sourceId],
      value: { kind: 'temple', zh: '欽宗' } },
    { id: 'capture', subject, predicate: 'event-participation', certainty: 'strongly-inferred',
      evidence: [sourceId], value: { role: 'captive' } },
  ];
  f.person.claims = claims(f.person.localId);
  const other = f.mother;
  other.book = 'fixture';
  other.chapter = '001';
  other.claims = claims(other.localId);
  other.claims[1].value.zh = '徽宗';
  other.mentions[0].spans.zh[0].exact = '二帝';
  f.relation.certainty = 'strongly-inferred';
  f.relation.value = { relation: 'kin-of', personId: f.person.localId, kinshipTerm: { zh: '二帝' },
    subjectRole: 'co-captive', objectRole: 'co-captive' };
  return { ...f, other };
}
test('a captured pair retains the exact collective citation and unresolved identity', () => {
  const [ref] = captivePairFixture().run();
  assert.equal(ref.sourceQuote, '二帝');
  assert.deepEqual(ref.mentionRefs, []);
  assert.match(ref.inference, /uncertainty/);
  for (const mutate of [
    f => { f.source.zh = '記二帝。'; },
    f => { f.certificate.retained[0].unresolvedIdentity = false; },
    f => { f.other.mentions = []; },
    f => { f.other.claims.pop(); },
    f => { f.relation.value.objectRole = 'ruler'; },
  ]) {
    const f = captivePairFixture();
    mutate(f);
    assert.deepEqual(f.run(), []);
  }
});

test('a reviewed two-person surname collective cites an unresolved member without naming either person', () => {
  const f = collectiveFixture(), unit = 'fixture:001:s0001';
  f.person.claims = [{id:'surname', subject:f.person.localId, predicate:'name', certainty:'strongly-inferred',
    value:{kind:'surname', zh:'楊'}, evidence:[unit]}];
  f.source.zh = '二楊繼寵，福極災生。';
  const review = f.certificate.retained[0];
  review.unresolvedIdentity = true;
  review.sourceWitnesses[0].quote = '二楊';
  const [ref] = f.run();
  assert.equal(ref.sourceQuote, '二楊');
  assert.deepEqual(ref.kinds, ['reviewed-allusion']);
  assert.deepEqual(ref.mentionRefs, []);
  review.unresolvedIdentity = false;
  assert.deepEqual(f.run(), []);
  review.unresolvedIdentity = true;
  review.sourceWitnesses[0].quote = '楊';
  assert.deepEqual(f.run(), []);
  review.sourceWitnesses[0].quote = '二楊';
  const [surname] = f.person.claims;
  f.person.claims = [];
  assert.deepEqual(f.run(), []);
  f.person.claims = [surname, {...surname,id:'unrelated-personal-name',value:{kind:'personal',zh:'芷'}}];
  assert.deepEqual(f.run(), []);
});


test('a reviewed nested name supplies its own passage even when the canonical profile has a direct passage elsewhere', () => {
  const f = embeddedRelativeFixture(embeddedBrother);
  const targetId = 'per_349RREXBD53HSC5DWM3F', brotherId = 'per_0123456789ABCDEFGHJK';
  const name = {en:'Li Qianhui',zh:'李虔徽'};
  const nameClaim = (id, source) => ({
    id:id+':c0001',subject:id,predicate:'name',value:{kind:'personal',...name},certainty:'explicit',evidence:[source],
  });
  const fill = (person, chapter) => {
    const role = {id:person.localId+':r0001',subject:person.localId,predicate:'role',
      value:{roleId:'named-individual'},certainty:'explicit',evidence:[`fixture:${chapter}:s0001`]};
    return Object.assign(person, {book:'fixture',chapter,promptVersion:7,historicity:'historical',
      descriptorSuggestion:'Named Individual',claims:[...person.claims,role]});
  };
  const sourceUnit = (unitId) => ({id:unitId,kind:'paragraph-sentence',blockIndex:0,collection:'sentences',itemIndex:0});
  const directMention = (localId, unitId, zh, en) => ({
    id:localId+':m0001',person:localId,kind:'personal-name',unit:sourceUnit(unitId),
    spans:{zh:[{exact:zh,occurrence:0}],en:[{exact:en,occurrence:0}]},
  });
  f.person.preferredNameSuggestion=name;
  f.person.claims=[nameClaim(f.person.localId,'fixture:001:s0001')];
  fill(f.person,'001');
  f.source.en="Here he is called Li Qianhui’s younger brother.";
  fill(f.mother,'001');
  f.mother.mentions=[directMention(f.mother.localId,'s0001','李虔徽弟','Li Qianhui’s younger brother')];
  const directId='fixture:002:p001';
  const direct=fill({localId:directId,preferredNameSuggestion:name,
    claims:[nameClaim(directId,'fixture:002:s0001')],mentions:[directMention(directId,'s0001',name.zh,name.en)]},'002');
  f.corpus.localPeople=new Map([f.person,f.mother,direct].map(row=>[row.localId,row]));
  const [nestedChapter]=f.corpus.chapters;
  Object.assign(nestedChapter.extraction,{run:{promptVersion:7},mentions:f.mother.mentions});
  f.corpus.chapters.push({extraction:{book:'fixture',chapter:'002',run:{promptVersion:7},mentions:direct.mentions}});
  f.certificate.retained[0].canonicalPersonId=targetId;
  const catalog={generatedAt:'2026-11-29T00:00:00Z',currentPromptVersion:7,
    people:[{id:targetId,slug:'li-qianhui-349rrexb',localPeople:[f.person.localId,directId],retiredIds:[]},
      {id:brotherId,slug:'li-younger-brother-01234567',localPeople:[f.mother.localId],retiredIds:[]}],
    localPersonMap:{[f.person.localId]:targetId,[directId]:targetId,[f.mother.localId]:brotherId}};
  const project=certificates=>projectPeopleProduct(f.corpus,catalog,new Map(),{},()=>({status:'audited',auditVersion:1}),certificates);
  const profile=output=>output.catalog.people.find(person=>person.id===targetId);
  const baseline=project([]);
  assert.deepEqual(profile(baseline).references.map(row=>row.chapter),['002']);
  const result=project([f.certificate]);
  const [nested, directRef]=profile(result).references;
  assert.equal(nested.chapter,'001');
  assert.deepEqual(nested.nestedName,{zh:'李虔徽',en:'Li Qianhui'});
  assert.equal(nested.sourceQuote,'李虔徽弟');
  assert.deepEqual(nested.languages,['zh','en']);
  assert.deepEqual(nested.mentionRefs,[]);
  assert.deepEqual(directRef,profile(baseline).references[0]);
  assert.deepEqual(result.siteIndex.chapters['fixture:001'].mentions.map(row=>row.personId),[brotherId]);
});


test('Feng Dao’s reviewed first-person witness cites the autobiography without creating an inline mention', () => {
  const chapter = loadValidatedPeopleChapter('jiuwudaishi','126');
  const person = chapter.localPeople.get('jiuwudaishi:126:p052');
  const canonicalPersonId = 'per_0MD8KS4WKNHEHBQ4H25X';
  const certificate = {scope:{book:'jiuwudaishi',chapter:'126'},retained:[{
    caseId:'sha256:07c0ec1b59958cc45b89b0e3e3489e45e9bd9e21255d37baf25a8ea05cedb540',
    canonicalPersonId,localPeople:[person.localId],
    sourceWitnesses:[{localId:person.localId,book:'jiuwudaishi',chapter:'126',unitId:'s0159',quote:'余'}],
  }]};
  const corpus = {chapters:[chapter],localPeople:chapter.localPeople};
  const run = () => reviewedInferredSourceReferences([person],corpus,canonicalPersonId,[certificate]);
  const [reference] = run();
  assert.deepEqual(reference.kinds,['reviewed-allusion']);
  assert.match(reference.inference,/autobiography/u);
  assert.equal(reference.sourceQuote,'余');
  assert.equal(reference.nestedName,undefined);
  assert.deepEqual(reference.mentionRefs,[]);
  assert.deepEqual(reference.languages,['zh','en']);
  const author = chapter.extraction.claims.find(claim => claim.id==='jiuwudaishi:126:c1056');
  assert(reference.claimRefs.includes(author.id));
  const introduction = chapter.packet.units.find(unit => unit.id==='s0158');
  introduction.zh = '一日，有人云：';
  assert.deepEqual(run(),[]);
  introduction.zh = '一日，著《長樂老自敘》云：';
  author.value.provenance.sourcePersonId = 'jiuwudaishi:126:p001';
  assert.deepEqual(run(),[]);
});

test('paired ritual empresses retain a reviewed passage without assigning either ruler’s mention', () => {
  for (const [quote, text, title] of [
    ['高祖、太宗與其後', '高祖、太宗與其後暨莊宗、明宗，凡六主。', '高祖'],
    ['莊宗明宗二後', '閔皇帝、莊宗明宗二後及魯國孔夫人神主四座。', '明宗'],
  ]) {
    const f = fixture();
    const { person, corpus, source, certificate } = f;
    const spouse = corpus.localPeople.get('fixture:001:p001');
    const sourceId = 'fixture:001:s0001';
    source.zh = text;
    spouse.mentions = [{ unit: { id: source.id }, spans: { zh: [{ exact: title }] } }];
    person.mentionException = 'Named spouse in a paired ritual reference.';
    person.claims = [
      { id: 'descriptor', subject: person.localId, predicate: 'name', certainty: 'explicit', evidence: [sourceId],
        value: { kind: 'descriptive-kinship', zh: title + '…後' } },
      { id: 'spouse', subject: person.localId, predicate: 'family-relationship', certainty: 'explicit', evidence: [sourceId],
        value: { relation: 'spouse-of', personId: spouse.localId, kinshipTerm: { zh: '後' }, unionCategory: 'marriage',
          subjectRole: 'wife', objectRole: 'husband' } },
    ];
    const witness = certificate.retained[0].sourceWitnesses[0];
    witness.quote = quote;
    assert.deepEqual(f.run([]), []);
    const [reference] = f.run();
    assert.equal(reference.sourceQuote, quote);
    assert.deepEqual(reference.mentionRefs, []);
    assert.deepEqual(reference.claimRefs, ['descriptor', 'spouse']);
    assert.deepEqual(reference.kinds, ['inferred-kinship']);

    witness.quote = title;
    assert.deepEqual(f.run(), []);
    witness.quote = quote;
    spouse.mentions[0].unit.id = 's0002';
    assert.deepEqual(f.run(), []);
    spouse.mentions[0].unit.id = source.id;
    source.zh = quote + '。' + quote + '。';
    assert.deepEqual(f.run(), []);
    if (quote.includes('與其後')) {
      source.zh = '太祖、' + text;
      assert.deepEqual(f.run(), []);
    }
  }
});


test('a reviewed father title within his son’s linked phrase supplies a separate source reference', () => {
  const fixture = () => {
    const f = embeddedTitleFixture();
    f.source.zh = '孝景帝欲以德侯子續吳。';
    f.source.en = 'Emperor Jing wished to restore Wu through the son of the Marquis of De.';
    f.person.claims[0].value = {kind:'title', zh:'德侯', en:'Marquis of De'};
    f.mother.mentions[0].spans.zh[0].exact = '德侯子';
    f.relation.value = {relation:'child-of', parentage:'biological', subjectRole:'son', objectRole:'father',
      personId:f.person.localId, kinshipTerm:{zh:'德侯子'}};
    f.certificate.retained[0].sourceWitnesses[0].quote = '德侯';
    return f;
  };
  const [current] = fixture().run();
  assert.deepEqual(current.nestedName, {zh:'德侯', en:'Marquis of De'});
  assert.equal(current.sourceQuote, '德侯子');
  assert.match(current.inference, /reference to his son/u);
  assert.deepEqual(current.mentionRefs, []);
  for (const change of [
    f => { f.relation.value.parentage = 'adoptive'; },
    f => { f.relation.value.negated = true; },
    f => { f.relation.value.objectRole = 'mother'; },
    f => { f.relation.evidence = ['fixture:001:s0002']; },
    f => { f.mother.mentions[0].spans.zh[0].exact = '子'; },
    f => { f.certificate.retained[0].sourceWitnesses[0].quote = '侯'; },
  ]) {
    const candidate = fixture();
    change(candidate);
    assert.deepEqual(candidate.run(), []);
  }
});

test('a reign-dated edict honoring an explicitly linked mother cites the unnamed ruler', () => {
  const make = () => {
    const f = embeddedTitleFixture(), unit = 'fixture:001:s0001';
    f.source.zh = '建隆元年，詔尊母南陽郡太夫人為皇太后，仍令所司追冊四親廟。';
    f.certificate.retained[0].sourceWitnesses[0].quote = '建隆元年，詔尊母南陽郡太夫人為皇太后';
    f.person.mentionException = 'The issuer is inferred through the exact edict honoring his mother.';
    f.person.identityHints = {relatedLocalPeople: [f.mother.localId]};
    f.person.claims = [
      {id:'mother-name', subject:f.person.localId, predicate:'name', certainty:'strongly-inferred', evidence:[unit],
        value:{kind:'descriptive-kinship', zh:'母南陽郡太夫人之子'}},
      {id:'emperor', subject:f.person.localId, predicate:'name', certainty:'explicit', evidence:[unit],
        value:{kind:'title', zh:'皇帝'}},
      {id:'ruler', subject:f.person.localId, predicate:'role', certainty:'explicit', evidence:[unit], value:{roleId:'ruler'}},
      {id:'date', subject:f.person.localId, predicate:'attestation', certainty:'explicit', evidence:[unit],
        value:{sourceDate:{text:'建隆元年'}}},
    ];
    f.mother.mentions[0].spans.zh[0].exact = '南陽郡太夫人';
    Object.assign(f.relation.value, {kinshipTerm:{zh:'母'}, parentage:'biological'});
    f.mother.claims = [f.relation];
    return f;
  };
  const f = make(), before = structuredClone(f.person);
  const [reference] = f.run();
  assert.equal(reference.sourceQuote, '建隆元年，詔尊母南陽郡太夫人為皇太后');
  assert.deepEqual(reference.mentionRefs, []);
  assert.deepEqual(reference.claimRefs, ['date']);
  assert.deepEqual(reference.kinds, ['reviewed-allusion']);
  assert.deepEqual(f.person, before);

  for (const mutate of [
    f => { f.certificate.retained[0].sourceWitnesses[0].quote = '建隆'; },
    f => { f.source.zh = '建隆元年，群臣尊南陽郡太夫人為皇太后。'; },
    f => { f.person.identityHints.relatedLocalPeople = []; },
    f => { f.person.claims.find(claim => claim.predicate === 'attestation').value.sourceDate.text = '建隆二年'; },
    f => { f.mother.mentions[0].spans.zh[0].exact = '皇太后'; },
    f => { f.relation.value.negated = true; },
    f => {
      const other = structuredClone(f.mother);
      other.localId = 'fixture:001:p099';
      other.claims[0].subject = other.localId;
      f.corpus.localPeople.set(other.localId, other);
      f.person.identityHints.relatedLocalPeople.push(other.localId);
    },
  ]) {
    const f = make();
    mutate(f);
    assert.deepEqual(f.run(), []);
  }
});

test('a name inside a wife citation retains both distinct people and their original mention ownership', () => {
  const f = embeddedTitleFixture(), unit = 'fixture:001:s0001';
  f.source.zh = '五十六年，鎮國公晉昌夫人卒，詔罷賜祭。';
  f.source.en = 'The wife of Banner Duke Jinchang died.';
  f.certificate.retained[0].sourceWitnesses[0].quote = '晉昌';
  f.person.claims = [
    {id:'personal', subject:f.person.localId, predicate:'name', certainty:'explicit',
      evidence:[unit], value:{kind:'personal-name', zh:'晉昌', en:'Jinchang'}},
    {id:'title', subject:f.person.localId, predicate:'name', certainty:'explicit',
      evidence:[unit], value:{kind:'title', zh:'鎮國公晉昌'}},
  ];
  Object.assign(f.relation, {subject:f.person.localId, value:{personId:f.mother.localId, relation:'spouse-of',
    subjectRole:'husband', objectRole:'wife', unionCategory:'marriage', kinshipTerm:{zh:'夫人'}}});
  f.mother.mentions[0].spans.zh[0].exact = '鎮國公晉昌夫人';
  const [reference] = f.run();
  assert.deepEqual(reference.nestedName,{zh:'晉昌',en:'Jinchang'});
  assert.equal(reference.sourceQuote,'鎮國公晉昌夫人');
  assert.deepEqual(reference.mentionRefs,[]);
  f.relation.value.negated = true;
  assert.deepEqual(f.run(),[]);
  delete f.relation.value.negated;
  f.mother.mentions[0].spans.zh[0].exact='夫人';
  assert.deepEqual(f.run(),[]);
});

test('a reviewed first-reign regulation supplies issuer evidence without inventing a name mention', () => {
  const f = embeddedTitleFixture(), unit = 'fixture:001:s0001';
  const regulation='定軍、民故者，前後斂衣五襲，鞍馬一';
  f.source.zh = `雍正初元，${regulation}。`;
  f.certificate.retained[0].sourceWitnesses[0].quote='雍正';
  const name={id:'regnal',subject:f.person.localId,predicate:'name',certainty:'explicit',
    evidence:[unit],value:{kind:'regnal',zh:'雍正'}};
  const event={id:'issuer',subject:f.person.localId,predicate:'event-participation',certainty:'explicit',
    evidence:[unit],value:{kind:'regulation',role:'issuer',action:'fixed',label:{zh:regulation},
      dateContext:{sourceDate:{text:'雍正初元'}}}};
  f.person.claims=[name,event];
  f.corpus.chapters[0].extraction.claims=f.person.claims;
  const [reference]=f.run();
  assert.equal(reference.sourceQuote,`雍正初元，${regulation}`);
  assert.deepEqual(reference.claimRefs,['issuer','regnal']);
  assert.deepEqual(reference.mentionRefs,[]);
  event.value.label.zh='定軍';
  assert.deepEqual(f.run(),[]);
  event.value.label.zh=regulation;
  f.person.claims.push({...event,id:'second-issuer',subject:f.mother.localId});
  assert.deepEqual(f.run(),[]);
});

test('reviewed fathers of the named officeholders each link to the passage without an inline name', () => {
  const scope = { book: 'xinwudaishi', chapter: '020' };
  const chapter = loadValidatedPeopleChapter(scope.book, scope.chapter);
  const corpus = { chapters: [chapter], localPeople: chapter.localPeople };
  const unit = chapter.packet.units.find(row => row.id === 's0006');
  for (const id of ['p009', 'p010', 'p011', 'p012']) {
    const localId = 'xinwudaishi:020:' + id;
    const person = corpus.localPeople.get(localId);
    const canonicalPersonId = 'father-fixture-' + id;
    const proof = { caseId: 'reviewed-' + id, canonicalPersonId, localPeople: [localId],
      sourceWitnesses: [{ ...scope, localId, unitId: unit.id, quote: unit.zh }] };
    const references = certificates => reviewedInferredSourceReferences([person], corpus, canonicalPersonId, certificates);
    assert.deepEqual(references([]), []);
    const [reference] = references([{ scope, retained: [proof] }]);
    assert.deepEqual(reference.kinds, ['inferred-kinship']);
    assert.deepEqual(reference.mentionRefs, []);
    assert.equal(reference.nestedName, undefined);
    assert.equal(reference.reviewedCaseId, proof.caseId);
    assert.equal(reference.sourceQuote, unit.zh);
    const partial = structuredClone(proof);
    partial.sourceWitnesses[0].quote = '皆有父在洛陽';
    assert.deepEqual(references([{ scope, retained: [partial] }]), []);
  }
});

test('an implicit Qiantong ruler gains only a local allusion with the complete current annals', () => {
  const localId = 'liaoshi:097:p013';
  const sourceId = 'liaoshi:097:s0018';
  const local = { id: 's0018', zh: '乾統初，乞致仕，不許，止罷招討。' };
  const annals = [
    { id: 's0239', zh: '天祚皇帝，諱延禧，字延甯，小字阿果。' },
    { id: 's0001', zh: '壽隆七年[1]正月甲戌，道宗崩，奉遺詔即皇帝位於柩前。' },
    { id: 's0002', zh: '群臣上尊號曰天祚皇帝。' },
    { id: 's0003', zh: '二月壬辰朔，改元乾統，大赦。' },
  ];
  const person = {
    localId, book: 'liaoshi', chapter: '097', preferredNameSuggestion: { en: 'Emperor Tianzuo' },
    mentionException: 'The local refusal leaves the ruler implicit.', mentions: [],
    claims: [
      { id: 'name', subject: localId, predicate: 'name', certainty: 'strongly-inferred', evidence: [sourceId],
        value: { kind: 'title', en: 'Emperor Tianzuo' } },
      { id: 'refusal', subject: localId, predicate: 'attestation',
        certainty: 'explicit-event-contextual-date', evidence: [sourceId],
        value: { sourceDate: { text: '乾統初', reignId: 'liao-qiantong' },
          event: 'The emperor refused Wotela’s request to retire in early Qiantong.',
          qualitative: 'Early in the Qiantong era; the source does not specify a year.' } },
    ],
  };
  const evidence = (unit, chapter) => ({ localId, book: 'liaoshi', chapter, unitId: unit.id, quote: unit.zh });
  const proof = { caseId: 'reviewed-case', canonicalPersonId: 'canonical', localPeople: [localId], unresolvedIdentity: true,
    sourceWitnesses: [evidence(local, '097'), ...annals.map(unit => evidence(unit, '027'))] };
  const corpus = {
    localPeople: new Map([[localId, person]]),
    chapters: [{ extraction: { book: 'liaoshi', chapter: '097', claims: person.claims }, packet: { units: [local] } }],
    identityEvidenceChapters: new Map([['liaoshi:027', { packet: { units: annals } }]]),
  };
  const run = (retained = [proof]) => reviewedInferredSourceReferences([person], corpus, 'canonical',
    [{ scope: { book: 'liaoshi', chapter: '097' }, retained }]);
  const references = run();
  assert.equal(references.length, 1);
  const [reference] = references;
  assert.equal(reference.chapter, '097');
  assert.equal(reference.unitId, 's0018');
  assert.equal(reference.sourceQuote, local.zh);
  assert.deepEqual(reference.kinds, ['reviewed-allusion']);
  assert.deepEqual(reference.mentionRefs, []);
  assert.deepEqual(reference.claimRefs, ['name', 'refusal']);
  assert.deepEqual(run([]), []);
  assert.deepEqual(run([{ ...proof, unresolvedIdentity: false }]), []);
  assert.deepEqual(run([{ ...proof, sourceWitnesses: proof.sourceWitnesses.slice(0, -1) }]), []);
  assert.deepEqual(run([{ ...proof, sourceWitnesses: [...proof.sourceWitnesses, proof.sourceWitnesses[0]] }]), []);
  for (const unit of [local, ...annals]) {
    const original = unit.zh;
    unit.zh += '異文';
    assert.deepEqual(run(), []);
    unit.zh = original;
  }
});
