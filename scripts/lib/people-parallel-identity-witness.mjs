// A precise local allusion can attest a person whose name is supplied only
// in its documented parallel. Keep the local English occurrence English-only.
const local = { book: 'beiqishu', chapter: '003', unitId: 's0104', quote: '太上囚楚，乞羹自若。' };
const parallel = { book: 'shiji', chapter: '007', unitId: 's0458',
  quote: '漢王曰：「吾與項羽俱北面受命懷王，曰『約為兄弟』，吾翁即若翁，必欲烹而翁，則幸分我一桮羹。」' };

const targetId = 'beiqishu:003:p042';
const tianzuoId = 'liaoshi:097:p013';
const tianzuoLocal = { book: 'liaoshi', chapter: '097', unitId: 's0018', quote: '乾統初，乞致仕，不許，止罷招討。' };
const tianzuoAnnals = [
  { book: 'liaoshi', chapter: '027', unitId: 's0239', quote: '天祚皇帝，諱延禧，字延甯，小字阿果。' },
  { book: 'liaoshi', chapter: '027', unitId: 's0001', quote: '壽隆七年[1]正月甲戌，道宗崩，奉遺詔即皇帝位於柩前。' },
  { book: 'liaoshi', chapter: '027', unitId: 's0002', quote: '群臣上尊號曰天祚皇帝。' },
  { book: 'liaoshi', chapter: '027', unitId: 's0003', quote: '二月壬辰朔，改元乾統，大赦。' },
];
const externalSources = new Map([[targetId, [parallel]], [tianzuoId, tianzuoAnnals]]);

export function parallelIdentitySources(localId) {
  return (externalSources.get(localId) ?? []).map(({ book, chapter, unitId }) => ({ book, chapter, unitId }));
}

const sourceId = ({ book, chapter, unitId }) => [book, chapter, unitId].join(':');

export function isDocumentedParallelWitness(witness) {
  return parallelIdentitySources(witness.localId).some(unit => sourceId(unit) === sourceId(witness));
}

function tianzuoWitnesses(person, sourceUnits) {
  const localId = person.localId;
  const evidence = [tianzuoLocal, ...tianzuoAnnals];
  if (person.preferredNameSuggestion.en !== 'Emperor Tianzuo' || person.preferredNameSuggestion.zh ||
    person.mentions.length || evidence.some(unit => sourceUnits.get(sourceId(unit)) !== unit.quote)) return [];
  const localSource = sourceId(tianzuoLocal);
  const localClaims = person.claims.filter(claim =>
    claim.subject === localId && claim.evidence.length === 1 && claim.evidence[0] === localSource);
  const title = localClaims.some(claim => claim.predicate === 'name' && claim.certainty === 'strongly-inferred' &&
    claim.value.kind === 'title' && claim.value.en === 'Emperor Tianzuo' && !claim.value.zh);
  const refusal = localClaims.some(claim => claim.predicate === 'attestation' &&
    claim.certainty === 'explicit-event-contextual-date' && claim.value.sourceDate?.text === '乾統初' &&
    claim.value.sourceDate.reignId === 'liao-qiantong' &&
    claim.value.event === 'The emperor refused Wotela’s request to retire in early Qiantong.' &&
    claim.value.qualitative === 'Early in the Qiantong era; the source does not specify a year.' &&
    !['westernYear','westernInterval','westernBounds'].some(key => Object.hasOwn(claim.value,key)));
  return title && refusal ? evidence.map(unit => ({ localId, ...unit })) : [];
}

export function parallelIdentityWitnesses(person, sourceUnits) {
  const localId = person.localId;
  if (localId === tianzuoId) return tianzuoWitnesses(person, sourceUnits);
  if (localId !== targetId || person.preferredNameSuggestion.en !== 'King of Han' ||
    person.preferredNameSuggestion.zh || sourceUnits.get(sourceId(local)) !== local.quote ||
    sourceUnits.get(sourceId(parallel)) !== parallel.quote) return [];

  const cited = (claim, predicate) => claim.subject === localId && claim.predicate === predicate &&
    claim.certainty === 'strongly-inferred' && claim.evidence.length === 1 && claim.evidence[0] === sourceId(local);
  const englishTitle = person.claims.some(claim => cited(claim, 'name') && claim.value.kind === 'title' &&
    claim.value.en === 'King of Han' && !claim.value.zh);
  const speaker = person.claims.some(claim => cited(claim, 'event-participation') &&
    claim.value.kind === 'retrospective-reference' && claim.value.role === 'speaker' &&
    claim.value.receptionType === 'retrospective' && claim.value.provenance?.mode === 'named-source-report' &&
    claim.value.provenance.sourceWork?.zh === '史記' && claim.value.provenance.sourceRef === parallel.chapter);
  const mention = person.mentions.some(row => row.person === localId && row.unit.id === local.unitId &&
    row.kind === 'title-reference' && row.spans.zh.length === 0 &&
    row.spans.en.some(span => span.exact === 'King of Han'));
  if (!englishTitle || !speaker || !mention) return [];
  return [{ localId, ...local }, { localId, ...parallel }];
}

export function reviewedParallelIdentityWitnesses(person, sourceUnits, witnesses) {
  const expected = parallelIdentityWitnesses(person, sourceUnits);
  if (!expected.length) return [];
  const exact = expected.map(row => witnesses.filter(witness => witness.localId === row.localId &&
    sourceId(witness) === sourceId(row) && witness.quote === row.quote));
  return exact.every(rows => rows.length === 1) ? exact.flat() : [];
}
