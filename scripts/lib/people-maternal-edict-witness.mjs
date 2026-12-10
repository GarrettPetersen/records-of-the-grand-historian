// Bind an unnamed issuer of a reign-dated edict through its exact maternal
// honor clause and the independently reviewed local mother and son records.
export function maternalEdictWitness(person, sourceId, quote, text, people) {
  const clause = /^(?<date>\p{Script=Han}{2,4}(?:元|[一二三四五六七八九十廿卅]+)年)，詔尊母(?<mother>\p{Script=Han}{1,6}郡太夫人)為皇太后(?=[，。；])/u.exec(text);
  if (!clause || quote !== clause[0] || !person.mentionException?.trim() || person.mentions.length || !people) return null;
  const scope = person.localId.split(':').slice(0, 2).join(':') + ':';
  if (!sourceId.startsWith(scope)) return null;
  const unitId = sourceId.slice(scope.length);
  const direct = (row, claim) => claim.subject === row.localId && claim.certainty === 'explicit' && claim.evidence.includes(sourceId);
  const date = person.claims.find(claim => direct(person, claim) && claim.predicate === 'attestation' &&
    claim.value.sourceDate?.text === clause.groups.date);
  const ruler = person.claims.some(claim => direct(person, claim) && claim.predicate === 'role' && claim.value.roleId === 'ruler');
  const kinshipName = person.claims.some(claim => claim.subject === person.localId && claim.predicate === 'name' &&
    claim.certainty === 'strongly-inferred' && claim.value.kind === 'descriptive-kinship' &&
    claim.value.zh === `母${clause.groups.mother}之子` && claim.evidence.includes(sourceId));
  if (!date || !ruler || !kinshipName) return null;

  const mothers = [...new Set(person.identityHints?.relatedLocalPeople ?? [])]
    .filter(id => id !== person.localId && id.startsWith(scope))
    .map(id => people.get(id))
    .filter(mother => mother?.mentions.some(mention => mention.unit.id === unitId &&
      mention.spans.zh.some(span => span.exact === clause.groups.mother)) &&
      mother.claims.some(claim => direct(mother, claim) && claim.predicate === 'family-relationship' &&
        claim.value.relation === 'parent-of' && claim.value.parentage === 'biological' &&
        claim.value.personId === person.localId && claim.value.kinshipTerm?.zh === '母' &&
        claim.value.subjectRole === 'mother' && claim.value.objectRole === 'son' && !claim.value.negated));
  return mothers.length === 1 ? { claimRefs: [date.id] } : null;
}
