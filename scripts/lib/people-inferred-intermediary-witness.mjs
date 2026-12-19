// Binds a native Chinese witness to an unnamed person recorded as the
// intermediary of an explicit kinship edge (X孫, X之曾孫, X外孫, 舅Y, X之婿/壻, 其女婿). The person is
// individuated only by a verified graph path between source-bound endpoints.
// This is witness binding: it supplies no literal name or mention and does
// not review any asserted identity, name, date or content.

// Descent terms: ancestor → intermediaries (in listed order) → descendant.
const DESCENT = new Map([
  ['孫', { generation: 2, line: 'paternal', requireNamedGrandson: true }],
  ['曾孫', { generation: 3, line: 'paternal' }],
  ['外孫', { generation: 2, line: 'maternal' }],
]);
// 舅: nephew/niece ← mother (the intermediary) — sibling — maternal uncle.
const UNCLE = '舅';
const PARENT_TERM = new Map([['父', ['parent', 'male']], ['母', ['parent', 'female']], ['女', ['child', 'female']], ['男', ['child', 'male']]]);

const roleSex = role => typeof role !== 'string' ? null :
  /mother|daughter|sister|wife|niece|aunt/i.test(role) ? 'female' :
  /father|son|brother|husband|nephew|uncle/i.test(role) ? 'male' : null;

function sexLedger() {
  const sexes = new Map();
  const add = (p, sex) => {
    if (sex !== 'male' && sex !== 'female') return;
    if (!sexes.has(p.localId)) sexes.set(p.localId, new Set());
    sexes.get(p.localId).add(sex);
  };
  return {
    add,
    claims: p => { for (const c of p.claims ?? []) if (c.predicate === 'sex') add(p, c.value?.sex ?? c.value?.value); },
    of: p => { const s = sexes.get(p.localId); return !s ? null : s.size === 1 ? [...s][0] : 'conflict'; },
  };
}

/**
 * @param unitNames (relative) => normalized Chinese names evidenced for that
 *   relative in THIS source unit (current native name evidence).
 * @param normalize (zhText) => the same normalization applied to those names.
 */
export function inferredIntermediaryWitness(person, sourceId, quote, text, sourcePeople, unitNames, normalize, sourceUnits = null) {
  const names = (person?.claims ?? []).filter(c => c.predicate === 'name');
  if (!(sourcePeople instanceof Map) || typeof unitNames !== 'function' || typeof normalize !== 'function' ||
      typeof person?.localId !== 'string' || typeof sourceId !== 'string' ||
      typeof text !== 'string' || typeof quote !== 'string' || !/\p{Script=Han}/u.test(quote) || !text.includes(quote) ||
      typeof person.mentionException !== 'string' || !person.mentionException.trim() || (person.mentions ?? []).length ||
      !names.length || !names.every(c => c.certainty === 'strongly-inferred' && c.value?.kind === 'descriptive-kinship') ||
      !names.some(c => Array.isArray(c.evidence) && c.evidence.includes(sourceId))) return false;
  const prefix = person.localId.split(':').slice(0, 2).join(':') + ':';
  if (!sourceId.startsWith(prefix)) return false;
  const get = id => {
    if (id === person.localId) return person;
    const p = typeof id === 'string' && id.startsWith(prefix) ? sourcePeople.get(id) : null;
    return p?.localId === id ? p : null;
  };
  const edges = p => (p.claims ?? []).filter(c => c.subject === p.localId && c.predicate === 'family-relationship' && c.value &&
    ['explicit', 'strongly-inferred'].includes(c.certainty) && Array.isArray(c.evidence) && c.evidence.length &&
    c.evidence.every(u => typeof u === 'string' && u.startsWith(prefix)));
  const nq = normalize(quote), nt = normalize(text);
  const named = p => [...(unitNames(p) ?? [])].filter(n => typeof n === 'string' && n);
  // Three source passages distinguish anonymous relatives without assigning
  // a literal name. Bind the exact syntax to current named endpoints and a
  // unique supporting path in this chapter; the checks grant no identity.
  if (quote === text && sourceId.startsWith('liaoshi:114:')) {
    const scopePeople = [...sourcePeople.values()].filter(p => get(p?.localId) === p);
    const links = (subject, relation, target, certainty) => edges(subject).filter(c =>
      c.certainty === certainty && c.evidence.length === 1 && c.evidence[0] === sourceId &&
      c.value.relation === relation && c.value.personId === target.localId && c.value.negated === undefined);
    const distinct = (a, b) => new Set([a.localId, b.localId, person.localId]).size === 3;
    const namedHere = name => scopePeople.filter(p => p.localId !== person.localId && named(p).includes(normalize(name)));
    const grandson = {
      'liaoshi:114:s0053': /^(撒剌竹)，孟父房(滌冽)之孫。$/u,
      'liaoshi:114:s0093': /^會耶律兀直言(朮烈)才德純備，兼(興宗)之孫，眾皆曰可，遂僭立焉，特烈偽職如故。$/u,
    }[sourceId]?.exec(text);
    if (grandson) {
      const children = namedHere(grandson[1]), ancestors = namedHere(grandson[2]);
      const [child] = children, [ancestor] = ancestors;
      if (children.length === 1 && ancestors.length === 1 && distinct(child, ancestor)) {
        const edge = links(child, 'descendant-of', ancestor, 'explicit');
        const path = (a, b) => links(a, 'parent-of', b, 'strongly-inferred').filter(({ value }) =>
          value.parentage === 'biological' && value.line === undefined &&
          (value.generationDistance === undefined || value.generationDistance === 1));
        const intermediaries = scopePeople.filter(p => ![child.localId, ancestor.localId].includes(p.localId) &&
          path(ancestor, p).length === 1 && path(p, child).length === 1);
        if (edge.length === 1 && edge[0].value.kinshipTerm?.zh === '孫' &&
            edge[0].value.generationDistance === 2 && edge[0].value.line === undefined &&
            edge[0].value.intermediaryPersonIds === undefined && intermediaries.length === 1 &&
            intermediaries[0].localId === person.localId) return true;
      }
    }
    if (sourceId === 'liaoshi:114:s0003' &&
        /^口吃，視斜，發卷，伯父孝穆見之曰：「是兒狀貌，族中未嘗有。」$/u.test(text)) {
      const headingId = 'liaoshi:114:s0002';
      if (sourceUnits?.get(headingId) === '蕭胡睹，字乙辛。') {
        const children = scopePeople.filter(p => (unitNames(p, headingId) ?? []).includes(normalize('蕭胡睹')));
        const uncles = namedHere('孝穆');
        const [child] = children, [uncle] = uncles;
        if (children.length === 1 && uncles.length === 1 && distinct(child, uncle) &&
            links(person, 'parent-of', child, 'strongly-inferred').some(({ value }) =>
              value.parentage === 'biological' && value.kinshipTerm?.zh === '父' &&
              value.subjectRole === 'father' && value.objectRole === 'son') &&
            links(uncle, 'sibling-of', person, 'strongly-inferred').some(({ value }) =>
              value.kinshipTerm?.zh === '兄弟' && value.line === 'paternal') &&
            (person.claims ?? []).filter(c => c.predicate === 'sex').every(c => c.value?.sex === 'male')) return true;
      }
    }
  }
  // The non-anchored endpoint is named in this unit, or is the elided
  // narrative subject: the subject of the explicit edge, with an explicit
  // Chinese name elsewhere in the chapter.
  const bound = (endpoint, subject) => named(endpoint).some(n => nt.includes(n)) ||
    (endpoint.localId === subject.localId && (endpoint.claims ?? []).some(c => c.predicate === 'name' &&
      c.certainty === 'explicit' && typeof c.value?.zh === 'string' && /\p{Script=Han}/u.test(c.value.zh)));

  // Every parent/child edge between the pair must be biological with parental
  // roles; edges touching the target must cite this unit.
  const parentLink = (parent, child, incident, sex) => {
    const found = [
      ...edges(parent).filter(c => c.value.relation === 'parent-of' && c.value.personId === child.localId)
        .map(c => [c, c.value.subjectRole, c.value.objectRole]),
      ...edges(child).filter(c => c.value.relation === 'child-of' && c.value.personId === parent.localId)
        .map(c => [c, c.value.objectRole, c.value.subjectRole])];
    for (const [c, parentRole, childRole] of found) {
      if ((c.value.parentage ?? 'biological') !== 'biological' ||
          (parentRole !== undefined && !['parent', 'father', 'mother'].includes(parentRole)) ||
          (childRole !== undefined && !['child', 'son', 'daughter'].includes(childRole))) return false;
      sex.add(parent, roleSex(parentRole)); sex.add(child, roleSex(childRole));
      const term = PARENT_TERM.get(c.value.kinshipTerm?.zh);
      if (term) sex.add(term[0] === 'parent' ? parent : child, term[1]);
    }
    return found.some(([c]) => !incident || c.evidence.includes(sourceId)) ? found.map(([c]) => c) : false;
  };
  const siblingLink = (a, b, sex, requireAffirmative = false) => {
    const found = [
      ...edges(a).filter(c => c.value.relation === 'sibling-of' && c.value.personId === b.localId).map(c => [c, a, b]),
      ...edges(b).filter(c => c.value.relation === 'sibling-of' && c.value.personId === a.localId).map(c => [c, b, a])];
    for (const [c, s, o] of found) {
      if ((requireAffirmative && c.value.negated) || (c.value.line ?? 'maternal') !== 'maternal' ||
          [c.value.subjectRole, c.value.objectRole].some(r => r !== undefined && !/brother|sister|sibling/.test(r))) return false;
      sex.add(s, roleSex(c.value.subjectRole)); sex.add(o, roleSex(c.value.objectRole));
    }
    return found.some(([c]) => c.evidence.includes(sourceId));
  };
  // A recorded line on a parent link must match the parent's resolved sex.
  const linesAgree = (links, sex) => links.every(([parent, found]) => found.every(c => c.value.line === undefined ||
    (['male', 'female'].includes(sex.of(parent)) && c.value.line === (sex.of(parent) === 'female' ? 'maternal' : 'paternal'))));

  const descent = (subject, e, contract, term) => {
    const v = e.value, other = get(v.personId);
    if (v.line !== contract.line || v.generationDistance !== contract.generation ||
        v.intermediaryPersonIds.length !== contract.generation - 1 || !other) return false;
    const [anc, desc, ancRole, descRole] = v.relation === 'ancestor-of' ? [subject, other, v.subjectRole, v.objectRole] :
      v.relation === 'descendant-of' ? [other, subject, v.objectRole, v.subjectRole] : [];
    if (!anc || (ancRole !== undefined && !/grand(father|mother|parent)/.test(ancRole)) ||
        (descRole !== undefined && !/grand(son|daughter|child)/.test(descRole))) return false;
    const path = [anc, ...v.intermediaryPersonIds.map(get), desc];
    if (path.some(p => !p) || new Set(path.map(p => p.localId)).size !== path.length) return false;
    const sex = sexLedger(), links = [];
    sex.add(anc, roleSex(ancRole)); sex.add(desc, roleSex(descRole));
    for (let i = 0; i + 1 < path.length; i++) {
      const found = parentLink(path[i], path[i + 1], path[i] === person || path[i + 1] === person, sex);
      if (!found) return false;
      links.push([path[i], found]);
    }
    path.forEach(sex.claims);
    const middle = path.slice(1, -1);
    if (path.some(p => sex.of(p) === 'conflict') || !linesAgree(links, sex) ||
        (contract.line === 'paternal' ? middle.some(p => sex.of(p) === 'female') : !middle.every(p => sex.of(p) === 'female'))) return false;
    if (contract.requireNamedGrandson) {
      // A bare 孫 needs a named biographical subject and a named grandfather
      // within the same quoted sentence, rather than an elided subject.
      const sentence = /^([^。！？；]+)。?$/u.exec(quote)?.[1];
      if (!sentence || v.negated === true || links.some(([, found]) => found.some(c => c.value.negated === true)) ||
          ancRole !== 'grandfather' || descRole !== 'grandson') return false;
      const clauses = sentence.split(/[，、]/u);
      const opening = normalize(clauses[0]), lineage = normalize(clauses.at(-1));
      return named(desc).some(n => opening === n) &&
        named(anc).some(n => [n + term, n + normalize('之') + term].some(ending =>
          lineage.endsWith(ending) || lineage.endsWith(ending + normalize('也'))));
    }
    return named(anc).some(n => nq.includes(n + term) || nq.includes(n + normalize('之') + term)) && bound(desc, subject);
  };

  // A named grandson clause can entail a single anonymous intermediate
  // generation without asserting that the path is biological or paternal.
  const namedGrandson = (grandson, edge) => {
    const { value } = edge;
    const grandfather = get(value.personId);
    if (!grandfather || value.relation !== 'descendant-of' || value.generationDistance !== 2 ||
        value.line !== undefined || value.parentage !== undefined || value.negated !== undefined ||
        ![undefined, 'grandson'].includes(value.subjectRole) ||
        ![undefined, 'grandfather'].includes(value.objectRole) ||
        value.intermediaryPersonIds.length !== 1 || quote !== text ||
        new Set([grandson.localId, grandfather.localId, person.localId]).size !== 3) return false;
    const sentence = /^([^。！？；]+)。?$/u.exec(quote)?.[1];
    if (!sentence) return false;
    const clauses = sentence.split('，');
    if (clauses.length < 2 || !named(grandson).includes(normalize(clauses[0]))) return false;
    const courtesy = (grandson.claims ?? []).filter(c => c.predicate === 'name' && c.certainty === 'explicit' &&
      c.value?.kind === 'courtesy-name' && typeof c.value.zh === 'string' && c.evidence.includes(sourceId));
    if (clauses.length > 3 || (clauses.length === 3 && !courtesy.some(c =>
      normalize(clauses[1]) === normalize('字' + c.value.zh)))) return false;
    if (edges(grandson).some(c => c !== edge && c.certainty === 'explicit' &&
      c.evidence.includes(sourceId) && c.value.relation === 'descendant-of' &&
      c.value.personId === grandfather.localId && c.value.kinshipTerm?.zh === '孫' &&
      c.value.intermediaryPersonIds?.[0] !== person.localId)) return false;
    const titles = (grandfather.claims ?? []).filter(c => c.predicate === 'name' && c.certainty === 'explicit' &&
      c.value?.kind === 'title' && typeof c.value.zh === 'string' && c.evidence.includes(sourceId))
      .map(c => normalize(c.value.zh));
    const lineage = normalize(clauses.at(-1));
    const anchored = named(grandfather).some(name => ['', ...titles].some(title =>
      [title + name + normalize('孫'), title + name + normalize('之孫')].some(phrase => lineage === phrase || lineage === phrase + normalize('也'))));
    if (!anchored) return false;

    const supportCertainties = new Set();
    const reciprocalPair = (parent, child) => {
      const linking = (a, b, relation, subjectRole, objectRole) => {
        const links = (a.claims ?? []).filter(c =>
          c.subject === a.localId && c.predicate === 'family-relationship' &&
          c.value?.relation === relation && c.value.personId === b.localId);
        if (links.length !== 1) return false;
        const [{ certainty, evidence, value }] = links;
        supportCertainties.add(certainty);
        return ['derived', 'uncertain'].includes(certainty) && Array.isArray(evidence) && evidence.length === 1 && evidence[0] === sourceId &&
          value.subjectRole === subjectRole && value.objectRole === objectRole &&
          (value.generationDistance === undefined || value.generationDistance === 1) &&
          value.negated === undefined && value.parentage === undefined && value.line === undefined &&
          value.kinshipTerm?.zh === undefined;
      };
      return linking(parent, child, 'parent-of', 'parent', 'child') &&
        linking(child, parent, 'child-of', 'child', 'parent');
    };
    return reciprocalPair(grandfather, person) && reciprocalPair(person, grandson) && supportCertainties.size === 1;
  };

  const maternalUncle = (subject, e, matchesWording, requireAffirmative = false) => {
    const v = e.value, other = get(v.personId);
    if (v.relation !== 'kin-of' || v.line !== 'maternal' || v.intermediaryPersonIds.length !== 1 || !other) return false;
    for (const [nephew, uncle, nephewRole, uncleRole] of [[subject, other, v.subjectRole, v.objectRole], [other, subject, v.objectRole, v.subjectRole]]) {
      if (new Set([nephew.localId, uncle.localId, person.localId]).size !== 3 ||
          (nephewRole !== undefined && !/nephew|niece/.test(nephewRole)) || (uncleRole !== undefined && !/uncle/.test(uncleRole))) continue;
      const sex = sexLedger();
      sex.add(nephew, roleSex(nephewRole)); sex.add(uncle, roleSex(uncleRole));
      const link = parentLink(person, nephew, true, sex);
      if (!link || (requireAffirmative && (v.negated || link.some(c => c.value.negated))) || !siblingLink(person, uncle, sex, requireAffirmative)) continue;
      [nephew, uncle, person].forEach(sex.claims);
      if ([nephew, uncle, person].some(p => sex.of(p) === 'conflict') || sex.of(person) !== 'female' ||
          sex.of(uncle) !== 'male' || !linesAgree([[person, link]], sex)) continue;
      if (matchesWording(nephew, uncle)) return true;
    }
    return false;
  };

  const uniqueMaternalCousinPath = (firstCousin, secondCousin, mothers, firstSex, secondSex) => {
    const matches = [];
    for (const [firstMother, secondMother] of [mothers, [...mothers].reverse()]) {
      const sex = sexLedger();
      [firstCousin, secondCousin, firstMother, secondMother].forEach(sex.claims);
      const first = parentLink(firstMother, firstCousin, true, sex);
      const second = parentLink(secondMother, secondCousin, true, sex);
      if (!first || !second || [...first, ...second].some(c => c.value.negated !== undefined) ||
          !siblingLink(firstMother, secondMother, sex, true) ||
          !linesAgree([[firstMother, first], [secondMother, second]], sex) ||
          sex.of(firstMother) !== 'female' || sex.of(secondMother) !== 'female' ||
          (firstSex ? sex.of(firstCousin) !== firstSex : sex.of(firstCousin) === 'conflict') ||
          sex.of(secondCousin) !== secondSex) continue;
      matches.push([firstMother, secondMother]);
    }
    return matches.length === 1 && matches[0].some(p => p.localId === person.localId);
  };

  const maternalOlderCousin = (cousin, edge) => {
    const { value } = edge;
    if (quote !== text || names.some(c => c.value.zh) || (person.mentions ?? []).length ||
        value.relation !== 'kin-of' || value.subjectRole !== 'cousin' || value.objectRole !== 'cousin' ||
        value.negated !== undefined || value.intermediaryPersonIds.length !== 2 ||
        (value.line !== undefined && value.line !== 'maternal')) return false;
    const claimant = get(value.personId);
    const mothers = value.intermediaryPersonIds.map(get);
    if (!claimant || mothers.some(p => !p) ||
        new Set([cousin.localId, claimant.localId, ...mothers.map(p => p.localId)]).size !== 4) return false;

    const wording = /(?:^|[，；])(?<given>[\p{Script=Han}])便寓居[\p{Script=Han}]+，託從母兄(?<cousin>[\p{Script=Han}]{2,4})宅。$/u.exec(quote);
    if (!wording || !named(cousin).includes(normalize(wording.groups.cousin))) return false;
    const given = normalize(wording.groups.given);
    const explicitNames = (claimant.claims ?? []).filter(c => c.predicate === 'name' &&
      c.certainty === 'explicit' && typeof c.value?.zh === 'string');
    const hasGivenName = explicitNames.some(c => c.value.kind === 'given' && normalize(c.value.zh) === given) &&
      explicitNames.some(c => c.value.kind === 'personal' && normalize(c.value.zh).length > given.length &&
        normalize(c.value.zh).endsWith(given));
    if (!hasGivenName) return false;

    return uniqueMaternalCousinPath(claimant, cousin, mothers, null, 'male');
  };

  // The named elder female cousin and her male cousin identify their two
  // unnamed mothers through the explicit maternal-cousin edge and its links.
  const maternalAuntDaughter = (woman, edge) => {
    const { value } = edge;
    const wording = /^(?<son>[\p{Script=Han}]{1,5})母(?<woman>[\p{Script=Han}]{1,5})，(?<man>[\p{Script=Han}]{2,7})之從母子姊也(?=[，。；])/u.exec(text);
    if (!wording || !quote.startsWith(wording[0]) || value.relation !== 'kin-of' ||
        value.line !== 'maternal' || value.subjectRelativeAge !== 'elder' || value.negated !== undefined ||
        value.intermediaryPersonIds.length !== 2) return false;
    const man = get(value.personId);
    const mothers = value.intermediaryPersonIds.map(get);
    if (!man || mothers.some(p => !p) || new Set([woman.localId, man.localId, ...mothers.map(p => p.localId)]).size !== 4 ||
        !named(woman).includes(normalize(wording.groups.woman)) || !named(man).includes(normalize(wording.groups.man))) return false;
    const namedSons = edges(woman).filter(c => c.certainty === 'explicit' && c.evidence.includes(sourceId) &&
      c.value.relation === 'parent-of' && c.value.parentage === 'biological' && c.value.kinshipTerm?.zh === '母' &&
      c.value.subjectRole === 'mother' && c.value.objectRole === 'son' && !c.value.negated)
      .map(c => get(c.value.personId)).filter(Boolean);
    const sonName = normalize(wording.groups.son);
    const matchesSon = son => {
      if (named(son).includes(sonName)) return true;
      const names = son.claims.filter(c => c.subject === son.localId && c.predicate === 'name' &&
        c.certainty === 'explicit' && typeof c.value.zh === 'string');
      return names.some(c => c.value.kind === 'given' && normalize(c.value.zh) === sonName &&
        names.some(full => ['personal', 'personal-name'].includes(full.value.kind) &&
          normalize(full.value.zh).length > sonName.length && normalize(full.value.zh).endsWith(sonName) &&
          full.evidence.some(unit => unit.startsWith(prefix) && c.evidence.includes(unit))));
    };
    const sons = namedSons.filter(matchesSon);
    const [son] = sons;
    return sons.length === 1 && ![woman, man, ...mothers].some(p => p.localId === son.localId) &&
      uniqueMaternalCousinPath(woman, man, mothers, 'female', 'male');
  };

  const sonInLaw = (husband, edge, anchored, requireUniqueSpouse = false) => {
    const { value } = edge;
    const father = get(value.personId);
    if (!father || value.relation !== 'kin-of' || value.subjectRole !== 'son-in-law' ||
        value.objectRole !== 'father-in-law' ||
        new Set([husband.localId, father.localId, person.localId]).size !== 3) return false;
    const sex = sexLedger();
    const parent = parentLink(father, person, true, sex);
    const marriages = edges(husband).filter(c => c.value.relation === 'spouse-of' &&
      c.value.unionCategory === 'marriage' && c.value.subjectRole === 'husband' &&
      c.value.objectRole === 'wife' && c.evidence.includes(sourceId));
    const wives = new Set(marriages.map(c => c.value.personId));
    if (!parent || !wives.has(person.localId) || (requireUniqueSpouse && wives.size !== 1)) return false;
    if (requireUniqueSpouse && (value.negated || parent.some(c => c.value.negated) || marriages.some(c => c.value.negated))) return false;
    [husband, father, person].forEach(sex.claims);
    sex.add(husband, 'male');
    sex.add(person, 'female');
    sex.add(father, 'male');
    if (!linesAgree([[father, parent]], sex) || sex.of(husband) !== 'male' ||
        sex.of(father) !== 'male' || sex.of(person) !== 'female') return false;
    return anchored(husband, father);
  };

  const people = new Map([[person.localId, person]]);
  for (const p of sourcePeople.values()) if (p?.localId !== person.localId && get(p?.localId) === p) people.set(p.localId, p);
  const clauses = text.startsWith(quote) ? /^其女婿([^，。；]+)，([^，。；]+)。?$/u.exec(quote) : null;
  // Anchor a maternal niece to her named uncle and groom in two adjacent
  // clauses. This individuates the mother without assigning her a literal name.
  const nieceMarriage = text.startsWith(quote) && (!text[quote.length] || /[，。；]/u.test(text[quote.length]))
    ? /^(?<uncle>[\p{Script=Han}]+)執政，(?<groom>[\p{Script=Han}]+)[取娶]其(?<niece>外生[\p{Script=Han}]{1,4}氏女)$/u.exec(quote)
    : null;
  // The narrator names the uncle before meeting a named nephew, who then
  // addresses him as 舅. Bind both endpoints to native names and the same
  // explicit two-unit kinship edge before accepting the unnamed mother.
  const nephewEncounter = quote === text
    ? /^(?<uncle>[\p{Script=Han}]{1,6}?)(?:遽)?出避之，道逢其甥(?<nephew>[\p{Script=Han}]{2,8})。$/u.exec(quote)
    : null;
  const unitNumber = nephewEncounter ? /:s(\d+)$/u.exec(sourceId)?.[1] : null;
  const replyId = unitNumber && Number.isSafeInteger(Number(unitNumber))
    ? prefix + 's' + String(Number(unitNumber) + 1).padStart(unitNumber.length, '0')
    : null;
  const reply = replyId && !sourceUnits?.has(sourceId + 'a') ? sourceUnits?.get(replyId) : null;
  const speaker = typeof reply === 'string' ? /^([\p{Script=Han}]{1,8})曰：「舅/u.exec(reply)?.[1] : null;
  // A biography may introduce the nephew by name in one sentence and name
  // his maternal uncle after a governor's title in the next. Do not accept a
  // bare 舅 or a title-spanning substring as proof of that antecedent.
  const titledUncle = quote === text
    ? /^其舅[\p{Script=Han}]{1,3}州刺史(?<name>[\p{Script=Han}]{2,6})(?=，|。)/u.exec(text)
    : null;
  const currentNumber = titledUncle ? /:s(\d+)$/u.exec(sourceId)?.[1] : null;
  const previousId = currentNumber && Number(currentNumber) > 0
    ? prefix + 's' + String(Number(currentNumber) - 1).padStart(currentNumber.length, '0')
    : null;
  const introduction = previousId && !sourceUnits?.has(previousId + 'a') ? sourceUnits?.get(previousId) : null;
  const introducedNephew = typeof introduction === 'string'
    ? /^([\p{Script=Han}]{2,6})字/u.exec(introduction)?.[1]
    : null;
  const pronounPaths = new Set();
  for (const subject of people.values()) for (const e of edges(subject)) {
    const v = e.value, zh = v.kinshipTerm?.zh;
    if (e.certainty !== 'explicit' || !e.evidence.includes(sourceId) || typeof zh !== 'string') continue;
    const jointEvidence = speaker && zh === UNCLE && e.evidence.includes(replyId);
    if (!jointEvidence && !quote.includes(zh)) continue;
    if (clauses && zh === '女婿' && (v.intermediaryPersonIds === undefined ||
        (Array.isArray(v.intermediaryPersonIds) && v.intermediaryPersonIds.length === 1 && v.intermediaryPersonIds[0] === person.localId))) {
      const subjectClause = normalize(clauses[1]);
      const fatherClause = normalize(clauses[2]);
      if (sonInLaw(subject, e, (husband, father) => named(husband).some(name => subjectClause.includes(name)) &&
          named(father).some(name => fatherClause.startsWith(name)), true)) {
        pronounPaths.add(`${subject.localId}:${v.personId}`);
      }
    }
    if (!Array.isArray(v.intermediaryPersonIds) || !v.intermediaryPersonIds.includes(person.localId) ||
        new Set(v.intermediaryPersonIds).size !== v.intermediaryPersonIds.length) continue;
    if (zh === '從母兄' && maternalOlderCousin(subject, e)) return true;
    if (zh === '從母子姊' && maternalAuntDaughter(subject, e)) return true;
    if (zh === '孫' && namedGrandson(subject, e)) return true;
    if (DESCENT.has(zh) && descent(subject, e, DESCENT.get(zh), normalize(zh))) return true;
    if (jointEvidence && v.subjectRole === 'maternal-uncle' && v.objectRole === 'nephew' &&
        names.every(c => !c.value.zh || !quote.includes(c.value.zh)) &&
        maternalUncle(subject, e, (nephew, uncle) =>
          named(uncle).includes(normalize(nephewEncounter.groups.uncle)) &&
          named(nephew).includes(normalize(nephewEncounter.groups.nephew)) &&
          (unitNames(nephew, replyId) ?? []).includes(normalize(speaker)), true)) {
      pronounPaths.add(`encounter:${subject.localId}:${v.personId}`);
      continue;
    }
    if (zh === UNCLE && introducedNephew && v.subjectRole === 'nephew' && v.objectRole === 'maternal-uncle' &&
        names.every(c => !c.value.zh) && maternalUncle(subject, e, (nephew, uncle) =>
          nephew.localId === subject.localId &&
          (unitNames(nephew, previousId) ?? []).includes(normalize(introducedNephew)) &&
          named(uncle).includes(normalize(titledUncle.groups.name)), true)) {
      pronounPaths.add(`titled-uncle:${subject.localId}:${v.personId}`);
      continue;
    }
    // 帝以X母舅故 binds the emperor and his named maternal uncle
    // in the same clause. The absent mother remains a source-local intermediary.
    if (zh === '母舅' && quote === text && v.subjectRole === 'maternal-uncle' &&
        v.objectRole === 'nephew' && names.every(c => c.evidence.includes(sourceId)) &&
        maternalUncle(subject, e, (nephew, uncle) => {
          const clauses = [...text.matchAll(/(?:^|[，；。])(?<clause>帝以(?<uncle>[\p{Script=Han}]{2,8})母舅故)(?=[，；。]|$)/gu)];
          if (clauses.length !== 1) return false;
          const [clause] = clauses;
          const rulerOffset = [...text.slice(0, clause.index + clause[0].indexOf(clause.groups.clause))].length;
          const unitId = sourceId.slice(prefix.length);
          const supportedEdges = edges(uncle).filter(c => c.certainty === 'explicit' &&
            c.value.relation === 'kin-of' && c.value.line === 'maternal' &&
            c.value.kinshipTerm?.zh === '母舅' && c.value.personId === nephew.localId &&
            c.evidence.includes(sourceId) && c.value.negated === undefined);
          return supportedEdges.length === 1 && supportedEdges[0] === e &&
            named(uncle).includes(normalize(clause.groups.uncle)) &&
            [...people.values()].filter(p => named(p).includes(normalize(clause.groups.uncle))).length === 1 &&
            (nephew.mentions ?? []).some(m => m.unit.id === unitId && m.kind === 'title-reference' &&
              m.spans.zh.some(span => span.exact === '帝' && span.startCodePoint === rulerOffset));
        }, true)) {
      pronounPaths.add(`emperor-maternal-uncle:${subject.localId}:${v.personId}`);
      continue;
    }
    if (zh === UNCLE && maternalUncle(subject, e, (nephew, uncle) => {
      const term = normalize(zh);
      return named(uncle).some(n => nq.includes(term + n) || (n.length > term.length && n.startsWith(term) && nq.includes(n))) &&
        bound(nephew, subject);
    })) return true;
    if (zh === '外生' && nieceMarriage && names.every(c => !c.value.zh) && maternalUncle(subject, e, (niece, uncle) => {
      if (v.subjectRole !== 'maternal-niece' || v.objectRole !== 'maternal-uncle' ||
          !named(uncle).includes(normalize(nieceMarriage.groups.uncle)) ||
          !named(niece).includes(normalize(nieceMarriage.groups.niece))) return false;
      const grooms = [...people.values()].filter(groom =>
        ![person.localId, niece.localId, uncle.localId].includes(groom.localId) &&
        named(groom).includes(normalize(nieceMarriage.groups.groom)) &&
        edges(groom).some(claim => claim.certainty === 'explicit' && claim.evidence.includes(sourceId) &&
          claim.value.relation === 'spouse-of' && claim.value.unionCategory === 'marriage' &&
          claim.value.personId === niece.localId && !claim.value.negated));
      return grooms.length === 1;
    }, true)) return true;
    if (['婿', '壻'].includes(zh) && v.intermediaryPersonIds.length === 1 && sonInLaw(subject, e, (husband, father) =>
      named(husband).some(n => nq.includes(n)) && named(father).some(n => nq.includes(n + normalize('之' + zh))))) return true;
  }
  return pronounPaths.size === 1;
}

// A named biography subject is immediately followed by a joint parental-loss
// clause. Bind each separately recorded parent without inferring a marriage.
export function bereavedParentsWitness(person, sourceId, quote, units, people, sourceNames, normalize) {
  if (!(people instanceof Map) || typeof person?.localId !== 'string' ||
      !person.mentionException?.trim() || person.mentions.length) return false;
  const position = /^(.*:)s([0-9]+)$/u.exec(sourceId);
  const text = units.get(sourceId);
  const clause = /^父母[蚤早]喪，鞠於祖父([\p{Script=Han}]{2,7})。$/u.exec(text ?? '');
  if (!position || !clause || quote !== text) return false;
  const [, prefix, ordinal] = position;
  const headingId = prefix + 's' + String(Number(ordinal) - 1).padStart(ordinal.length, '0');
  const heading = /^([\p{Script=Han}]{2,7})，字[\p{Script=Han}]{1,7}，[^，。；]+之[^，。；]*孫。$/u.exec(units.get(headingId) ?? '');
  if (!heading) return false;
  const scoped = [...people.values()].filter(row => row.localId.startsWith(prefix));
  const named = (row, unit, name) => sourceNames(row, unit).includes(normalize(name));
  const children = scoped.filter(row => named(row, headingId, heading[1]));
  if (children.length !== 1) return false;
  const [child] = children;
  const edges = (row, relation) => row.claims.filter(c =>
    c.subject === row.localId && c.predicate === 'family-relationship' && c.evidence.includes(sourceId) &&
    c.value.relation === relation);
  const typed = (claim, subjectRole, objectRole, term) => claim.certainty === 'strongly-inferred' &&
    claim.value.negated === undefined && claim.value.parentage === 'biological' &&
    claim.value.subjectRole === subjectRole && claim.value.objectRole === objectRole && claim.value.kinshipTerm?.zh === term;
  const parents = [];
  for (const [role, term] of [['father', '父'], ['mother', '母']]) {
    const links = edges(child, 'child-of').filter(c => c.value.objectRole === role || c.value.kinshipTerm?.zh === term);
    if (links.length !== 1 || !typed(links[0], 'son', role, term)) return false;
    const parent = people.get(links[0].value.personId);
    if (!parent?.localId.startsWith(prefix) || parent === child || !parent.mentionException?.trim() || parent.mentions.length) return false;
    const names = parent.claims.filter(c => c.predicate === 'name');
    if (!names.length || !names.every(c => c.certainty === 'strongly-inferred' &&
      c.subject === parent.localId && c.value.kind === 'descriptive-kinship' && c.evidence.includes(sourceId))) return false;
    const back = edges(parent, 'parent-of').filter(c => c.value.personId === child.localId);
    if (back.length !== 1 || !typed(back[0], role, 'son', term)) return false;
    parents.push(parent);
  }
  const [father, mother] = parents;
  if (father === mother || !parents.includes(person)) return false;
  const grandparents = edges(child, 'descendant-of').filter(c => c.value.kinshipTerm?.zh === '祖父');
  if (grandparents.length !== 1) return false;
  const [grandparent] = grandparents;
  const ancestor = people.get(grandparent.value.personId);
  return grandparent.certainty === 'explicit' && grandparent.value.negated === undefined &&
    grandparent.value.line === 'paternal' && grandparent.value.generationDistance === 2 &&
    grandparent.value.intermediaryPersonIds?.length === 1 && grandparent.value.intermediaryPersonIds[0] === father.localId &&
    !!ancestor?.localId.startsWith(prefix) && ![child, father, mother].includes(ancestor) && named(ancestor, sourceId, clause[1]);
}
