import {assertDossierPrimaryWitness} from './lib/people-identity-dossiers.mjs';
import {localNameKeys} from './lib/people-resolution.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { inferredIntermediaryWitness } from './lib/people-inferred-intermediary-witness.mjs';
import { chineseVariantComparisonKey } from './lib/people-chinese-variants.mjs';

const packet = JSON.parse(readFileSync(new URL('./fixtures/jinshu032-intermediary-witness.json', import.meta.url), 'utf8'));
const P = id => `jinshu:032:${id}`;
// Offline stand-in for normalizeKey('zh:'+s).slice(3) and current native
// name evidence (zh name claims citing the unit plus person-linked spans).
const normalize = s => s.normalize('NFKC').replace(/[\s\p{P}]/gu, '');
const unitNamesFor = sourceId => person => {
  const out = new Set();
  if (!person) return out;
  for (const c of person.claims) if (c.predicate === 'name' && typeof c.value?.zh === 'string' && c.evidence.includes(sourceId)) out.add(normalize(c.value.zh));
  for (const m of person.mentions ?? []) if (P(m.unit.id) === sourceId) for (const s of m.spans.zh) out.add(normalize(s.exact));
  return out;
};
const text = unit => packet.units.find(u => u.id === unit).zh;

function bind(personId, unit, quote = text(unit), mutate = () => {}) {
  const people = structuredClone(packet.people);
  const byId = new Map(people.map(p => [p.localId, p]));
  const claim = id => people.flatMap(p => p.claims).find(c => c.id === P(id));
  mutate({ byId, claim, people });
  const sourceId = P(unit);
  return inferredIntermediaryWitness(byId.get(P(personId)), sourceId, quote, text(unit), byId, unitNamesFor(sourceId), normalize);
}
const drop = (byId, personId, claimId) => {
  const p = byId.get(P(personId));
  p.claims = p.claims.filter(c => c.id !== P(claimId));
};

test('positives: the four held exact graph cases bind with the exact primary quote and the full unit', () => {
  for (const [id, unit, quote] of [
    ['p022', 's0044', '鎮南將軍預之曾孫也'], ['p022', 's0044', '預之曾孫'],
    ['p029', 's0063', '太尉王夷甫外孫'],
    ['p094', 's0191', '依于舅濮陽吳氏'],
  ]) {
    assert.equal(bind(id, unit, quote), true, `${id} ${quote}`);
    assert.equal(bind(id, unit), true, `${id} full ${unit}`);
  }
});

test('p094: inverse mother edge (parent-of from the mother, daughter role) also binds', () => {
  assert.equal(bind('p094', 's0191', '依于舅濮陽吳氏', ({ byId }) => {
    drop(byId, 'p088', 'c1257');
    byId.get(P('p094')).claims.push({ id: P('cX'), subject: P('p094'), predicate: 'family-relationship',
      value: { relation: 'parent-of', personId: P('p088'), parentage: 'biological', subjectRole: 'mother', objectRole: 'daughter', line: 'maternal' },
      certainty: 'strongly-inferred', evidence: [P('s0191')] });
  }), true);
});

test('bare 孫 binds an unnamed father through both named endpoints and both source-bound parent links', () => {
  const scope = 'beiqishu:034:';
  const sourceId = scope + 's0193';
  const passage = '宋欽道，廣平人，魏吏部尚書弁孫也。';
  const witness = (quote, mutate = () => {}) => {
    const [grandson, grandfather, father] = ['p003', 'p062', 'p066'].map(id => ({
      localId: scope + id, claims: [], mentions: [],
    }));
    const claim = (person, predicate, value, certainty) => ({
      subject: person.localId, predicate, value, certainty, evidence: [sourceId],
    });
    const descent = claim(grandson, 'family-relationship', {
      relation: 'descendant-of', personId: grandfather.localId, line: 'paternal',
      subjectRole: 'grandson', objectRole: 'grandfather', kinshipTerm: { zh: '孫' },
      generationDistance: 2, intermediaryPersonIds: [father.localId],
    }, 'explicit');
    const parent = (person, child) => claim(person, 'family-relationship', {
      relation: 'parent-of', personId: child.localId, parentage: 'biological',
      subjectRole: 'father', objectRole: 'son',
    }, 'strongly-inferred');
    const upper = parent(grandfather, father), lower = parent(father, grandson);
    grandson.claims.push(descent);
    grandfather.claims.push(upper);
    father.mentionException = 'Unnamed father inferred through the attested grandfather.';
    father.claims.push(claim(father, 'name', { kind: 'descriptive-kinship', zh: '宋欽道父' }, 'strongly-inferred'), lower);
    const people = new Map([grandson, grandfather, father].map(person => [person.localId, person]));
    const compareName = value => chineseVariantComparisonKey('zh:' + value).slice(3);
    const names = new Map([[grandson, [compareName('宋欽道')]], [grandfather, [compareName('弁')]]]);
    mutate({ descent, upper, lower, names, grandson, grandfather });
    return inferredIntermediaryWitness(father, sourceId, quote, passage, people, p => names.get(p) ?? [], compareName);
  };
  assert.equal(witness(passage), true);
  assert.equal(witness('魏吏部尚書弁孫也。'), false);
  assert.equal(witness(passage, ({ names, grandson }) => names.delete(grandson)), false);
  assert.equal(witness(passage, ({ names, grandfather }) => names.delete(grandfather)), false);
  assert.equal(witness(passage, ({ upper }) => { upper.evidence = [scope + 's0194']; }), false);
  assert.equal(witness(passage, ({ lower }) => { lower.value.parentage = 'adoptive'; }), false);
  assert.equal(witness(passage, ({ descent }) => { descent.value.negated = true; }), false);
  assert.equal(witness(passage, ({ lower }) => { lower.value.negated = true; }), false);
});

test('son-in-law evidence requires both named endpoints and the sealed marriage and parent links', () => {
  const scope = 'beiqishu:032:';
  const sourceId = scope + 's0195';
  const witness = (quote, mutate = () => {}, term = '婿') => {
    const passage = `陳合州刺史裴景暉，琳兄珉之${term}也，請以私屬導引齊師。`;
    const [husband, father, woman] = ['p071', 'p072', 'p073'].map(id => ({ localId: scope + id, claims: [], mentions: [] }));
    const claim = (person, predicate, value, certainty) => ({ subject: person.localId, predicate, value, certainty, evidence: [sourceId] });
    const kin = claim(husband, 'family-relationship', { relation: 'kin-of', personId: father.localId,
      kinshipTerm: { zh: term }, subjectRole: 'son-in-law', objectRole: 'father-in-law', intermediaryPersonIds: [woman.localId] }, 'explicit');
    const marriage = claim(husband, 'family-relationship', { relation: 'spouse-of', personId: woman.localId,
      unionCategory: 'marriage', subjectRole: 'husband', objectRole: 'wife' }, 'strongly-inferred');
    const parent = claim(father, 'family-relationship', { relation: 'parent-of', personId: woman.localId,
      parentage: 'biological', subjectRole: 'father', objectRole: 'daughter' }, 'strongly-inferred');
    woman.mentionException = 'An unnamed intermediary identified by the in-law relationship.';
    woman.claims.push(claim(woman, 'name', { kind: 'descriptive-kinship', zh: '珉之女' }, 'strongly-inferred'));
    husband.claims.push(kin, marriage);
    father.claims.push(parent);
    const people = new Map([husband, father, woman].map(person => [person.localId, person]));
    const names = new Map([[husband, ['裴景暉']], [father, ['珉']]]);
    mutate({ kin, marriage, parent, woman, names, husband });
    return inferredIntermediaryWitness(woman, sourceId, quote, passage, people, p => names.get(p) ?? [], normalize);
  };
  const exact = '裴景暉，琳兄珉之婿';
  assert.equal(witness(exact), true);
  assert.equal(witness('裴景暉，琳兄珉之壻', undefined, '壻'), true);
  assert.equal(witness('珉之壻', undefined, '壻'), false);
  assert.equal(witness('裴景暉，琳兄珉之侄', undefined, '侄'), false);
  assert.equal(witness('珉之婿'), false);
  assert.equal(witness('裴景暉，琳兄珉'), false);
  assert.equal(witness(exact, ({ kin }) => { kin.certainty = 'strongly-inferred'; }), false);
  assert.equal(witness(exact, ({ kin }) => { kin.value.intermediaryPersonIds = []; }), false);
  assert.equal(witness(exact, ({ marriage }) => { marriage.value.unionCategory = 'concubinage'; }), false);
  assert.equal(witness(exact, ({ parent }) => { parent.value.parentage = 'adoptive'; }), false);
  assert.equal(witness(exact, ({ parent }) => { parent.evidence = [scope + 's0194']; }), false);
  assert.equal(witness(exact, ({ names, husband }) => names.delete(husband)), false);
  assert.equal(witness(exact, ({ woman }) => { woman.mentionException = ''; }), false);
});

test('an opening son-in-law reference binds the unnamed daughter through both clauses and one marriage', () => {
  const scope = 'beishi:087:';
  const sourceId = scope + 's0200';
  const passage = '其女婿京兆杜甯自長安省之，式誡寧無出外。';
  const witness = (quote, mutate = () => {}) => {
    const [husband, father, daughter] = ['p089', 'p082', 'p090'].map(id => ({ localId: scope + id, claims: [], mentions: [] }));
    const claim = (person, predicate, value, certainty) => ({ subject: person.localId, predicate, value, certainty, evidence: [sourceId] });
    const kin = claim(husband, 'family-relationship', { relation: 'kin-of', personId: father.localId,
      kinshipTerm: { zh: '女婿' }, subjectRole: 'son-in-law', objectRole: 'father-in-law' }, 'explicit');
    const marriage = claim(husband, 'family-relationship', { relation: 'spouse-of', personId: daughter.localId,
      unionCategory: 'marriage', subjectRole: 'husband', objectRole: 'wife' }, 'strongly-inferred');
    const parent = claim(father, 'family-relationship', { relation: 'parent-of', personId: daughter.localId,
      parentage: 'biological', subjectRole: 'father', objectRole: 'daughter', line: 'paternal' }, 'strongly-inferred');
    daughter.mentionException = 'Unnamed daughter identified by the son-in-law reference.';
    daughter.claims.push(claim(daughter, 'name', { kind: 'descriptive-kinship', zh: '田式女' }, 'strongly-inferred'));
    husband.claims.push(kin, marriage);
    father.claims.push(parent);
    const people = new Map([husband, father, daughter].map(person => [person.localId, person]));
    const names = new Map([[husband, ['杜甯']], [father, ['式']]]);
    mutate({ kin, marriage, parent, husband, father, names });
    return inferredIntermediaryWitness(daughter, sourceId, quote, passage, people, person => names.get(person) ?? [], normalize);
  };
  assert.equal(witness(passage), true);
  assert.equal(witness('其女婿京兆杜甯'), false);
  assert.equal(witness('京兆杜甯自長安省之，式誡寧無出外'), false);
  assert.equal(witness(passage, ({ names, father }) => names.delete(father)), false);
  assert.equal(witness(passage, ({ marriage }) => { marriage.evidence = [scope + 's0201']; }), false);
  assert.equal(witness(passage, ({ parent }) => { parent.value.parentage = 'adoptive'; }), false);
  assert.equal(witness(passage, ({ kin }) => { kin.value.negated = true; }), false);
  assert.equal(witness(passage, ({ marriage }) => { marriage.value.negated = true; }), false);
  assert.equal(witness(passage, ({ parent }) => { parent.value.negated = true; }), false);
  assert.equal(witness(passage, ({ kin }) => { kin.value.intermediaryPersonIds = [scope + 'p091']; }), false);
  assert.equal(witness(passage, ({ husband, marriage }) => {
    husband.claims.push({ ...marriage, value: { ...marriage.value, personId: scope + 'p091' } });
  }), false);
});

test('held: p157 (Tushan mate, English-only Yu) and p049 never bind through this helper', () => {
  assert.equal(bind('p157', 's0272', '是以塗山作儷'), false);
  assert.equal(bind('p157', 's0272'), false);
  // Even relabelled as an unnamed descriptive relative with no mention, a
  // spouse edge carries no intermediary path contract.
  assert.equal(bind('p157', 's0272', '是以塗山作儷', ({ byId }) => {
    const p = byId.get(P('p157'));
    p.mentions = [];
    p.claims.find(c => c.predicate === 'name').value = { kind: 'descriptive-kinship', en: 'Mate of Tushan' };
  }), false);
  assert.equal(bind('p049', 's0087', '伏惟陛下德侔二媯'), false);
  assert.equal(bind('p049', 's0314', '二妃光舜'), false);
  // p049 baseline: the existing direct-name path already sees exact 舜 in s0314.
  const p049 = packet.people.find(p => p.localId === P('p049'));
  assert.ok([...unitNamesFor(P('s0314'))(p049)].some(n => normalize('二妃光舜').includes(n)));
  assert.equal([...unitNamesFor(P('s0087'))(p049)].some(n => normalize(text('s0087')).includes(n)), false);
});

test('target guard: no mentions, a mentionException, descriptive names citing this unit', () => {
  const q = '鎮南將軍預之曾孫也';
  assert.equal(bind('p022', 's0044', q, ({ byId }) => { byId.get(P('p022')).mentions = [{ id: 'm', unit: { id: 's0044' }, spans: { zh: [] } }]; }), false);
  assert.equal(bind('p022', 's0044', q, ({ byId }) => { byId.get(P('p022')).mentionException = ' '; }), false);
  assert.equal(bind('p022', 's0044', q, ({ claim }) => { claim('c0101').certainty = 'explicit'; }), false);
  assert.equal(bind('p022', 's0044', q, ({ claim }) => { claim('c0101').value.kind = 'personal-name'; }), false);
  assert.equal(bind('p022', 's0044', q, ({ claim }) => { claim('c0101').evidence = [P('s0045')]; }), false);
  assert.equal(bind('p022', 's0044', '鎮南將軍預之曾孫子'), false, 'quote must be exact source text');
  assert.equal(bind('p022', 's0045', '父乂'), false, 'wrong unit');
  assert.equal(bind('p094', 's0190', '后少孤'), false, 'wrong unit');
});

test('descent negatives (曾孫): term, anchor, explicit edge, generation, line, order, links', () => {
  const q = '鎮南將軍預之曾孫也';
  for (const [label, quote] of [['term without named ancestor', '之曾孫也'], ['ancestor without term', '鎮南將軍預'],
    ['other relative only', '成恭杜皇后諱陵陽'], ['no term', '京兆人']]) assert.equal(bind('p022', 's0044', quote), false, label);
  const cases = {
    'edge only strongly-inferred': ({ claim }) => { claim('c0759').certainty = 'strongly-inferred'; },
    'edge cites another unit': ({ claim }) => { claim('c0759').evidence = [P('s0045')]; },
    'target not an intermediary': ({ claim }) => { claim('c0759').value.intermediaryPersonIds = [P('p023')]; },
    'intermediary order reversed': ({ claim }) => { claim('c0759').value.intermediaryPersonIds = [P('p023'), P('p022')]; },
    'generation mismatch': ({ claim }) => { claim('c0759').value.generationDistance = 2; },
    'maternal line on 曾孫': ({ claim }) => { claim('c0759').value.line = 'maternal'; },
    'non-descendant role': ({ claim }) => { claim('c0759').value.objectRole = 'wife'; },
    'non-ancestor role': ({ claim }) => { claim('c0759').value.subjectRole = 'uncle'; },
    'incident link missing': ({ byId }) => drop(byId, 'p022', 'c0761'),
    'incident link not citing unit': ({ claim }) => { claim('c0761').evidence = [P('s0045')]; },
    'upper incident link missing': ({ byId }) => drop(byId, 'p021', 'c0760'),
    'non-incident link missing': ({ byId }) => drop(byId, 'p023', 'c0762'),
    'non-incident link outside chapter': ({ claim }) => { claim('c0762').evidence = ['jinshu:033:s0001']; },
    'adoptive link': ({ claim }) => { claim('c0760').value.parentage = 'adoptive'; },
    'non-parental link role': ({ claim }) => { claim('c0761').value.subjectRole = 'uncle'; },
    'non-child link role': ({ claim }) => { claim('c0761').value.objectRole = 'grandson'; },
    'female intermediary on paternal line': ({ claim }) => { claim('c0722').value.sex = 'female'; },
    'mother role on paternal line': ({ claim }) => { claim('c0761').value.subjectRole = 'mother'; },
    'sex conflict at endpoint': ({ claim }) => { claim('c0762').value.objectRole = 'son'; },
    'link line contradicts parent sex': ({ claim }) => { claim('c0762').value.line = 'maternal'; },
    'descendant unnamed in unit and not edge subject': ({ byId, claim }) => {
      byId.get(P('p020')).mentions = [];
      for (const id of ['c0090', 'c0091', 'c0092', 'c0093', 'c0094']) claim(id).evidence = [P('s0050')];
    },
    'ancestor cross-chapter': ({ byId }) => { byId.get(P('p021')).localId = 'jinshu:033:p021'; },
  };
  for (const [label, mutate] of Object.entries(cases)) assert.equal(bind('p022', 's0044', q, mutate), false, label);
});

test('descent negatives (外孫): female intermediary must be proved, ancestor anchored', () => {
  const q = '太尉王夷甫外孫';
  assert.equal(bind('p029', 's0063', '太尉王夷甫'), false);
  assert.equal(bind('p029', 's0063', '裴氏名穆'), false);
  assert.equal(bind('p029', 's0063', '太傅主簿遐女'), false, 'father, not maternal grandfather');
  const cases = {
    'paternal line on 外孫': ({ claim }) => { claim('c1872').value.line = 'paternal'; },
    'intermediary male (conflicts with mother role)': ({ claim }) => { claim('c0729').value.sex = 'male'; },
    'female not proved': ({ claim }) => {
      claim('c0729').value.sex = 'uncertain';
      Object.assign(claim('c0768').value, { subjectRole: 'parent' }); delete claim('c0768').value.line;
      claim('c0767').value.objectRole = 'child';
    },
    'grandfather link missing': ({ byId }) => drop(byId, 'p030', 'c0767'),
    'intermediary is a different person': ({ claim }) => { claim('c1872').value.intermediaryPersonIds = [P('p028')]; },
  };
  for (const [label, mutate] of Object.entries(cases)) assert.equal(bind('p029', 's0063', q, mutate), false, label);
});

test('maternal uncle negatives (舅): sibling, sexes, line, named uncle, elided subject', () => {
  const q = '依于舅濮陽吳氏';
  for (const quote of ['依于舅', '先適渤海田氏', '生一男而寡']) assert.equal(bind('p094', 's0191', quote), false, quote);
  const cases = {
    'sibling edge missing': ({ byId }) => drop(byId, 'p093', 'c1301'),
    'sibling edge paternal': ({ claim }) => { claim('c1301').value.line = 'paternal'; },
    'sibling edge not citing unit': ({ claim }) => { claim('c1301').evidence = [P('s0192')]; },
    'uncle female': ({ claim }) => { claim('c1299').value.value = 'female'; },
    'intermediary sex conflict': ({ claim }) => { claim('c1303').value.sex = 'male'; },
    'mother not proved female': ({ claim }) => { claim('c1303').value.sex = 'uncertain'; delete claim('c1257').value.kinshipTerm; },
    'mother edge not citing unit': ({ claim }) => { claim('c1257').evidence = [P('s0190')]; },
    'mother edge missing': ({ byId }) => drop(byId, 'p088', 'c1257'),
    'kin edge paternal': ({ claim }) => { claim('c1266').value.line = 'paternal'; },
    'kin edge strongly-inferred': ({ claim }) => { claim('c1266').certainty = 'strongly-inferred'; },
    'intermediary is a different person': ({ claim }) => { claim('c1266').value.intermediaryPersonIds = [P('p090')]; },
    'wrong role on kin edge': ({ claim }) => { claim('c1266').value.objectRole = 'father-in-law'; },
    'uncle unnamed in unit': ({ byId, claim }) => {
      byId.get(P('p093')).mentions = [];
      claim('c0373').evidence = [P('s0192')]; claim('c0374').evidence = [P('s0192')];
    },
    'elided niece without explicit Chinese name': ({ claim }) => { for (const id of ['c0350', 'c0351', 'c0352', 'c0353', 'c0354', 'c0355']) claim(id).certainty = 'strongly-inferred'; },
    'elided niece is not the edge subject': ({ byId }) => {
      const e = byId.get(P('p088')).claims.find(c => c.id === P('c1266'));
      drop(byId, 'p088', 'c1266');
      byId.get(P('p093')).claims.push({ ...e, subject: P('p093'), value: { ...e.value, personId: P('p088'), subjectRole: 'maternal-uncle', objectRole: 'niece' } });
    },
  };
  for (const [label, mutate] of Object.entries(cases)) assert.equal(bind('p094', 's0191', q, mutate), false, label);
});

test('unrelated unnamed relatives with a mentionException do not bind on a co-occurring term', () => {
  // p090 shares s0191 via spouse-of p094 but is no intermediary of any edge.
  assert.equal(bind('p090', 's0191', '依于舅濮陽吳氏', ({ byId }) => {
    const p = byId.get(P('p090'));
    p.mentionException = 'test';
    p.claims = p.claims.filter(c => c.predicate !== 'name');
    p.claims.push({ id: P('cY'), subject: P('p090'), predicate: 'name', value: { kind: 'descriptive-kinship', en: 'x' }, certainty: 'strongly-inferred', evidence: [P('s0191')] });
  }), false);
});

test('actual current Jinshu032 graphs pass native family integration; Shun binds directly',()=>{
 const people=new Map(packet.people.map(p=>[p.localId,p])),units=new Map(packet.units.map(u=>[P(u.id),u.zh]));
 for(const graph of packet.graphs){
  const run=()=>assertDossierPrimaryWitness(graph.witness,people.get(graph.personId),units,localNameKeys,new Map(),people);
  assert.doesNotThrow(run,graph.personId); // A separate spouse helper binds the entailed Tushan mate.
 }
});

test('ritual self-address does not prove unnamed biological intermediaries', () => {
  const prefix = 'ritual:001:';
  const sourceId = prefix + 's0001';
  const [ancestor, grandfather, father, descendant] = ['p001', 'p002', 'p003', 'p004'].map(id => ({
    localId: prefix + id, claims: [], mentions: [],
  }));
  const add = (subject, predicate, value, certainty) => subject.claims.push({
    subject: subject.localId, predicate, value, certainty, evidence: [sourceId],
  });
  add(ancestor, 'name', { kind: 'temple-name', zh: '高祖神堯皇帝' }, 'explicit');
  add(descendant, 'name', { kind: 'title-name', zh: '開元神武皇帝' }, 'explicit');
  for (const relative of [grandfather, father]) {
    relative.mentionException = 'Unnamed intermediary inferred only from the ritual address.';
    add(relative, 'name', { kind: 'descriptive-kinship', en: 'Intermediary ancestor' }, 'strongly-inferred');
  }
  for (const [parent, child] of [[ancestor, grandfather], [grandfather, father], [father, descendant]]) {
    add(parent, 'family-relationship', { relation: 'parent-of', personId: child.localId,
      kinshipTerm: { zh: '父' }, parentage: 'biological', line: 'paternal',
      subjectRole: 'father', objectRole: 'son' }, 'strongly-inferred');
  }
  add(descendant, 'family-relationship', { relation: 'descendant-of', personId: ancestor.localId,
    kinshipTerm: { zh: '曾孫' }, line: 'paternal', generationDistance: 3,
    subjectRole: 'great-grandson', objectRole: 'great-grandfather',
    intermediaryPersonIds: [grandfather.localId, father.localId] }, 'explicit');
  const people = new Map([ancestor, grandfather, father, descendant].map(p => [p.localId, p]));
  const address = '曾孫開元神武皇帝臣某，敢昭告于高祖神堯皇帝';
  const check = (relative, quote, passage = quote) => inferredIntermediaryWitness(relative, sourceId, quote,
    passage, people, unitNamesFor(sourceId), normalize);
  for (const relative of [grandfather, father]) {
    assert.equal(check(relative, address, `讀祝文曰：「${address}。」`), false);
    assert.equal(check(relative, address.replace('于', '於')), false);
  }
});

test('Liao 106 anonymous family witnesses bind only to their exact source paths', () => {
  const fixture = JSON.parse(readFileSync(new URL('./fixtures/liaoshi106-family-witness.json', import.meta.url), 'utf8'));
  function check(personId, unitId, edit = () => {}, quote) {
    const people = new Map(structuredClone(fixture.people).map(person => [person.localId, person]));
    const units = new Map(fixture.units.map(unit => [`liaoshi:106:${unit.id}`, unit.zh]));
    const localId = `liaoshi:106:${personId}`;
    const person = people.get(localId);
    edit(people, units);
    return assertDossierPrimaryWitness({
      localId, book: 'liaoshi', chapter: '106', unitId,
      quote: quote ?? units.get(`liaoshi:106:${unitId}`),
    }, person, units, localNameKeys, new Map(), people);
  }

  for (const [person, unit] of [['p007', 's0019'], ['p010', 's0033'], ['p011', 's0033']]) {
    assert.doesNotThrow(() => check(person, unit));
  }
  assert.throws(() => check('p007', 's0019', people => {
    const link = people.get('liaoshi:106:p007').claims.find(claim => claim.value.relation === 'parent-of');
    link.certainty = 'derived';
  }), /Witness does not support this person/);
  assert.throws(() => check('p007', 's0019', people => {
    const link = people.get('liaoshi:106:p007').claims.find(claim => claim.value.relation === 'parent-of');
    link.value.parentage = 'biological';
  }), /Witness does not support this person/);
  assert.throws(() => check('p010', 's0033', (_, units) => units.delete('liaoshi:106:s0032')), /Witness does not support this person/);
  assert.throws(() => check('p011', 's0033', people => people.delete('liaoshi:106:p010')), /Witness does not support this person/);
  assert.throws(() => check('p011', 's0033', () => {}, '父母蚤喪'), /Witness does not support this person/);
});

test('adjacent maternal niece and marriage clauses anchor her unnamed mother', () => {
  const scope = 'beiqishu:040:';
  const sourceId = scope + 's0006';
  const exact = '司馬子如執政，瑾取其外生皮氏女';
  const text = exact + '，由此擢拜中書舍人。';
  const run = (quote, mutate = () => {}) => {
    const [uncle, groom, niece, mother] = ['p001', 'p002', 'p003', 'p005'].map(id => ({
      localId:scope+id, claims:[], mentions:[],
    }));
    mother.mentionException='The mother is inferred only through the maternal niece relationship.';
    const add = (person, predicate, value, certainty) => {
      const row={subject:person.localId, predicate, value, certainty, evidence:[sourceId]};
      person.claims.push(row);
      return row;
    };
    const edge = (subject, personId, value, certainty = 'strongly-inferred') =>
      add(subject, 'family-relationship', {personId:personId.localId,...value}, certainty);
    const name=add(mother,'name',{kind:'descriptive-kinship'},'strongly-inferred');
    const kin=edge(niece,uncle,{relation:'kin-of',line:'maternal',kinshipTerm:{zh:'外生'},
      subjectRole:'maternal-niece',objectRole:'maternal-uncle',intermediaryPersonIds:[mother.localId]},'explicit');
    const parent=edge(mother,niece,{relation:'parent-of',parentage:'biological',subjectRole:'mother',objectRole:'daughter'});
    const sibling=edge(mother,uncle,{relation:'sibling-of',line:'maternal',subjectRole:'sister',objectRole:'brother'});
    const marriage=edge(groom,niece,{relation:'spouse-of',unionCategory:'marriage'},'explicit');
    const names=new Map([[uncle,['司馬子如']],[groom,['瑾']],[niece,['外生皮氏女']]]);
    const people=new Map([uncle,groom,niece,mother].map(person=>[person.localId,person]));
    mutate({uncle,groom,niece,mother,kin,parent,sibling,marriage,names,name,people});
    return inferredIntermediaryWitness(mother,sourceId,quote,text,people,person=>names.get(person)??[],normalize);
  };
  assert.equal(run(exact),true);
  for(const quote of ['外生','外生皮氏女','瑾取其外生皮氏女','司馬子如執政','司馬子如執政，瑾取其外生皮氏']) {
    assert.equal(run(quote),false,quote);
  }
  for(const mutate of [
    ({names,uncle})=>names.delete(uncle),
    ({names,groom})=>names.delete(groom),
    ({kin})=>{kin.value.intermediaryPersonIds=['beiqishu:040:p006'];},
    ({kin})=>{kin.value.line='paternal';},
    ({parent})=>{parent.value.negated=true;},
    ({sibling})=>{sibling.value.negated=true;},
    ({marriage})=>{marriage.value.negated=true;},
    ({marriage})=>{marriage.certainty='strongly-inferred';},
    ({name})=>{name.value.zh='皮氏女之母';},
  ]) assert.equal(run(exact,mutate),false);
});


test('maternal older cousin binds only the two distinct, source-supported sisters', () => {
  const prefix = 'beiqishu:029:';
  const sourceId = prefix + 's0125';
  const text = '及遷都鄴，曉便寓居清河，託從母兄崔悛宅。';
  const check = (options = {}) => {
    const [claimant, cousin, mother, aunt, bystander] = ['p007', 'p024', 'p066', 'p067', 'p068'].map(id => ({
      localId: prefix + id, claims: [], mentions: [],
    }));
    const add = (subject, predicate, value, certainty = 'strongly-inferred') => {
      const claim = { subject: subject.localId, predicate, value, certainty, evidence: [sourceId] };
      subject.claims.push(claim);
      return claim;
    };
    const name = add(claimant, 'name', { kind: 'given', zh: '曉' }, 'explicit');
    add(claimant, 'name', { kind: 'personal', zh: '李曉' }, 'explicit');
    const inferredName = add(mother, 'name', { kind: 'descriptive-kinship' });
    add(aunt, 'name', { kind: 'descriptive-kinship' });
    add(bystander, 'name', { kind: 'descriptive-kinship' });
    for (const person of [mother, aunt, bystander]) person.mentionException = 'Unnamed relative supported by the source relationship.';
    const kin = add(cousin, 'family-relationship', {
      relation: 'kin-of', subjectRole: 'cousin', objectRole: 'cousin', personId: claimant.localId,
      kinshipTerm: { zh: '從母兄' }, line: 'maternal', intermediaryPersonIds: [mother.localId, aunt.localId],
    }, 'explicit');
    const parent = add(mother, 'family-relationship', {
      relation: 'parent-of', personId: claimant.localId, subjectRole: 'mother', objectRole: 'son',
      parentage: 'biological', line: 'maternal',
    });
    add(aunt, 'family-relationship', {
      relation: 'parent-of', personId: cousin.localId, subjectRole: 'mother', objectRole: 'son',
      parentage: 'biological', line: 'maternal',
    });
    const sibling = add(mother, 'family-relationship', {
      relation: 'sibling-of', personId: aunt.localId, subjectRole: 'sister', objectRole: 'sister', line: 'maternal',
    });
    const people = new Map([claimant, cousin, mother, aunt, bystander].map(person => [person.localId, person]));
    const named = new Map([[cousin.localId, ['崔悛']]]);
    options.mutate?.({ claimant, cousin, mother, aunt, kin, parent, sibling, name, inferredName, named });
    const target = options.target === 'aunt' ? aunt : options.target === 'bystander' ? bystander : mother;
    return inferredIntermediaryWitness(target, sourceId, options.quote ?? text, text,
      people, person => named.get(person.localId) ?? [], normalize);
  };
  assert.equal(check(), true);
  assert.equal(check({ target: 'aunt' }), true);
  assert.equal(check({ target: 'bystander' }), false);
  assert.equal(check({ quote: '託從母兄崔悛宅。' }), false);
  for (const mutate of [
    ({ cousin, named }) => named.delete(cousin.localId),
    ({ name }) => { name.value.zh = '明'; },
    ({ kin }) => { kin.value.line = 'paternal'; },
    ({ kin }) => { kin.value.intermediaryPersonIds = [kin.value.intermediaryPersonIds[0]]; },
    ({ parent }) => { parent.value.parentage = 'adoptive'; },
    ({ parent }) => { parent.value.negated = true; },
    ({ sibling }) => { sibling.value.negated = true; },
    ({ inferredName }) => { inferredName.value.zh = '李曉母'; },
  ]) assert.equal(check({ mutate }), false);
});

test('named maternal cousins support both unnamed mothers through the exact pedigree in the source unit', () => {
  const scope = 'beiqishu:050:';
  const sourceId = scope + 's0199';
  const clause = '鳳母鮮于，段孝言之從母子姊也';
  const passage = clause + '，為此偏相參附，奏遣監造晉陽宮。';
  const bind = (motherIndex, quote = passage, edit = () => {}) => {
    const [son, elder, cousin, elderMother, cousinMother] = ['p005', 'p061', 'p062', 'p063', 'p064'].map(id => ({
      localId: scope + id, claims: [], mentions: [],
    }));
    const relation = (subject, value, certainty = 'strongly-inferred') => ({
      subject: subject.localId, predicate: 'family-relationship', value, certainty, evidence: [sourceId],
    });
    const maternity = (mother, child, role, certainty) => relation(mother, {
      relation: 'parent-of', personId: child.localId, kinshipTerm: { zh: '母' },
      parentage: 'biological', subjectRole: 'mother', objectRole: role,
    }, certainty);
    const elderLink = maternity(elderMother, elder, 'daughter');
    const cousinLink = maternity(cousinMother, cousin, 'son');
    const namedSonLink = maternity(elder, son, 'son', 'explicit');
    const kin = relation(elder, {
      relation: 'kin-of', personId: cousin.localId, line: 'maternal', subjectRelativeAge: 'elder',
      kinshipTerm: { zh: '從母子姊' }, intermediaryPersonIds: [elderMother.localId, cousinMother.localId],
    }, 'explicit');
    const sisters = relation(elderMother, {
      relation: 'sibling-of', personId: cousinMother.localId, kinshipTerm: { zh: '姊妹' }, line: 'maternal',
    });
    elder.claims.push(namedSonLink, kin);
    elderMother.claims.push(elderLink, sisters);
    cousinMother.claims.push(cousinLink);
    for (const [mother, child] of [[elderMother, '鮮于'], [cousinMother, '段孝言']]) {
      mother.mentionException = 'The named cousins identify their unnamed mothers.';
      mother.claims.push({ subject: mother.localId, predicate: 'name', value: { kind: 'descriptive-kinship', zh: child + '之母' },
        certainty: 'strongly-inferred', evidence: [sourceId] });
    }
    const names = new Map([[son.localId, ['鳳']], [elder.localId, ['鮮于']], [cousin.localId, ['段孝言']]]);
    const people = new Map([son, elder, cousin, elderMother, cousinMother].map(row => [row.localId, row]));
    edit({ elderLink, cousinLink, namedSonLink, kin, sisters, names, son, elderMother, cousinMother });
    return inferredIntermediaryWitness([elderMother, cousinMother][motherIndex], sourceId, quote, passage,
      people, person => names.get(person.localId) ?? [], normalize);
  };
  for (const index of [0, 1]) {
    assert.equal(bind(index), true);
    assert.equal(bind(index, clause), true);
    assert.equal(bind(index, '段孝言之從母子姊也'), false);
    assert.equal(bind(index, passage, ({ namedSonLink }) => { namedSonLink.evidence = [scope + 's0200']; }), false);
    assert.equal(bind(index, passage, ({ elderLink }) => { elderLink.value.negated = true; }), false);
    assert.equal(bind(index, passage, ({ cousinLink }) => { cousinLink.value.parentage = 'adoptive'; }), false);
    assert.equal(bind(index, passage, ({ sisters }) => { sisters.value.line = 'paternal'; }), false);
    assert.equal(bind(index, passage, ({ names, son }) => { names.delete(son.localId); }), false);
    assert.equal(bind(index, passage, ({ names, son }) => {
      names.delete(son.localId);
      for (const [kind, zh] of [['given', '鳳'], ['personal-name', '韓鳳']]) {
        son.claims.push({ subject: son.localId, predicate: 'name', value: { kind, zh },
          certainty: 'explicit', evidence: [scope + 's0179'] });
      }
    }), true);
    assert.equal(bind(index, passage, ({ kin, elderMother }) => { kin.value.intermediaryPersonIds[1] = elderMother.localId; }), false);
    assert.equal(bind(index, passage, ({ kin }) => { kin.value.subjectRelativeAge = 'younger'; }), false);
  }
});

test('an adjacent named biography binds an unnamed mother through a titled maternal uncle', () => {
  const scope = 'liangshu:019:', intro = scope + 's0048', unit = scope + 's0049';
  const text = '其舅雍州刺史宗愨，嘗陳器物，試諸甥侄。';
  function match(mutate = () => {}) {
    const sources = new Map([[intro, '樂藹字蔚遠，南陽淯陽人。'], [unit, text]]);
    const [nephew, uncle, mother] = ['p003', 'p035', 'p036'].map(id => ({
      localId: scope + id, claims: [], mentions: [],
    }));
    mother.mentionException = 'Unnamed maternal intermediary';
    const add = (person, predicate, value, certainty = 'strongly-inferred', evidence = [unit]) => {
      const claim = { subject: person.localId, predicate, value, certainty, evidence };
      person.claims.push(claim);
      return claim;
    };
    add(mother, 'name', { kind: 'descriptive-kinship', en: 'Mother of Yue Ai' });
    const relationship = add(nephew, 'family-relationship', { relation: 'kin-of', personId: uncle.localId,
      kinshipTerm: { zh: '舅' }, line: 'maternal', subjectRole: 'nephew', objectRole: 'maternal-uncle',
      intermediaryPersonIds: [mother.localId] }, 'explicit');
    const parent = add(nephew, 'family-relationship', { relation: 'child-of', personId: mother.localId,
      kinshipTerm: { zh: '母' }, parentage: 'biological', line: 'maternal' });
    const sibling = add(uncle, 'family-relationship', { relation: 'sibling-of', personId: mother.localId });
    const people = new Map([nephew, uncle, mother].map(p => [p.localId, p]));
    const evidence = new Map([[nephew.localId + intro, ['樂藹']], [uncle.localId + unit, ['宗愨']]]);
    const fixture = { sources, relationship, parent, sibling, people, evidence, quote: text, mother };
    mutate(fixture);
    return inferredIntermediaryWitness(mother, unit, fixture.quote, sources.get(unit), people,
      (relative, evidenceUnit = unit) => evidence.get(relative.localId + evidenceUnit) ?? [], normalize, sources);
  }
  assert.equal(match(), true);
  for (const [description, mutate] of Object.entries({
    'cropped quote': f => { f.quote = '舅雍州刺史宗愨'; },
    'absent introduction': f => f.sources.delete(intro),
    'wrong nephew': f => f.sources.set(intro, '張甲字蔚遠。'),
    'intervening unit': f => f.sources.set(intro + 'a', '他事。'),
    'wrong named uncle': f => { f.quote = text.replace('宗愨', '張甲'); f.sources.set(unit, f.quote); },
    'negated kinship': f => { f.relationship.value.negated = true; },
    'negated parent': f => { f.parent.value.negated = true; },
    'negated sibling': f => { f.sibling.value.negated = true; },
    'wrong mother': f => { f.relationship.value.intermediaryPersonIds = [scope + 'p037']; },
    'contradictory sex': f => { f.mother.claims.push({ predicate: 'sex', value: { sex: 'male' } }); },
  })) assert.equal(match(mutate), false, description);
});
