// A precise local allusion can attest a person whose name is supplied only
// in its documented parallel. Keep the local English occurrence English-only.
const local = { book: 'beiqishu', chapter: '003', unitId: 's0104', quote: '太上囚楚，乞羹自若。' };
const parallel = { book: 'shiji', chapter: '007', unitId: 's0458',
  quote: '漢王曰：「吾與項羽俱北面受命懷王，曰『約為兄弟』，吾翁即若翁，必欲烹而翁，則幸分我一桮羹。」' };

const targetId = 'beiqishu:003:p042';

export function parallelIdentitySource(localId) {
  if (localId !== targetId) return null;
  const { book, chapter, unitId } = parallel;
  return { book, chapter, unitId };
}

const sourceId = ({ book, chapter, unitId }) => [book, chapter, unitId].join(':');

export function isDocumentedParallelWitness(witness) {
  return witness.localId === targetId && sourceId(witness) === sourceId(parallel);
}

export function parallelIdentityWitnessPair(person, sourceUnits) {
  const localId = person.localId;
  if (!parallelIdentitySource(localId) || person.preferredNameSuggestion.en !== 'King of Han' ||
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
  const expected = parallelIdentityWitnessPair(person, sourceUnits);
  if (!expected.length) return [];
  const exact = expected.map(row => witnesses.filter(witness => witness.localId === row.localId &&
    sourceId(witness) === sourceId(row) && witness.quote === row.quote));
  return exact.every(rows => rows.length === 1) ? exact.flat() : [];
}
