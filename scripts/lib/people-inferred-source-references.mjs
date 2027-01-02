import {maternalEdictWitness} from './people-maternal-edict-witness.mjs';
import {assertDossierPrimaryWitness,collectiveFatherPrimaryWitness,inferredWifeFromElderBrotherWitness} from './people-identity-dossiers.mjs';
import {collectiveEmpressWitness} from './people-inferred-spouse-witness.mjs';
import {parallelIdentitySources, reviewedParallelIdentityWitnesses} from './people-parallel-identity-witness.mjs';
import {localNameKeys} from './people-resolution.mjs';

function nestedReviewedName(name, unit) {
  return {
    zh: name.zh,
    ...(name.en?.trim() && unit.en?.includes(name.en) ? { en: name.en } : {}),
  };
}

function embeddedTitleKinshipReference(person, chapter, localPeople, title, sourceId, unit) {
  const patterns = [
    { phrase: title + '母', relation: 'parent-of', subjectRole: 'mother', objectRole: 'son', reference: 'mother' },
    { phrase: title + '子', relation: 'child-of', subjectRole: 'son', objectRole: 'father', reference: 'son', parentage: 'biological' },
  ];
  for (const { phrase, relation, subjectRole, objectRole, reference, parentage } of patterns) {
    if (!unit.zh.includes(phrase)) continue;
    const edge = chapter.extraction.claims.find(claim => claim.predicate === 'family-relationship' &&
      claim.subject !== person.localId && claim.certainty === 'explicit' && claim.evidence.includes(sourceId) &&
      claim.value.relation === relation && claim.value.personId === person.localId &&
      claim.value.subjectRole === subjectRole && claim.value.objectRole === objectRole &&
      claim.value.kinshipTerm?.zh === phrase && (!parentage || claim.value.parentage === parentage) &&
      claim.value.negated !== true);
    const relative = edge && localPeople.get(edge.subject);
    if (relative?.mentions.some(mention => mention.unit.id === unit.id &&
      mention.spans.zh.some(span => span.exact === phrase))) return { phrase, reference };
  }
  return null;
}

function embeddedNamedRelativeReference(person, chapter, localPeople, name, sourceId, unit) {
  const claims = chapter.extraction.claims.filter(claim => claim.predicate === 'family-relationship' &&
    claim.certainty === 'explicit' && claim.evidence.includes(sourceId));
  const prefix = `${person.book}:${person.chapter}:`;
  const titled = person.claims.filter(claim => claim.subject === person.localId && claim.predicate === 'name' &&
    claim.certainty === 'explicit' && claim.value.kind === 'title' && claim.evidence.includes(sourceId) &&
    claim.value.zh?.endsWith(name)).map(claim => claim.value.zh);
  const wifePhrases = [name, ...titled].map(form => form + '夫人');
  for (const claim of claims) {
    const edge = claim.value;
    if (claim.subject === person.localId && edge.personId !== person.localId && edge.personId?.startsWith(prefix) &&
        edge.relation === 'spouse-of' && edge.subjectRole === 'husband' && edge.objectRole === 'wife' &&
        edge.kinshipTerm?.zh === '夫人' && edge.unionCategory === 'marriage' && edge.negated !== true) {
      const wife = localPeople.get(edge.personId);
      const phrase = wifePhrases.find(phrase => unit.zh.includes(phrase) && wife?.mentions.some(mention =>
        mention.unit.id === unit.id && mention.spans.zh.some(span => span.exact === phrase)));
      if (phrase) return { phrase, relationship: 'wife' };
    }
    if (edge.personId !== person.localId || claim.subject === person.localId || !claim.subject.startsWith(prefix)) continue;
    const youngerBrother = edge.relation === 'sibling-of' && edge.subjectRelativeAge === 'younger' && edge.kinshipTerm?.zh === '弟';
    const daughter = edge.relation === 'child-of' && edge.parentage === 'biological' && edge.kinshipTerm?.zh === '女' &&
      claims.some(inverse => inverse.subject === person.localId && inverse.value.personId === claim.subject &&
        inverse.value.relation === 'parent-of' && inverse.value.parentage === 'biological' &&
        inverse.value.subjectRole === 'father' && inverse.value.objectRole === 'daughter' && inverse.value.kinshipTerm?.zh === '女');
    if (!youngerBrother && !daughter) continue;
    const phrase = name + (youngerBrother ? '弟' : '之女');
    const relative = localPeople.get(claim.subject);
    if (unit.zh.includes(phrase) && relative?.mentions.some(mention => mention.unit.id === unit.id &&
      mention.spans.zh.some(span => span.exact === phrase))) {
      return { phrase, relationship: youngerBrother ? 'younger brother' : 'daughter' };
    }
  }
  return null;
}

function reviewedEmbeddedKinship(person, chapter, localPeople, witness, sourceId, unit, names) {
  const patterns = [
    {kind:'temple', suffix:'母', relation:'parent-of', relationship:'mother'},
    {kind:'personal', suffix:'後', relation:'descendant-of', relationship:'descendant'},
  ];
  for (const {kind, suffix, relation, relationship} of patterns) {
    const name = names.find(claim => claim.certainty === 'explicit' && claim.value.kind === kind &&
      claim.value.zh && claim.evidence.includes(sourceId) && witness.quote.includes(claim.value.zh + suffix));
    if (!name) continue;
    const phrase = name.value.zh + suffix;
    if (!unit.zh.includes(phrase)) continue;
    const links = chapter.extraction.claims.filter(claim => claim.subject !== person.localId &&
      claim.predicate === 'family-relationship' && claim.certainty === 'explicit' && claim.evidence.includes(sourceId) &&
      claim.value.personId === person.localId && claim.value.relation === relation && claim.value.negated !== true &&
      claim.value.kinshipTerm?.zh === suffix && (relation !== 'parent-of' ||
        (claim.value.subjectRole === 'mother' && claim.value.objectRole === 'son' && claim.value.parentage === 'biological')) &&
      localPeople.get(claim.subject)?.mentions.some(mention => mention.unit.id === unit.id &&
        mention.spans.zh.some(span => span.exact === phrase)));
    if (links.length === 1) return {phrase, relationship, name:name.value, claimRefs:[name.id, links[0].id].sort()};
  }
  return null;
}

function reviewedEdictSpeaker(person, chapter, witness, unit, sourceId, names) {
  if (witness.quote !== '朕' || !unit?.zh.startsWith('朕') ||
      !names.some(claim => claim.certainty === 'explicit' && claim.value.kind === 'title' &&
        claim.value.zh === '朕' && claim.evidence.includes(sourceId))) return false;
  const introduction = chapter.packet.units[chapter.packet.units.indexOf(unit) - 1];
  if (!introduction?.zh.trimEnd().match(/詔曰[：:][「『]?$/u)) return false;
  const introId = sourceId.slice(0, -unit.id.length) + introduction.id;
  const authors = chapter.extraction.claims.filter(claim => claim.predicate === 'attribution' &&
    claim.certainty === 'explicit' && claim.evidence.includes(introId) && claim.evidence.includes(sourceId) &&
    claim.value.kind === 'edict' && claim.value.action === 'issued' && claim.value.role === 'author');
  return authors.length === 1 && authors[0].subject === person.localId &&
    person.claims.some(claim => claim.predicate === 'event-participation' && claim.certainty === 'explicit' &&
      claim.value.role === 'issuer' && claim.evidence.includes(introId));
}

function reviewedRegnalEdict(person, chapter, witness, unit, sourceId, names) {
  const intro = /^(?<date>(?<reign>\p{Script=Han}{2,4}?)(?:元|[一二三四五六七八九十廿卅]+)年)諭曰[：:](?<quote>[「『])/u.exec(unit?.zh ?? '');
  if (!intro || witness.quote !== intro.groups.reign) return null;
  const name = names.find(claim => claim.certainty === 'explicit' && claim.value.kind === 'regnal-name' &&
    claim.value.zh === intro.groups.reign && claim.evidence.includes(sourceId));
  if (!name) return null;
  const next = chapter.packet.units[chapter.packet.units.indexOf(unit) + 1];
  const closingQuote = intro.groups.quote === '「' ? '」' : '』';
  if (!next?.zh.trimEnd().endsWith(closingQuote)) return null;
  const nextId = sourceId.slice(0, -unit.id.length) + next.id;
  const authors = chapter.extraction.claims.filter(claim => claim.predicate === 'attribution' &&
    claim.certainty === 'explicit' && claim.value.kind === 'edict' && claim.value.role === 'author' && claim.evidence.includes(sourceId));
  if (authors.length !== 1) return null;
  const [author] = authors;
  if (author.subject !== person.localId || author.evidence.length !== 2 || !author.evidence.includes(nextId) ||
      author.value.dateContext?.sourceDate?.text !== intro.groups.date) return null;
  return { phrase: `${intro.groups.date}諭曰`, claimRefs: [name.id, author.id].sort() };
}

function reviewedRegnalRegulation(person, chapter, witness, unit, sourceId, names) {
  const clause = /^(?<date>(?<reign>\p{Script=Han}{2,4})初元)，(?<measure>定[^。]+)。/u.exec(unit?.zh ?? '');
  if (!clause || witness.quote !== clause.groups.reign) return null;
  const name = names.find(claim => claim.certainty === 'explicit' &&
    ['regnal', 'regnal-name'].includes(claim.value.kind) && claim.value.zh === witness.quote && claim.evidence.includes(sourceId));
  if (!name) return null;
  const issuers = chapter.extraction.claims.filter(claim => claim.predicate === 'event-participation' &&
    claim.certainty === 'explicit' && claim.evidence.includes(sourceId) && claim.value.kind === 'regulation' &&
    claim.value.role === 'issuer' && claim.value.action === 'fixed' &&
    claim.value.dateContext?.sourceDate?.text === clause.groups.date && claim.value.label?.zh === clause.groups.measure);
  if (issuers.length !== 1 || issuers[0].subject !== person.localId) return null;
  return { phrase: `${clause.groups.date}，${clause.groups.measure}`,
    claimRefs: [name.id, issuers[0].id].sort() };
}

function reviewedAutobiographyAuthor(person, chapter, witness, unit, sourceId) {
  if (!unit?.zh.startsWith(witness.quote)) return null;
  const introduction = chapter.packet.units[chapter.packet.units.indexOf(unit) - 1];
  if (!introduction?.zh.trimEnd().match(/著《[^》]+自[敘序]》(?:云|曰)[：:]$/u)) return null;
  const attributions = chapter.extraction.claims.filter(claim =>
    claim.predicate === 'attribution' && claim.certainty === 'explicit' &&
    claim.value.kind === 'autobiography' && claim.value.role === 'author' &&
    claim.value.quoted === true && claim.value.units?.includes(unit.id) && claim.evidence.includes(sourceId));
  if (attributions.length !== 1) return null;
  const [attribution] = attributions;
  const provenance = attribution.value.provenance;
  return attribution.subject === person.localId && provenance?.mode === 'self-report' &&
    provenance.sourcePersonId === person.localId ? attribution : null;
}

function reviewedCaptivePair(person, chapter, localPeople, proof, witness, unit, sourceId) {
  if (!proof.unresolvedIdentity || witness.quote !== '二帝' || !unit?.zh.includes('獲二帝')) return false;
  const inUnit = claim => claim.evidence.includes(sourceId);
  const member = candidate => candidate.claims.some(claim => inUnit(claim) && claim.predicate === 'name' &&
    claim.certainty === 'strongly-inferred' && claim.value.kind === 'descriptive-kinship' && claim.value.zh === witness.quote) &&
    candidate.claims.some(claim => inUnit(claim) && claim.predicate === 'event-participation' && claim.value.role === 'captive');
  if (!member(person)) return false;
  const peers = chapter.extraction.claims.filter(claim => inUnit(claim) && claim.predicate === 'family-relationship' &&
    claim.certainty === 'strongly-inferred' && claim.value.relation === 'kin-of' && claim.value.personId === person.localId &&
    claim.subject !== person.localId && claim.value.kinshipTerm?.zh === witness.quote &&
    claim.value.subjectRole === 'co-captive' && claim.value.objectRole === 'co-captive');
  if (peers.length !== 1) return false;
  const other = localPeople.get(peers[0].subject);
  return other && other.book === person.book && other.chapter === person.chapter && member(other) &&
    other.mentions.some(mention => mention.unit.id === unit.id && mention.spans.zh.some(span => span.exact === witness.quote));
}

function reviewedLocalParallelWitnesses(person, proof, sourceText, evidenceChapters) {
  const external = parallelIdentitySources(person.localId);
  if (!proof.unresolvedIdentity || !evidenceChapters || !external.length) return [];
  const sources = new Map(sourceText);
  for (const {book, chapter, unitId} of external) {
    const key = `${book}:${chapter}`;
    const unit = evidenceChapters.get(key)?.packet.units.find(row => row.id === unitId);
    if (!unit) return [];
    sources.set(`${key}:${unitId}`, unit.zh);
  }
  return reviewedParallelIdentityWitnesses(person, sources, proof.sourceWitnesses)
    .filter(witness => witness.book === person.book && witness.chapter === person.chapter);
}

// Called only after the product's independent identity/source/date/editorial
// gates. These citations never create textual mentions or change membership.
export function reviewedInferredSourceReferences(members, corpus, canonicalId, certificates) {
  const references = new Map();
  for (const person of members) {
    if (person.mentions.length || !person.mentionException?.trim()) continue;
    const names = person.claims.filter(claim => claim.predicate === 'name');
    if (!names.length) continue;
    const inferredKinship = names.every(claim => claim.certainty === 'strongly-inferred' && claim.value.kind === 'descriptive-kinship');
    const certificate = certificates.find(item => item.scope.book === person.book && item.scope.chapter === person.chapter);
    if (!certificate) continue;
    const proof = certificate.retained.find(item => item.canonicalPersonId === canonicalId && item.localPeople.includes(person.localId));
    if (!proof) continue;
    const chapter = corpus.chapters.find(item => item.extraction.book === person.book && item.extraction.chapter === person.chapter);
    if (!chapter?.packet?.units) throw new Error(`Missing current inferred-reference source packet: ${person.localId}`);
    const prefix = `${person.book}:${person.chapter}:`;
    const units = new Map(chapter.packet.units.map(unit => [prefix + unit.id, unit]));
    const sourceText = new Map([...units].map(([id, unit]) => [id, unit.zh]));
    const reviewedParallel = reviewedLocalParallelWitnesses(person, proof, sourceText, corpus.identityEvidenceChapters);
    const witnesses = proof.sourceWitnesses.filter(witness => witness.localId === person.localId &&
      witness.book === person.book && witness.chapter === person.chapter);
    for (const witness of witnesses) {
      const sourceId = prefix + witness.unitId;
      // Collective aliases (二袁) and explicit kinship labels (兄) may identify
      // an independently reviewed person without an individual inline mention.
      // Require that exact explicit Chinese label in this very witness/unit;
      // a personal-name claim or an arbitrary exception grants no citation.
      const citedNames = names.filter(claim => claim.certainty === 'explicit' &&
        ['alternate', 'descriptive-kinship'].includes(claim.value.kind) &&
        claim.value.zh?.trim() && witness.quote.includes(claim.value.zh) && claim.evidence.includes(sourceId));
      const unit = units.get(sourceId);
      const embeddedName = names.find(claim => claim.certainty === 'explicit' && claim.value.kind === 'title' &&
        claim.value.zh === witness.quote && claim.evidence.includes(sourceId));
      const embeddedKinship = unit && embeddedName
        ? embeddedTitleKinshipReference(person, chapter, corpus.localPeople, embeddedName.value.zh, sourceId, unit)
        : null;
      const embeddedPersonalName = names.find(claim => claim.certainty === 'explicit' &&
        ['personal', 'personal-name'].includes(claim.value.kind) && claim.value.zh === witness.quote && claim.evidence.includes(sourceId));
      const namedRelative = unit && embeddedPersonalName
        ? embeddedNamedRelativeReference(person, chapter, corpus.localPeople, embeddedPersonalName.value.zh, sourceId, unit)
        : null;
      const reviewedRelative = unit && reviewedEmbeddedKinship(person, chapter, corpus.localPeople, witness, sourceId, unit, names);
      // A two-person collective can attest an unresolved local person without
      // identifying an individual by name. Require the entire reviewed phrase.
      const collectiveSurname = proof.unresolvedIdentity === true && /^二\p{Script=Han}$/u.test(witness.quote) &&
        names.every(claim => claim.certainty === 'strongly-inferred' && claim.value.kind === 'surname' &&
          witness.quote === `二${claim.value.zh}` && claim.evidence.includes(sourceId));
      const edict = reviewedEdictSpeaker(person, chapter, witness, unit, sourceId, names);
      const regnalEdict = reviewedRegnalEdict(person, chapter, witness, unit, sourceId, names);
      const regnalRegulation = reviewedRegnalRegulation(person, chapter, witness, unit, sourceId, names);
      const maternalEdict = maternalEdictWitness(person, sourceId, witness.quote, unit?.zh, corpus.localPeople);
      const empress = unit && collectiveEmpressWitness(person, sourceId, witness.quote, unit.zh, corpus.localPeople);
      const unnamedWife = inferredWifeFromElderBrotherWitness(
        person, sourceId, witness.quote, unit?.zh, corpus.localPeople, sourceText, localNameKeys, new Map());
      const unnamedFather = collectiveFatherPrimaryWitness(
        person, sourceId, witness.quote, sourceText, corpus.localPeople, localNameKeys, new Map());
      const captives = reviewedCaptivePair(person, chapter, corpus.localPeople, proof, witness, unit, sourceId);
      const parallelAllusion = reviewedParallel.includes(witness);
      const firstPerson = /^[余予]$/u.test(witness.quote) &&
        citedNames.some(claim => claim.value.kind === 'descriptive-kinship' &&
          claim.value.zh === witness.quote && claim.value.en === 'I');
      const autobiography = firstPerson ? reviewedAutobiographyAuthor(person, chapter, witness, unit, sourceId) : null;
      if (firstPerson && !autobiography) continue;
      if (!inferredKinship && !citedNames.length && !embeddedKinship && !namedRelative && !reviewedRelative && !collectiveSurname && !edict && !regnalEdict && !regnalRegulation && !maternalEdict && !captives && !empress && !unnamedWife && !unnamedFather && !parallelAllusion) continue;
      // Reuse the same narrow source-bound kinship graph checks as canonical
      // certification. Arbitrary claimed evidence or mentionException is insufficient.
      if (!parallelAllusion) assertDossierPrimaryWitness(witness, person, sourceText, localNameKeys, new Map(), corpus.localPeople);
      const citedPredicates = parallelAllusion ? ['name', 'attestation']
        : (edict || autobiography) ? ['name', 'attribution']
        : captives ? ['name', 'event-participation'] : ['name', 'family-relationship'];
      const claimRefs = regnalEdict?.claimRefs ?? regnalRegulation?.claimRefs ?? maternalEdict?.claimRefs ?? reviewedRelative?.claimRefs ?? person.claims.filter(claim => citedPredicates.includes(claim.predicate) &&
        claim.evidence.includes(sourceId)).map(claim => claim.id).sort();
      const key = sourceId;
      if (references.has(key)) {
        const previous = references.get(key);
        previous.claimRefs = [...new Set([...previous.claimRefs, ...claimRefs])].sort();
        continue;
      }
      const kinship = !autobiography && (inferredKinship || embeddedKinship || namedRelative || reviewedRelative || empress || unnamedWife || unnamedFather ||
        (citedNames.length > 0 && citedNames.every(claim => claim.value.kind === 'descriptive-kinship')));
      let inference = 'This person is identified through an independently reviewed collective or kinship reference in this passage.';
      if (embeddedKinship) inference = 'This person is named within a reference to his ' + embeddedKinship.reference + ' in this passage.';
      else if (namedRelative) inference = `This person is named within a reference to his ${namedRelative.relationship} in this passage.`;
      else if (reviewedRelative) inference = `This person is named within a reference to his ${reviewedRelative.relationship} in this passage.`;
      else if (inferredKinship) inference = 'This unnamed relative is inferred from the kinship described in this passage.';
      else if (unnamedFather) inference = 'The passage identifies each unnamed father through his named son.';
      else if (unnamedWife) inference = 'This unnamed wife is identified through the reference to her elder brother and the preceding passage naming her husband.';
      else if (edict) inference = 'The source introduces an imperial edict in the preceding passage. The speaker is identified by independently reviewed attribution.';
      else if (maternalEdict) inference = 'The ruler is identified by the independently reviewed edict elevating his mother.';
      else if (regnalEdict) inference = 'The source introduces an edict under this reign date. The ruler is identified by independently reviewed attribution.';
      else if (regnalRegulation) inference = 'The source records a dated regulation whose issuer is identified by independent review.';
      else if (autobiography) inference = 'The preceding passage introduces an autobiography. The author refers to himself in the first person here.';
      else if (empress) inference = 'This passage refers to two empresses together. The reviewed citation identifies this empress through her named spouse.';
      else if (captives) inference = 'The passage describes two captive emperors together. The citation preserves the independently reviewed uncertainty about the individual identity.';
      else if (parallelAllusion) inference = 'The ruler is implicit in this passage. His identification draws on the independently reviewed parallel account.';
      references.set(key, {book:person.book,chapter:person.chapter,unitId:unit.id,
        blockIndex:unit.blockIndex,collection:unit.collection,itemIndex:unit.itemIndex,unitKind:unit.kind,
        kinds:[kinship ? 'inferred-kinship' : 'reviewed-allusion'],languages:['zh','en'].filter(language => unit[language]?.trim()),
        mentionRefs:[],claimRefs,sourceQuote:embeddedKinship?.phrase ?? namedRelative?.phrase ?? reviewedRelative?.phrase ?? regnalEdict?.phrase ?? regnalRegulation?.phrase ?? witness.quote,reviewedCaseId:proof.caseId,inference,
        ...(embeddedKinship || namedRelative || reviewedRelative ? { nestedName: nestedReviewedName(
          reviewedRelative?.name ?? (embeddedKinship ? embeddedName.value : embeddedPersonalName.value), unit) } : {})});
    }
  }
  return [...references.values()].sort((a,b) => a.book.localeCompare(b.book) ||
    a.chapter.localeCompare(b.chapter) || a.blockIndex-b.blockIndex || a.unitId.localeCompare(b.unitId));
}
