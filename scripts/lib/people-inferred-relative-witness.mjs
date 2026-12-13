// Bind unnamed relatives to source-attested relationships and adjacent name evidence.
export function inferredKinshipWitness(person, sourceId, quote, units, people, namesAt, normalize) {
  if (typeof quote !== 'string' || !(quote.includes('母即其姑') || quote.includes('，異母弟也。') ||
      quote.includes('以兄女妻之'))) return false;
  const parsed = /^(.*:)s(\d+)$/u.exec(sourceId);
  if (!parsed || !(people instanceof Map) || !person.localId.startsWith(parsed[1]) ||
      quote !== units.get(sourceId) || !person.mentionException?.trim() || person.mentions.length) return false;
  const [, prefix, ordinal] = parsed;
  const neighbor = offset => prefix + 's' + String(Number(ordinal) + offset).padStart(ordinal.length, '0');
  const names = person.claims.filter(claim => claim.predicate === 'name');
  if (!names.length || !names.every(claim =>
    claim.subject === person.localId && claim.value.kind === 'descriptive-kinship' &&
    claim.certainty === 'strongly-inferred' && claim.evidence.includes(sourceId))) return false;

  const get = id => typeof id === 'string' && id.startsWith(prefix) ? people.get(id) : undefined;
  const edges = (relative, certainty, expected) => (relative?.claims ?? []).filter(claim =>
    claim.subject === relative.localId && claim.predicate === 'family-relationship' &&
    claim.evidence.includes(sourceId) && claim.certainty === certainty && !claim.value.negated &&
    Object.entries(expected).every(([key, value]) => claim.value[key] === value));
  const named = (relative, at, predicate) => relative && namesAt(relative, at).some(name =>
    [...name].length > 1 && predicate(name));
  const pointsTo = (relative, certainty, fields, other) => !!other &&
    edges(relative, certainty, {...fields, personId: other.localId}).length === 1;
  const graph = [...people.values()].filter(relative => relative.localId.startsWith(prefix));
  const clauses = normalize(quote).split(/[，。；]/u);

  // A named person's mother is the subject's paternal aunt, so the graph
  // must link that aunt's unnamed brother to the named subject as his father.
  if (quote.includes('母即其姑')) {
    const parents = edges(person, 'strongly-inferred', {relation:'parent-of', parentage:'biological', subjectRole:'father', objectRole:'son'});
    if (parents.length !== 1 || parents[0].value.kinshipTerm?.zh !== '父') return false;
    const child = get(parents[0].value.personId);
    const heading = units.get(neighbor(-1)) ?? '';
    if (!named(child, neighbor(-1), name => normalize(heading).includes(name) && heading.startsWith('◎'))) return false;
    const aunts = edges(child, 'explicit', {relation:'kin-of', line:'paternal', subjectRole:'nephew', objectRole:'paternal-aunt'});
    if (aunts.length !== 1 || aunts[0].value.kinshipTerm?.zh !== '姑') return false;
    const aunt = get(aunts[0].value.personId);
    if (!pointsTo(aunt, 'strongly-inferred', {relation:'sibling-of', line:'paternal'}, person)) return false;
    const namedNephews = graph.filter(relative => named(relative, sourceId, name => clauses.includes(name + normalize('母即其姑'))) &&
      pointsTo(relative, 'explicit', {relation:'child-of', parentage:'biological', subjectRole:'son', objectRole:'mother'}, aunt));
    return namedNephews.length === 1 && new Set([person, child, aunt, namedNephews[0]]).size === 4;
  }

  // 異母弟 distinguishes two mothers. The younger brother is named in the
  // sentence, and the following unit binds the elided older brother.
  const youngerName = /^(\p{Script=Han}{2,5})，異母弟也。$/u.exec(quote)?.[1];
  if (youngerName) {
    const youngerCandidates = graph.filter(relative => named(relative, sourceId, name => name === normalize(youngerName)));
    if (youngerCandidates.length !== 1) return false;
    const [younger] = youngerCandidates;
    const olderCandidates = graph.filter(relative => named(relative, neighbor(1), name =>
      normalize(units.get(neighbor(1)) ?? '').startsWith(name + normalize('嘗曰'))) && pointsTo(relative, 'explicit', {
      relation:'sibling-of', sharedParentage:'paternal-half', subjectRole:'elder-brother', objectRole:'younger-brother',
    }, younger));
    if (olderCandidates.length !== 1) return false;
    const [older] = olderCandidates;
    const mothers = child => graph.filter(relative => pointsTo(relative, 'strongly-inferred', {
      relation:'parent-of', parentage:'biological', subjectRole:'mother', objectRole:'son',
    }, child));
    const elderMothers = mothers(older), youngerMothers = mothers(younger);
    return elderMothers.length === 1 && youngerMothers.length === 1 &&
      new Set([elderMothers[0], youngerMothers[0], older, younger]).size === 4 &&
      (elderMothers[0] === person || youngerMothers[0] === person);
  }

  // An elder brother is the unnamed intermediary of the named uncle's niece.
  if (!quote.includes('以兄女妻之')) return false;
  const siblings = edges(person, 'strongly-inferred', {
    relation:'sibling-of', subjectRole:'elder-brother', objectRole:'younger-brother', subjectRelativeAge:'elder',
  });
  if (siblings.length !== 1 || siblings[0].value.kinshipTerm?.zh !== '兄') return false;
  const uncle = get(siblings[0].value.personId);
  if (!named(uncle, sourceId, name => clauses.includes(name + normalize('以兄女妻之')))) return false;
  const nieces = graph.filter(relative => {
    const kin = edges(relative, 'explicit', {relation:'kin-of', personId:uncle.localId,
      subjectRole:'niece', objectRole:'uncle', line:'paternal'});
    return kin.length === 1 && kin[0].value.kinshipTerm?.zh === '兄女' &&
      kin[0].value.intermediaryPersonIds?.length === 1 && kin[0].value.intermediaryPersonIds[0] === person.localId &&
      pointsTo(relative, 'strongly-inferred', {relation:'child-of', parentage:'biological', subjectRole:'daughter', objectRole:'father'}, person);
  });
  return nieces.length === 1 && new Set([nieces[0], uncle, person]).size === 3;
}
