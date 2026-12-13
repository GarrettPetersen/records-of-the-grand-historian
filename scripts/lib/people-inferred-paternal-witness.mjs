// A named subject followed by his named paternal grandfather can identify the
// intervening father through two source-bound parent links.
export function inferredFatherFromGrandfatherWitness(father, sourceId, quote, sourceUnits, people, namesAt) {
  const position = /^(.*:)s([0-9]+)$/u.exec(sourceId);
  if (!position || !(people instanceof Map) || !father.localId.startsWith(position[1]) ||
      !father.mentionException?.trim() || father.mentions.length || father.preferredNameSuggestion?.zh ||
      typeof quote !== 'string' || quote !== sourceUnits.get(sourceId)) return false;
  const [, prefix, ordinal] = position;
  const headingId = prefix + 's' + String(Number(ordinal) - 1).padStart(ordinal.length, '0');
  const heading = /^(\p{Script=Han}{2,7})，?字\p{Script=Han}{1,6}，[^，。；]+人也。$/u.exec(sourceUnits.get(headingId) ?? '');
  const grandfather = /^祖父(\p{Script=Han}{1,3})，字\p{Script=Han}{1,6}(?=[，。])/u.exec(quote);
  if (!heading || !grandfather) return false;
  const names = father.claims.filter(c => c.predicate === 'name');
  if (!names.length || !names.every(c => c.subject === father.localId && c.certainty === 'strongly-inferred' &&
      c.value.kind === 'descriptive-kinship' && !c.value.zh && c.evidence.includes(sourceId))) return false;

  const family = (person, terms) => person.claims.filter(c => c.subject === person.localId &&
    c.predicate === 'family-relationship' && c.evidence.includes(sourceId) && !c.value.negated &&
    Object.entries(terms).every(([key, value]) => c.value[key] === value));
  const children = family(father, { relation: 'parent-of', subjectRole: 'father', objectRole: 'son', parentage: 'biological' });
  if (children.length !== 1 || children[0].certainty !== 'strongly-inferred' ||
      children[0].value.kinshipTerm?.zh !== '父' || (children[0].value.line ?? 'paternal') !== 'paternal' ||
      (children[0].value.generationDistance ?? 1) !== 1) return false;
  const child = people.get(children[0].value.personId);
  if (!child?.localId.startsWith(prefix) || child === father || !namesAt(child, headingId, heading[1])) return false;
  const grandparents = family(child, { relation: 'child-of', subjectRole: 'grandson', objectRole: 'grandfather',
    generationDistance: 2, line: 'paternal', parentage: 'biological' });
  if (grandparents.length !== 1 || grandparents[0].certainty !== 'explicit' ||
      grandparents[0].value.kinshipTerm?.zh !== '祖父') return false;
  const ancestor = people.get(grandparents[0].value.personId);
  if (!ancestor?.localId.startsWith(prefix) || ancestor === child || ancestor === father ||
      !namesAt(ancestor, sourceId, grandfather[1])) return false;
  const links = family(ancestor, { relation: 'parent-of', subjectRole: 'father', objectRole: 'son',
    personId: father.localId, line: 'paternal', parentage: 'biological' });
  return links.length === 1 && links[0].certainty === 'strongly-inferred' &&
    links[0].value.kinshipTerm?.zh === '祖父' && (links[0].value.generationDistance ?? 1) === 1;
}

// A source-audited paternal kinship graph can individuate an unnamed father.
// This is witness binding, not content approval or a new direct name mention.
export function inferredPaternalWitness(person, sourceId, quote, text, sourcePeople, nameOccurs) {
  const names = person.claims.filter(c => c.predicate === 'name');
  if (!(sourcePeople instanceof Map) || typeof nameOccurs !== 'function' ||
      typeof text !== 'string' || typeof quote !== 'string' || !/\p{Script=Han}/u.test(quote) || !text.includes(quote) ||
      typeof person.mentionException !== 'string' || !person.mentionException.trim() ||
      (person.mentions ?? []).length || !names.length ||
      !names.every(c => c.certainty === 'strongly-inferred' && c.value.kind === 'descriptive-kinship') ||
      !person.claims.some(c => c.predicate === 'attestation' && c.certainty === 'strongly-inferred' && c.evidence.includes(sourceId))) return false;
  const prefix = person.localId.split(':').slice(0, 2).join(':') + ':';
  const people = [...sourcePeople.values()].filter(p => p.localId.startsWith(prefix));
  const edges = p => p.claims.filter(c => c.subject === p.localId && c.predicate === 'family-relationship' && c.evidence.includes(sourceId));
  const fatherOf = (father, child) => edges(father).some(c => c.certainty === 'strongly-inferred' &&
    c.value.relation === 'parent-of' && c.value.personId === child.localId && c.value.line === 'paternal' &&
    c.value.subjectRole === 'father' && c.value.objectRole === 'son' && c.value.kinshipTerm?.zh === '父') ||
    edges(child).some(c => c.certainty === 'strongly-inferred' && c.value.relation === 'child-of' &&
      c.value.personId === father.localId && c.value.line === 'paternal' && c.value.subjectRole === 'son' &&
      c.value.objectRole === 'father' && c.value.kinshipTerm?.zh === '父');
  const brothers = (a, b, uncleTerm = null) => [[a, b], [b, a]].some(([subject, object]) =>
    edges(subject).some(c => c.certainty === 'strongly-inferred' && c.value.relation === 'sibling-of' &&
      c.value.personId === object.localId && c.value.line === 'paternal' &&
      // 伯父/叔父 also constrain the father's age relative to his brother.
      (!uncleTerm || !c.value.subjectRelativeAge || c.value.subjectRelativeAge ===
        ((subject.localId === person.localId) === (uncleTerm === '伯父') ? 'younger' : 'elder'))));
  // A named 伯父/叔父 and the explicitly recorded nephew individuate the father.
  // The narrative subject can be elided; the named uncle must occur IN the quote.
  for (const relative of people) for (const edge of edges(relative)) {
    const v = edge.value;
    if (edge.certainty !== 'explicit' || v.relation !== 'kin-of' || v.line !== 'paternal' ||
        !['伯父', '叔父'].includes(v.kinshipTerm?.zh) || !quote.includes(v.kinshipTerm.zh) ||
        !Array.isArray(v.intermediaryPersonIds) || v.intermediaryPersonIds.length !== 1 ||
        v.intermediaryPersonIds[0] !== person.localId) continue;
    const other = sourcePeople.get(v.personId);
    if (!other || other.localId !== v.personId || !other.localId.startsWith(prefix)) continue;
    for (const [child, uncle] of [[relative, other], [other, relative]]) {
      if (new Set([child.localId, uncle.localId, person.localId]).size !== 3 ||
          !fatherOf(person, child) || !brothers(person, uncle, v.kinshipTerm.zh)) continue;
      if (nameOccurs(uncle, quote)) return true;
    }
  }
  // X從父兄Y names the two paternal cousins in order. The explicit
  // intermediary identifies Y's unnamed father through X's separately
  // attested father and the inferred sibling link between the two fathers.
  const elderCousin = /^([^，。；、]+)從父兄([^，。；、]+)[，。；、]/u.exec(quote);
  if (quote === text && elderCousin) {
    for (const child of people) for (const edge of edges(child)) {
      const { value } = edge;
      if (child.localId === person.localId || edge.certainty !== 'explicit' || value.relation !== 'kin-of' ||
          value.line !== 'paternal' || value.kinshipTerm?.zh !== '從父兄' ||
          value.subjectRole !== 'elder-paternal-cousin' || value.objectRole !== 'younger-paternal-cousin' ||
          value.intermediaryPersonIds?.length !== 1 || value.intermediaryPersonIds[0] !== person.localId ||
          !nameOccurs(child, elderCousin[2])) continue;
      const cousin = sourcePeople.get(value.personId);
      if (!cousin || !cousin.localId.startsWith(prefix) || !nameOccurs(cousin, elderCousin[1]) ||
          new Set([child.localId, cousin.localId, person.localId]).size !== 3) continue;
      const isFather = (c, son) => c.value.personId === son.localId && c.value.relation === 'parent-of' &&
        c.value.parentage === 'biological' && c.value.kinshipTerm?.zh === '父' &&
        c.value.subjectRole === 'father' && c.value.objectRole === 'son' &&
        (c.value.line === undefined || c.value.line === 'paternal') && c.value.negated === undefined;
      if (!edges(person).some(c => c.certainty === 'strongly-inferred' && isFather(c, child))) continue;
      if (people.some(father => new Set([father.localId, child.localId, cousin.localId, person.localId]).size === 4 &&
          brothers(person, father) && father.claims.some(c => c.subject === father.localId &&
            c.predicate === 'family-relationship' && c.certainty === 'explicit' &&
            c.evidence.some(id => id.startsWith(prefix)) && isFather(c, cousin)))) return true;
    }
  }
  // 從弟 X ... Y 子: X is a paternal cousin and Y his explicit father.
  // Together with the two fathers' sibling edge this individuates the other
  // father, without guessing a personal name or requiring an invented mention.
  if (!quote.includes('從弟') || !quote.includes('子')) return false;
  for (const child of people) {
    if (child.localId === person.localId || !fatherOf(person, child)) continue;
    for (const cousinEdge of edges(child)) {
      const v = cousinEdge.value;
      if (cousinEdge.certainty !== 'explicit' || v.relation !== 'kin-of' || v.line !== 'paternal' || v.kinshipTerm?.zh !== '從弟') continue;
      const cousin = sourcePeople.get(v.personId);
      if (!cousin || cousin.localId !== v.personId || !cousin.localId.startsWith(prefix) || !nameOccurs(cousin, quote)) continue;
      for (const uncle of people) {
        if (new Set([person.localId, child.localId, cousin.localId, uncle.localId]).size !== 4 || !brothers(person, uncle)) continue;
        if (edges(uncle).some(c => c.certainty === 'explicit' && c.value.relation === 'parent-of' &&
            c.value.personId === cousin.localId && c.value.line === 'paternal' &&
            c.value.kinshipTerm?.zh === '子' && c.value.subjectRole === 'father' && c.value.objectRole === 'son') &&
            nameOccurs(uncle, quote)) return true;
      }
    }
  }
  return false;
}

// A list of named officeholders followed by 皆有父 explicitly individuates
// each officeholder's unnamed father without assigning a Chinese name to him.
export function collectiveNamedSonsFatherWitness(father, sourceId, quote, sourceUnits, people, namesAt) {
  const prefix = sourceId.slice(0, sourceId.lastIndexOf(':') + 1);
  if (!(people instanceof Map) || !father.localId.startsWith(prefix) ||
      !father.mentionException?.trim() || father.mentions.length || father.preferredNameSuggestion?.zh ||
      typeof quote !== 'string' || quote !== sourceUnits.get(sourceId)) return false;

  const passage = /^(?:是時，)?(?<sons>\p{Script=Han}{2,7}(?:、\p{Script=Han}{2,7})+)等同時將相，皆有父在\p{Script=Han}{2,7}[，。]/u.exec(quote);
  if (!passage) return false;
  const sons = passage.groups.sons.split('、');
  if (new Set(sons).size !== sons.length) return false;

  const fatherNames = father.claims.filter(claim => claim.predicate === 'name');
  if (!fatherNames.length || !fatherNames.every(claim => claim.subject === father.localId &&
      claim.value.kind === 'descriptive-kinship' && !claim.value.zh && claim.evidence.includes(sourceId))) return false;

  const localPeople = [...people.values()].filter(person => person.localId.startsWith(prefix));
  const linkedFathers = new Set();
  let namedSon = null;
  for (const name of sons) {
    const named = localPeople.filter(person => namesAt(person, sourceId, name));
    if (named.length !== 1) return false;
    const [son] = named;
    const links = son.claims.filter(claim => claim.subject === son.localId &&
      claim.predicate === 'family-relationship' && claim.evidence.includes(sourceId) &&
      !claim.value.negated && claim.value.relation === 'child-of' && claim.value.objectRole === 'father');
    if (links.length !== 1) return false;
    const [link] = links;
    const { personId, kinshipTerm, parentage, subjectRole, line, generationDistance } = link.value;
    if (link.certainty !== 'explicit' || kinshipTerm?.zh !== '父' || parentage !== 'biological' ||
        subjectRole !== 'son' || (line ?? 'paternal') !== 'paternal' || (generationDistance ?? 1) !== 1 ||
        !personId?.startsWith(prefix) || personId === son.localId || !people.has(personId) ||
        linkedFathers.has(personId)) return false;
    linkedFathers.add(personId);
    if (personId === father.localId) namedSon = son;
  }
  const sonName = namedSon?.preferredNameSuggestion?.en;
  return !!sonName && fatherNames.every(claim => claim.value.en === `Father of ${sonName}`);
}
