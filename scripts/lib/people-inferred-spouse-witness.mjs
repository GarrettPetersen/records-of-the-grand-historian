// Bind an unnamed spouse's individuality, never their inferred English identity.
// The explicit relationship must quote the named endpoint followed by 作儷.
export function inferredSpouseWitness(person, sourceId, quote, text, sourcePeople, sourceNames, normalize) {
  if (!(sourcePeople instanceof Map) || !person || typeof person.mentionException !== 'string' ||
      !person.mentionException.trim() || typeof sourceId !== 'string' || typeof quote !== 'string' ||
      typeof text !== 'string' || !text.includes(quote)) return false;
  const names = person.claims.filter(claim => claim.predicate === 'name');
  if (!names.length || !names.every(claim => claim.subject === person.localId &&
      claim.certainty === 'strongly-inferred' && !claim.value.zh &&
      ['personal', 'personal-name', 'descriptive-kinship'].includes(claim.value.kind)) ||
      person.mentions.some(mention => (mention.spans?.zh ?? []).length)) return false;
  const prefix = sourceId.slice(0, sourceId.lastIndexOf(':') + 1);
  if (!person.localId.startsWith(prefix)) return false;
  const matches = [];
  for (const relative of sourcePeople.values()) {
    if (relative.localId === person.localId || !relative.localId.startsWith(prefix)) continue;
    for (const claim of relative.claims) {
      const value = claim.value;
      if (claim.subject !== relative.localId || claim.predicate !== 'family-relationship' ||
          claim.certainty !== 'explicit' || !claim.evidence.includes(sourceId) ||
          value.relation !== 'spouse-of' || value.personId !== person.localId ||
          value.kinshipTerm?.zh !== '作儷' || value.unionCategory !== 'marriage' ||
          ![['wife', 'husband'], ['husband', 'wife']].some(roles =>
            roles[0] === value.subjectRole && roles[1] === value.objectRole)) continue;
      const bound = [...sourceNames(relative)].some(name => typeof name === 'string' && name &&
        /\p{Script=Han}/u.test(name) && normalize(quote).includes(normalize(name + '作儷')));
      if (bound) matches.push(claim);
    }
  }
  return matches.length === 1;
}

// A ritual list can attest each empress through her named spouse while
// supplying no separate name span for either empress.
export function collectiveEmpressWitness(person, sourceId, quote, text, sourcePeople) {
  if (!(sourcePeople instanceof Map) || typeof quote !== 'string' || typeof text !== 'string' ||
      !person?.mentionException?.trim() || person.mentions.length) return false;
  const paired = /^(\p{Script=Han}[祖宗])、(\p{Script=Han}[祖宗])[與与]其([後后])$/u.exec(quote);
  const counted = /^(\p{Script=Han}[祖宗])(\p{Script=Han}[祖宗])二([後后])$/u.exec(quote);
  const phrase = paired ?? counted;
  const offset = text.indexOf(quote);
  if (!phrase || offset < 0 || phrase[1] === phrase[2] || text.indexOf(quote, offset + quote.length) !== -1) return false;
  const before = text[offset - 1];
  if (offset > 0 && !(paired ? /[。；「：]/u : /[。、，；「：]/u).test(before)) return false;

  const prefix = sourceId.slice(0, sourceId.lastIndexOf(':') + 1);
  if (!person.localId.startsWith(prefix)) return false;
  const atSource = claim => claim.subject === person.localId && claim.evidence.includes(sourceId);
  const relations = person.claims.filter(claim => claim.predicate === 'family-relationship' &&
    claim.value.relation === 'spouse-of' && atSource(claim));
  if (relations.length !== 1) return false;
  const { value, certainty } = relations[0];
  if (value.personId === person.localId || !value.personId.startsWith(prefix) ||
      value.unionCategory !== 'marriage' || value.subjectRole !== 'wife' || value.objectRole !== 'husband' ||
      value.kinshipTerm?.zh !== phrase[3] ||
      !(certainty === 'explicit' || (paired && certainty === 'strongly-inferred'))) return false;
  const spouse = sourcePeople.get(value.personId);
  const titles = phrase.slice(1, 3).filter(title => spouse?.mentions.some(mention =>
    mention.unit.id === sourceId.slice(prefix.length) &&
    mention.spans.zh.some(span => span.exact === title)));
  if (titles.length !== 1) return false;
  return person.claims.some(claim => claim.predicate === 'name' && claim.value.kind === 'descriptive-kinship' &&
    claim.certainty === 'explicit' && atSource(claim) && claim.value.zh === titles[0] + '…' + phrase[3]);
}
