#!/usr/bin/env node

import crypto from 'node:crypto';
import assert from 'node:assert/strict';
import { createPeopleCorpusReader, loadValidatedPeopleCorpusOnDemand } from './lib/people-corpus-reader.mjs';
import { identityInputSeal, peopleDigest } from './lib/people-identity-seal.mjs';
import { assertRemotePeopleGeneration } from './lib/people-generation-policy.mjs';
import { dateAuditStatus } from './lib/people-date-audit.mjs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { assessCorpusIdentityReviews, applyReviewedIdentityUncertainty } from './lib/people-chapter-identity.mjs';
import { loadValidatedResolutionDocuments } from './lib/people-corpus.mjs';
import { PEOPLE_DIR, REPO_ROOT, readJson, writeJsonAtomic } from './lib/people-content.mjs';
import {
  writePeopleCatalog,
  writePeopleSiteIndex,
} from './lib/people-generated-data.mjs';
import { formatSchemaErrors, getPeopleSchemaValidator } from './lib/people-schema.mjs';
import {
  assertPeopleCatalogPublicationState,
  peopleCatalogIsComplete,
} from './lib/people-publication.mjs';
import { personSlug, resolveAcceptedPeopleClusters } from './lib/people-resolution.mjs';
import { reviewedInferredSourceReferences } from './lib/people-inferred-source-references.mjs';

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
const CANONICAL_SCHEMA_ID = 'https://24histories.com/schema/people/canonical-person-v1.json';
const CATALOG_SCHEMA_ID = 'https://24histories.com/schema/people/catalog-v1.json';
const SITE_INDEX_SCHEMA_ID = 'https://24histories.com/schema/people/site-index-v2.json';

const CLAIM_TARGETS = new Map([
  ['ethnicity', 'ethnicities'],
  ['lineage', 'lineages'],
  ['family-relationship', 'familyRelationships'],
  ['family-summary', 'familySummaries'],
  ['occupation', 'occupations'],
  ['polity-association', 'polityAssociations'],
  ['native-place', 'placeAssociations'],
  ['place-association', 'placeAssociations'],
  ['organization-association', 'organizationAssociations'],
  ['education', 'education'],
  ['credential', 'credentials'],
  ['belief-association', 'beliefs'],
  ['skill', 'skills'],
  ['office', 'offices'],
  ['noble-title', 'titlesAndHonors'],
  ['enfeoffment', 'titlesAndHonors'],
  ['honor', 'titlesAndHonors'],
  ['status', 'statuses'],
  ['legal-action', 'legalActions'],
  ['relationship', 'relationships'],
  ['authorship', 'works'],
  ['work-association', 'works'],
  ['attribution', 'attributions'],
  ['event-participation', 'events'],
  ['assessment', 'assessments'],
  ['material-association', 'materialAssociations'],
  ['biographical-attribute', 'attributes'],
  ['textual-variant', 'sourceIssues'],
  ['conflict', 'sourceIssues'],
  ['accession', 'rulershipEvents'],
  ['deposition', 'rulershipEvents'],
]);
const FAMILY_RELATION_INVERSES = new Map([
  ['parent-of', 'child-of'],
  ['child-of', 'parent-of'],
  ['sibling-of', 'sibling-of'],
  ['spouse-of', 'spouse-of'],
  ['betrothed-to', 'betrothed-to'],
  ['ancestor-of', 'descendant-of'],
  ['descendant-of', 'ancestor-of'],
  ['kin-of', 'kin-of'],
]);
const SYMMETRIC_FAMILY_RELATIONS = new Set(['sibling-of', 'spouse-of', 'betrothed-to', 'kin-of']);

function canonicalJson(value) {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

function parseArgs(argv) {
  const options = {
    out: path.join(PEOPLE_DIR, 'generated', 'catalog.json'),
    siteIndexOut: path.join(PEOPLE_DIR, 'generated', 'site-index.json'),
    requireResolved: false,
    selfTest: false,
  };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    const nextPath = () => {
      const value = argv[++index];
      if (!value) throw new Error(`${arg} requires a path`);
      return path.resolve(REPO_ROOT, value);
    };
    if (arg === '--out') options.out = nextPath();
    else if (arg === '--candidates-out') throw new Error('Fresh pair output is retired; use people:identity:prepare for a chapter dossier review');
    else if (arg === '--site-index-out') options.siteIndexOut = nextPath();
    else if (arg === '--require-resolved') options.requireResolved = true;
    else if (arg === '--self-test') options.selfTest = true;
    else if (arg === '--help' || arg === '-h') {
      console.log(`Usage: node scripts/compile-people-catalog.mjs [options]

Options:
  --out PATH             Generated catalog path.
  --site-index-out PATH  Generated chapter mention-link index path.
  --require-resolved     Fail unless coverage, date audits, translation repairs, and identity resolution are complete.
  --self-test            Run compiler fixtures.`);
      process.exit(0);
    } else throw new Error(`Unknown option: ${arg}`);
  }
  return options;
}

function rewriteLocalPersonRefs(value, localMap, isReference = false) {
  if (Array.isArray(value)) return value.map((item) => rewriteLocalPersonRefs(item, localMap, isReference));
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [key, rewriteLocalPersonRefs(item, localMap, /personIds?$/iu.test(key))]),
    );
  }
  if (typeof value !== 'string') return value;
  if (localMap.has(value)) return localMap.get(value);
  if (isReference && /^[a-z0-9_-]+:\d{3}:p\d{3,}$/u.test(value)) {
    throw new Error(`Cannot compile unresolved local person reference ${value}`);
  }
  return value;
}

function claimView(claim, localMap) {
  return {
    predicate: claim.predicate,
    value: rewriteLocalPersonRefs(claim.value, localMap),
    certainty: claim.certainty,
    evidence: [...claim.evidence],
    claimRefs: [claim.id],
  };
}

function dedupeClaimViews(values) {
  const byFact = new Map();
  for (const value of values) {
    const key = canonicalJson([value.predicate, value.value, value.certainty]);
    const current = byFact.get(key);
    if (!current) {
      byFact.set(key, {
        ...value,
        evidence: [...value.evidence],
        claimRefs: [...value.claimRefs],
      });
      continue;
    }
    current.evidence = [...new Set([...current.evidence, ...value.evidence])].sort();
    current.claimRefs = [...new Set([...current.claimRefs, ...value.claimRefs])].sort();
  }
  return [...byFact.values()].sort((left, right) =>
    left.predicate.localeCompare(right.predicate) || canonicalJson(left.value).localeCompare(canonicalJson(right.value))
  );
}

function frequencyChoice(values) {
  const counts = new Map();
  for (const value of values.filter(Boolean)) counts.set(value, (counts.get(value) ?? 0) + 1);
  return [...counts.entries()].sort((left, right) => right[1] - left[1] || left[0].localeCompare(right[0]))[0]?.[0] ?? null;
}

const GENERIC_DESCRIPTOR_WORDS = new Set([
  'administrator', 'and', 'aristocrat', 'attendant', 'consort', 'court', 'emperor', 'empress',
  'envoy', 'eunuch', 'family', 'figure', 'general', 'historian', 'individual', 'king', 'lady',
  'leader', 'man', 'member', 'military', 'minister', 'named', 'officer', 'official', 'palace',
  'person', 'prince', 'princess', 'queen', 'rebel', 'royal', 'ruler', 'scholar', 'statesman',
  'the', 'tribal', 'woman', 'warlord',
]);

function normalizeDescriptor(value) {
  return String(value ?? '').trim().replace(/\s+/gu, ' ');
}

function descriptorIsGeneric(value, roles) {
  const normalized = normalizeDescriptor(value).toLocaleLowerCase('en').replace(/[^a-z0-9]+/gu, ' ').trim();
  if (!normalized) return true;
  const roleLabels = new Set(roles.flatMap((role) => [role.label, role.roleId])
    .map((label) => normalizeDescriptor(label).toLocaleLowerCase('en').replace(/[^a-z0-9]+/gu, ' ').trim()));
  if (roleLabels.has(normalized)) return true;
  return normalized.split(' ').every((word) => GENERIC_DESCRIPTOR_WORDS.has(word));
}

function preferredDescriptor(values, roles) {
  const counts = new Map();
  for (const raw of values) {
    const value = normalizeDescriptor(raw);
    if (value) counts.set(value, (counts.get(value) ?? 0) + 1);
  }
  const entries = [...counts.entries()];
  const specific = entries.filter(([value]) => !descriptorIsGeneric(value, roles));
  const pool = specific.length ? specific : entries;
  return pool.sort((left, right) =>
    right[1] - left[1] ||
    Math.min(right[0].split(' ').length, 16) - Math.min(left[0].split(' ').length, 16) ||
    left[0].length - right[0].length ||
    left[0].localeCompare(right[0])
  )[0]?.[0] ?? null;
}

function sourcePreferredNameSuggestion(members) {
  return members.map((member, order) => ({
    value: member.preferredNameSuggestion,
    order,
    score: Number(Boolean(member.preferredNameSuggestion.en)) * 4 +
      Number(Boolean(member.preferredNameSuggestion.zh)) * 4 +
      Number(Boolean(member.preferredNameSuggestion.pinyin)),
  })).sort((left, right) => right.score - left.score || left.order - right.order)[0]?.value ?? {};
}

function preferredName(members, override = null, clusterId = null) {
  const nameClaims = members.flatMap((member) => member.claims).filter((claim) => claim.predicate === 'name');
  if (override?.preferredName) {
    const selected = override.preferredName;
    const claimRefs = nameClaims.filter((claim) =>
      (!selected.en || claim.value?.en === selected.en) &&
      (!selected.zh || claim.value?.zh === selected.zh)
    ).map((claim) => claim.id);
    if (!claimRefs.length) {
      const cluster = clusterId
        ? ` for ${clusterId} (${members.map((member) => member.localId).join(', ')})`
        : '';
      throw new Error(
        `Preferred-name override ${JSON.stringify(selected)}${cluster} is not supported by a source name claim`,
      );
    }
    return {
      kind: selected.kind,
      en: selected.en ?? null,
      zh: selected.zh ?? null,
      pinyin: selected.pinyin ?? null,
      preferred: true,
      claimRefs: [...new Set(claimRefs)].sort(),
    };
  }
  const selected = sourcePreferredNameSuggestion(members);
  const claimRefs = nameClaims
    .filter((claim) =>
      (selected.en && claim.value?.en === selected.en) || (selected.zh && claim.value?.zh === selected.zh)
    )
    .map((claim) => claim.id);
  return {
    kind: 'personal',
    en: selected.en ?? null,
    zh: selected.zh ?? null,
    pinyin: selected.pinyin ?? null,
    preferred: true,
    claimRefs: [...new Set(claimRefs)].sort(),
  };
}

function preferredNameOverrideErrors(clusters, corpus, overrides) {
  const errors = [];
  for (const cluster of clusters) {
    const override = overrides[cluster.canonicalPersonId];
    if (!override?.preferredName) continue;
    const members = cluster.localPeople.map((localId) => corpus.localPeople.get(localId));
    try {
      preferredName(members, override, cluster.canonicalPersonId);
    } catch (error) {
      if (!String(error?.message ?? error).startsWith('Preferred-name override ')) throw error;
      errors.push(error.message);
    }
  }
  return errors;
}

function canonicalNames(members, preferred) {
  const byName = new Map();
  for (const claim of members.flatMap((member) => member.claims).filter((item) => item.predicate === 'name')) {
    const value = {
      kind: claim.value?.kind ?? 'alternate',
      en: claim.value?.en ?? null,
      zh: claim.value?.zh ?? null,
      pinyin: claim.value?.pinyin ?? null,
    };
    const key = canonicalJson(value);
    const current = byName.get(key) ?? { ...value, preferred: false, claimRefs: [] };
    current.claimRefs.push(claim.id);
    byName.set(key, current);
  }
  const preferredKey = canonicalJson({
    kind: preferred.kind,
    en: preferred.en,
    zh: preferred.zh,
    pinyin: preferred.pinyin,
  });
  if (!byName.has(preferredKey)) byName.set(preferredKey, { ...preferred, preferred: true });
  for (const [key, value] of byName) {
    value.preferred = key === preferredKey;
    value.claimRefs = [...new Set(value.claimRefs)].sort();
  }
  return [...byName.values()].sort((left, right) =>
    Number(right.preferred) - Number(left.preferred) ||
    String(left.en ?? left.zh ?? '').localeCompare(String(right.en ?? right.zh ?? ''))
  );
}

function canonicalRoles(members, roleLabels) {
  const byRole = new Map();
  for (const claim of members.flatMap((member) => member.claims).filter((item) => item.predicate === 'role')) {
    const roleId = claim.value?.roleId;
    if (!roleId) continue;
    const current = byRole.get(roleId) ?? {
      roleId,
      label: roleLabels.get(roleId) ?? roleId,
      certainty: claim.certainty,
      claimRefs: [],
    };
    current.claimRefs.push(claim.id);
    byRole.set(roleId, current);
  }
  for (const role of byRole.values()) role.claimRefs = [...new Set(role.claimRefs)].sort();
  return [...byRole.values()].sort((left, right) => left.label.localeCompare(right.label));
}

function sexValue(members) {
  const values = members.flatMap((member) => member.claims)
    .filter((claim) => claim.predicate === 'sex')
    .map((claim) => claim.value?.sex ?? claim.value?.gender ?? claim.value?.value)
    .filter((value) => typeof value === 'string' && value.trim());
  return new Set(values).size === 1 ? values[0] : null;
}

function identificationStatus(members) {
  const kinds = members.flatMap((member) => member.claims)
    .filter((claim) => claim.predicate === 'name')
    .map((claim) => claim.value?.kind)
    .filter(Boolean);
  if (kinds.length === 0) return 'uncertain';
  if (kinds.every((kind) => kind === 'descriptive-kinship')) return 'anonymous-individuated';
  if (kinds.every((kind) => kind === 'title')) return 'title-only';
  return 'named';
}

function swapValueFields(value, left, right) {
  const leftValue = value[left];
  const rightValue = value[right];
  if (rightValue === undefined) delete value[left];
  else value[left] = rightValue;
  if (leftValue === undefined) delete value[right];
  else value[right] = leftValue;
}

function normalizedFamilyStructure(subjectPersonId, relation, objectPersonId) {
  let fromPersonId = subjectPersonId;
  let normalizedRelation = relation;
  let toPersonId = objectPersonId;
  if (relation === 'child-of') {
    fromPersonId = objectPersonId;
    normalizedRelation = 'parent-of';
    toPersonId = subjectPersonId;
  } else if (relation === 'descendant-of') {
    fromPersonId = objectPersonId;
    normalizedRelation = 'ancestor-of';
    toPersonId = subjectPersonId;
  } else if (SYMMETRIC_FAMILY_RELATIONS.has(relation) && fromPersonId.localeCompare(toPersonId) > 0) {
    [fromPersonId, toPersonId] = [toPersonId, fromPersonId];
  }
  return { fromPersonId, relation: normalizedRelation, toPersonId };
}

function familyStructureKey(subjectPersonId, relation, objectPersonId) {
  return canonicalJson(normalizedFamilyStructure(subjectPersonId, relation, objectPersonId));
}

function familyEdgeId(structure) {
  const digest = crypto.createHash('sha256')
    .update(`24histories-family-edge:${canonicalJson(structure)}`)
    .digest('hex')
    .slice(0, 24);
  return `fam_${digest}`;
}

function buildCanonicalFamilyEdges(people) {
  const personIds = new Set(people.map((person) => person.id));
  const byStructure = new Map();
  for (const source of people) {
    for (const relationship of source.familyRelationships) {
      const objectPersonId = relationship.value?.personId;
      if (!personIds.has(objectPersonId)) {
        throw new Error(`${source.id} family relationship refers to unknown canonical person ${objectPersonId}`);
      }
      if (objectPersonId === source.id) {
        throw new Error(`${source.id} has a self-referential family relationship; identity resolution likely made a false merge`);
      }
      if (!FAMILY_RELATION_INVERSES.has(relationship.value?.relation)) {
        throw new Error(`${source.id} uses unknown family relation ${JSON.stringify(relationship.value?.relation)}`);
      }
      const structure = normalizedFamilyStructure(source.id, relationship.value.relation, objectPersonId);
      const key = canonicalJson(structure);
      const edge = byStructure.get(key) ?? {
        id: familyEdgeId(structure),
        ...structure,
        assertions: [],
      };
      const details = structuredClone(relationship.value);
      delete details.relation;
      delete details.personId;
      const assertionKey = canonicalJson([
        source.id,
        relationship.value.relation,
        objectPersonId,
        details,
        relationship.certainty,
      ]);
      const existing = edge.assertions.find((assertion) => assertion._key === assertionKey);
      if (existing) {
        existing.evidence = [...new Set([...existing.evidence, ...relationship.evidence])].sort();
        existing.claimRefs = [...new Set([...existing.claimRefs, ...relationship.claimRefs])].sort();
      } else {
        edge.assertions.push({
          _key: assertionKey,
          subjectPersonId: source.id,
          relation: relationship.value.relation,
          objectPersonId,
          details,
          certainty: relationship.certainty,
          evidence: [...relationship.evidence],
          claimRefs: [...relationship.claimRefs],
        });
      }
      byStructure.set(key, edge);
    }
  }
  return [...byStructure.values()].map((edge) => ({
    ...edge,
    assertions: edge.assertions
      .map(({ _key, ...assertion }) => assertion)
      .sort((left, right) =>
        left.subjectPersonId.localeCompare(right.subjectPersonId) ||
        left.relation.localeCompare(right.relation) ||
        canonicalJson(left.details).localeCompare(canonicalJson(right.details))
      ),
  })).sort((left, right) => left.id.localeCompare(right.id));
}

function addInverseFamilyRelationships(people) {
  const byId = new Map(people.map((person) => [person.id, person]));
  const additions = new Map();
  for (const source of people) {
    for (const relationship of source.familyRelationships) {
      const targetId = relationship.value?.personId;
      const target = byId.get(targetId);
      if (!target) throw new Error(`${source.id} family relationship refers to unknown canonical person ${targetId}`);
      if (targetId === source.id) {
        throw new Error(`${source.id} has a self-referential family relationship; identity resolution likely made a false merge`);
      }
      const inverseRelation = FAMILY_RELATION_INVERSES.get(relationship.value?.relation);
      if (!inverseRelation) {
        throw new Error(`${source.id} uses unknown family relation ${JSON.stringify(relationship.value?.relation)}`);
      }
      const value = structuredClone(relationship.value);
      value.personId = source.id;
      value.relation = inverseRelation;
      swapValueFields(value, 'subjectRole', 'objectRole');
      swapValueFields(value, 'subjectBirthOrder', 'objectBirthOrder');
      if (value.subjectRelativeAge === 'elder') value.subjectRelativeAge = 'younger';
      else if (value.subjectRelativeAge === 'younger') value.subjectRelativeAge = 'elder';
      const inverse = { ...structuredClone(relationship), derivedInverse: true, value };
      if (!additions.has(targetId)) additions.set(targetId, []);
      additions.get(targetId).push(inverse);
    }
  }
  for (const [targetId, inverseRelationships] of additions) {
    const target = byId.get(targetId);
    target.familyRelationships = dedupeClaimViews([...target.familyRelationships, ...inverseRelationships]);
  }
}

function attachFamilyEdgeIds(people, familyEdges) {
  const edgeByStructure = new Map(familyEdges.map((edge) => [
    familyStructureKey(edge.fromPersonId, edge.relation, edge.toPersonId),
    edge.id,
  ]));
  for (const source of people) {
    for (const relationship of source.familyRelationships) {
      const key = familyStructureKey(source.id, relationship.value.relation, relationship.value.personId);
      const edgeId = edgeByStructure.get(key);
      if (!edgeId) throw new Error(`No family graph edge for ${source.id} ${relationship.value.relation}`);
      relationship.edgeId = edgeId;
    }
  }
}

function validateCanonicalFamilyGraph(people, familyEdges) {
  const peopleById = new Map(people.map((person) => [person.id, person]));
  const edgesById = new Map();
  for (const edge of familyEdges) {
    if (edgesById.has(edge.id)) throw new Error(`Duplicate canonical family edge ${edge.id}`);
    edgesById.set(edge.id, edge);
    if (!peopleById.has(edge.fromPersonId) || !peopleById.has(edge.toPersonId)) {
      throw new Error(`${edge.id} refers to an unknown canonical person`);
    }
    if (edge.fromPersonId === edge.toPersonId) throw new Error(`${edge.id} is self-referential`);
    const edgeKey = familyStructureKey(edge.fromPersonId, edge.relation, edge.toPersonId);
    for (const assertion of edge.assertions) {
      const assertionKey = familyStructureKey(
        assertion.subjectPersonId,
        assertion.relation,
        assertion.objectPersonId,
      );
      if (assertionKey !== edgeKey) {
        throw new Error(`${edge.id} contains an assertion for a different structural relationship`);
      }
    }
    for (const [personId, otherPersonId] of [
      [edge.fromPersonId, edge.toPersonId],
      [edge.toPersonId, edge.fromPersonId],
    ]) {
      const linked = peopleById.get(personId).familyRelationships.some((relationship) =>
        relationship.edgeId === edge.id && relationship.value.personId === otherPersonId
      );
      if (!linked) throw new Error(`${edge.id} is missing reciprocal adjacency on ${personId}`);
    }
  }
  for (const person of people) {
    for (const relationship of person.familyRelationships) {
      const edge = edgesById.get(relationship.edgeId);
      if (!edge) throw new Error(`${person.id} refers to unknown family edge ${relationship.edgeId}`);
      const relationshipKey = familyStructureKey(
        person.id,
        relationship.value.relation,
        relationship.value.personId,
      );
      const edgeKey = familyStructureKey(edge.fromPersonId, edge.relation, edge.toPersonId);
      if (relationshipKey !== edgeKey) {
        throw new Error(`${person.id} adjacency ${relationship.edgeId} does not match its family edge`);
      }
    }
  }
}

const referenceKey = ({ book, chapter, unitId }) => `${book}:${chapter}:${unitId}`;
const compareReferences = (left, right) =>
  left.book.localeCompare(right.book) || left.chapter.localeCompare(right.chapter) ||
  left.blockIndex - right.blockIndex || left.unitId.localeCompare(right.unitId);

function canonicalReferences(members) {
  const byUnit = new Map();
  for (const member of members) {
    for (const mention of member.mentions) {
      const key = referenceKey({ book: member.book, chapter: member.chapter, unitId: mention.unit.id });
      const current = byUnit.get(key) ?? {
        book: member.book,
        chapter: member.chapter,
        unitId: mention.unit.id,
        blockIndex: mention.unit.blockIndex,
        collection: mention.unit.collection,
        itemIndex: mention.unit.itemIndex,
        unitKind: mention.unit.kind,
        kinds: new Set(),
        languages: new Set(),
        mentionRefs: [],
      };
      current.kinds.add(mention.kind);
      current.mentionRefs.push(mention.id);
      for (const language of ['zh', 'en']) {
        if (mention.spans[language].length > 0) current.languages.add(language);
      }
      byUnit.set(key, current);
    }
  }
  return [...byUnit.values()].map((reference) => ({
    ...reference,
    kinds: [...reference.kinds].sort(),
    languages: [...reference.languages].sort(),
    mentionRefs: [...new Set(reference.mentionRefs)].sort(),
  })).sort(compareReferences);
}

function buildPeopleSiteIndex(corpus, catalog, getDateStatus = dateAuditStatus) {
  const personById = new Map(catalog.people.map((person) => [person.id, person]));
  const chapters = {};
  for (const chapter of corpus.chapters) {
    const extraction = chapter.extraction;
    if (!extraction) continue;
    const key = `${extraction.book}:${extraction.chapter}`;
    chapters[key] = {
      book: extraction.book,
      chapter: extraction.chapter,
      promptVersion: extraction.run.promptVersion,
      dateAudit: getDateStatus(extraction.book, extraction.chapter),
      mentions: extraction.mentions.map((mention) => {
        const personId = catalog.localPersonMap[mention.person];
        const person = personById.get(personId);
        if (!person) throw new Error(`${mention.id} has no compiled canonical person`);
        return {
          mentionId: mention.id,
          personId,
          slug: person.slug,
          kind: mention.kind,
          unit: { ...mention.unit },
          spans: {
            zh: mention.spans.zh.map((span) => ({ ...span })),
            en: mention.spans.en.map((span) => ({ ...span })),
          },
        };
      }),
    };
  }
  const siteIndex = {
    schemaVersion: 2,
    generatedAt: catalog.generatedAt,
    complete: catalog.complete,
    currentPromptVersion: catalog.currentPromptVersion,
    chapters,
  };
  const ajv = getPeopleSchemaValidator();
  const validate = ajv.getSchema(SITE_INDEX_SCHEMA_ID);
  if (!validate(siteIndex)) {
    throw new Error(
      `People site index validation failed:\n${formatSchemaErrors(validate.errors).map((item) => `- ${item}`).join('\n')}`,
    );
  }
  return siteIndex;
}

function canonicalRecord(cluster, members, localMap, roleLabels, unresolvedLocalPeople, currentPromptVersion, override) {
  const preferred = preferredName(members, override, cluster.canonicalPersonId);
  const slugName = sourcePreferredNameSuggestion(members);
  const roles = canonicalRoles(members, roleLabels);
  const descriptors = members.map((member) => member.descriptorSuggestion);
  const descriptor = override?.preferredDescription ?? preferredDescriptor(descriptors, roles) ?? frequencyChoice(descriptors) ??
    (roles.map((role) => role.label).slice(0, 3).join(' and ') || 'Named Individual');
  const roleClaimRefs = roles.flatMap((role) => role.claimRefs);
  const historicities = new Set(members.map((member) => member.historicity));
  const historicity = historicities.size === 1 ? members[0].historicity : 'uncertain';
  const buckets = {
    ethnicities: [], lineages: [], occupations: [], rulershipEvents: [], polityAssociations: [],
    placeAssociations: [], organizationAssociations: [], offices: [], titlesAndHonors: [],
    statuses: [], legalActions: [], familyRelationships: [], familySummaries: [], relationships: [],
    education: [], credentials: [], beliefs: [],
    skills: [], works: [], attributions: [], events: [], assessments: [], materialAssociations: [], attributes: [],
    sourceIssues: [], otherClaims: [],
  };
  const life = { birth: [], death: [], ageClaims: [], attestedActivity: [] };

  for (const claim of members.flatMap((member) => member.claims)) {
    if (['name', 'role', 'sex', 'same-person', 'different-person'].includes(claim.predicate)) continue;
    const view = claimView(claim, localMap);
    if (claim.predicate === 'birth') life.birth.push(view);
    else if (claim.predicate === 'death') life.death.push(view);
    else if (claim.predicate === 'age') life.ageClaims.push(view);
    else if (claim.predicate === 'attestation') life.attestedActivity.push(view);
    else {
      const target = CLAIM_TARGETS.get(claim.predicate) ?? 'otherClaims';
      buckets[target].push(view);
    }
  }
  for (const key of Object.keys(buckets)) buckets[key] = dedupeClaimViews(buckets[key]);
  for (const key of Object.keys(life)) life[key] = dedupeClaimViews(life[key]);

  const hasUnresolvedIdentity = cluster.localPeople.some((localId) => unresolvedLocalPeople.has(localId));
  const promptVersions = [...new Set(members.map((member) => member.promptVersion))].sort((a, b) => a - b);
  const legacy = promptVersions.some((version) => version < currentPromptVersion);
  const notes = [];
  if (hasUnresolvedIdentity) notes.push('Independent chapter-person identity review required');
  if (legacy) notes.push(`Requires prompt-v${currentPromptVersion} source reread; current prompt versions: ${promptVersions.join(', ')}`);

  return {
    id: cluster.canonicalPersonId,
    // Explicit curation preserves a live URL when a later merge changes the earliest source name.
    slug: override?.preferredSlug ?? personSlug(slugName.en ?? slugName.pinyin ?? slugName.zh, cluster.canonicalPersonId),
    preferredName: preferred,
    description: { en: descriptor, claimRefs: [...new Set(roleClaimRefs)].sort() },
    historicity,
    identificationStatus: identificationStatus(members),
    sex: sexValue(members),
    sexClaims: dedupeClaimViews(members.flatMap((member) => member.claims)
      .filter((claim) => claim.predicate === 'sex')
      .map((claim) => claimView(claim, localMap))),
    names: canonicalNames(members, preferred),
    roles,
    ethnicities: buckets.ethnicities,
    lineages: buckets.lineages,
    occupations: buckets.occupations,
    life,
    rulershipEvents: buckets.rulershipEvents,
    polityAssociations: buckets.polityAssociations,
    placeAssociations: buckets.placeAssociations,
    organizationAssociations: buckets.organizationAssociations,
    offices: buckets.offices,
    titlesAndHonors: buckets.titlesAndHonors,
    statuses: buckets.statuses,
    legalActions: buckets.legalActions,
    familyRelationships: buckets.familyRelationships,
    familySummaries: buckets.familySummaries,
    relationships: buckets.relationships,
    education: buckets.education,
    credentials: buckets.credentials,
    beliefs: buckets.beliefs,
    skills: buckets.skills,
    works: buckets.works,
    attributions: buckets.attributions,
    events: buckets.events,
    assessments: buckets.assessments,
    materialAssociations: buckets.materialAssociations,
    attributes: buckets.attributes,
    sourceIssues: buckets.sourceIssues,
    otherClaims: buckets.otherClaims,
    references: canonicalReferences(members),
    externalIds: {},
    media: [],
    localPeople: cluster.localPeople,
    retiredIds: cluster.retiredIds,
    curation: {
      status: notes.length > 0 ? 'needs-review' : 'machine-reviewed',
      notes,
    },
  };
}

function identityPairKey(left, right) {
  return [left, right].sort().join('\u0000');
}

export function unresolvedCandidateState(
  candidateDocument,
  localMap,
  keepSeparate,
  possibleSameAs = new Set(),
) {
  // Separation decisions may use a merged member outside this name block.
  const separatedCanonicalPairs = new Set();
  for (const key of keepSeparate) {
    const localIds = key.split('\u0000');
    if (localIds.length !== 2 || localIds.some((id) => !localMap.has(id))) {
      throw new Error(`Separation refers to an unknown local person: ${key}`);
    }
    separatedCanonicalPairs.add(identityPairKey(...localIds.map((id) => localMap.get(id))));
  }
  const blocks = [];
  const localPeople = new Set();
  for (const block of candidateDocument.blocks) {
    const roots = new Map();
    for (const localId of block.localPeople) {
      const canonicalId = localMap.get(localId);
      if (!roots.has(canonicalId)) roots.set(canonicalId, []);
      roots.get(canonicalId).push(localId);
    }
    if (roots.size <= 1) continue;
    const groups = [...roots.entries()];
    const reviewPairs = [];
    for (let left = 0; left < groups.length; left += 1) {
      for (let right = left + 1; right < groups.length; right += 1) {
        const [leftCanonical, leftMembers] = groups[left];
        const [rightCanonical, rightMembers] = groups[right];
        const separated = separatedCanonicalPairs.has(identityPairKey(leftCanonical, rightCanonical));
        if (separated || possibleSameAs.has(identityPairKey(leftCanonical, rightCanonical))) continue;
        reviewPairs.push([leftCanonical, rightCanonical].sort());
        for (const localId of leftMembers) localPeople.add(localId);
        for (const localId of rightMembers) localPeople.add(localId);
      }
    }
    if (reviewPairs.length === 0) continue;
    const activeCanonicalPeople = new Set(reviewPairs.flat());
    blocks.push({
      ...block,
      localPeople: block.localPeople.filter((localId) => activeCanonicalPeople.has(localMap.get(localId))),
      reviewPairs,
    });
  }
  return { blocks, localPeople };
}

export function buildResolutionWorkByChapter(unresolvedBlocks, unresolvedLocalPeople, localMap) {
  const work = new Map();
  const membersByCanonical = new Map();
  for (const [localId, canonicalId] of localMap) {
    if (!membersByCanonical.has(canonicalId)) membersByCanonical.set(canonicalId, []);
    membersByCanonical.get(canonicalId).push(localId);
  }
  for (const block of unresolvedBlocks) {
    const targetsByChapter = new Map();
    const activeCanonicalPeople = new Set(block.localPeople
      .filter(id => unresolvedLocalPeople.has(id)).map(id => localMap.get(id)));
    // Targets inherit their own canonical person's work; payload counts still describe the block.
    for (const canonicalId of activeCanonicalPeople) {
      for (const localId of membersByCanonical.get(canonicalId)) {
        const [book, chapter] = localId.split(':');
        const chapterId = `${book}:${chapter}`;
        if (!targetsByChapter.has(chapterId)) {
          targetsByChapter.set(chapterId, { localPeople: new Set(), canonicalPeople: new Set() });
        }
        const targets = targetsByChapter.get(chapterId);
        targets.localPeople.add(localId);
        targets.canonicalPeople.add(canonicalId);
      }
    }
    for (const [chapterId, targets] of targetsByChapter) {
      if (!work.has(chapterId)) {
        work.set(chapterId, {
          blockIds: new Set(),
          targetLocalPeople: new Set(),
          targetCanonicalPeople: new Set(),
          candidateLocalPeople: new Set(),
          candidateCanonicalPeople: new Set(),
          comparisons: 0,
          maxBlockLocalPeople: 0,
        });
      }
      const chapter = work.get(chapterId);
      chapter.blockIds.add(block.id);
      targets.localPeople.forEach((id) => chapter.targetLocalPeople.add(id));
      targets.canonicalPeople.forEach((id) => chapter.targetCanonicalPeople.add(id));
      block.localPeople.forEach((id) => chapter.candidateLocalPeople.add(id));
      block.reviewPairs.flat().forEach((id) => chapter.candidateCanonicalPeople.add(id));
      chapter.comparisons += block.reviewPairs.filter(([left, right]) =>
        targets.canonicalPeople.has(left) || targets.canonicalPeople.has(right)
      ).length;
      chapter.maxBlockLocalPeople = Math.max(chapter.maxBlockLocalPeople, block.localPeople.length);
    }
  }
  return Object.fromEntries([...work.entries()].sort(([left], [right]) => left.localeCompare(right))
    .map(([chapterId, chapter]) => [chapterId, {
      unresolvedBlocks: chapter.blockIds.size,
      targetLocalPeople: chapter.targetLocalPeople.size,
      targetCanonicalPeople: chapter.targetCanonicalPeople.size,
      candidateLocalPeople: chapter.candidateLocalPeople.size,
      candidateCanonicalPeople: chapter.candidateCanonicalPeople.size,
      comparisons: chapter.comparisons,
      maxBlockLocalPeople: chapter.maxBlockLocalPeople,
    }]));
}

function compileCanonicalRecordsInSourceBatches(clusters, localPeople, makeRecord) {
  const sourceOrdered = [...clusters].sort((left, right) => left.localPeople[0].localeCompare(right.localPeople[0]));
  const people = [];
  const maxBatchPeople = 1024;
  let batch = [], memberIds = [];

  // Canonical clusters can have members in several chapters. Group reads by
  // chapter across a bounded set of clusters so those lookups do not evict a
  // chapter that the next cluster needs. Preserve each cluster's member order.
  const compileBatch = () => {
    const byId = new Map(memberIds.sort().map(localId => [localId, localPeople.get(localId)]));
    for (const cluster of batch) {
      people.push(makeRecord(cluster, cluster.localPeople.map(localId => byId.get(localId))));
    }
    batch = [];
    memberIds = [];
  };
  for (const cluster of sourceOrdered) {
    if (batch.length && memberIds.length + cluster.localPeople.length > maxBatchPeople) compileBatch();
    if (cluster.localPeople.length > maxBatchPeople) {
      people.push(makeRecord(cluster, cluster.localPeople.map(localId => localPeople.get(localId))));
      continue;
    }
    batch.push(cluster);
    memberIds.push(...cluster.localPeople);
  }
  if (batch.length) compileBatch();
  return people.sort((left, right) => left.id.localeCompare(right.id));
}

function compileCanonicalRecords(clusters, localPeople, makeRecord, {
  maxRetainedMembers = 16384, maxRetainedBytes = 96 * 1024 * 1024,
} = {}) {
  const sources = clusters.flatMap(cluster => cluster.localPeople.map((id, index) => ({ id, index, cluster })));
  sources.sort((left, right) => left.id < right.id ? -1 : left.id > right.id ? 1 : 0);
  const people = [], pending = new Map(), deferred = new Set();
  let retainedMembers = 0, retainedBytes = 0, peakRetainedMembers = 0, peakRetainedBytes = 0;

  // Finish a cluster as soon as its last source member arrives. Keep a hard
  // bound on cross-chapter state while allowing local records to use one read.
  const release = (cluster, state) => {
    pending.delete(cluster);
    retainedMembers -= state.count;
    retainedBytes -= state.bytes;
  };
  for (const { id, index, cluster } of sources) {
    if (deferred.has(cluster)) continue;
    const member = localPeople.get(id);
    if (!member) throw new Error(`Missing validated canonical source member ${id}`);
    if (cluster.localPeople.length === 1) {
      people.push(makeRecord(cluster, [member]));
      continue;
    }

    const state = pending.get(cluster) ?? { members: [], count: 0, bytes: 0 };
    if (state.count + 1 === cluster.localPeople.length) {
      state.members[index] = member;
      people.push(makeRecord(cluster, state.members));
      release(cluster, state);
      continue;
    }

    const bytes = Buffer.byteLength(JSON.stringify(member));
    if (retainedMembers >= maxRetainedMembers || retainedBytes + bytes > maxRetainedBytes) {
      // Revisit this complete cluster through the existing bounded assembler.
      // No partial canonical record or prior source approval is written.
      deferred.add(cluster);
      release(cluster, state);
      continue;
    }
    state.members[index] = member;
    state.count++;
    state.bytes += bytes;
    retainedMembers++;
    retainedBytes += bytes;
    peakRetainedMembers = Math.max(peakRetainedMembers, retainedMembers);
    peakRetainedBytes = Math.max(peakRetainedBytes, retainedBytes);
    pending.set(cluster, state);
  }
  assert.equal(pending.size, 0, 'Incomplete source-ordered canonical assembly');
  assert.equal(retainedMembers, 0);
  assert.equal(retainedBytes, 0);
  for (const person of compileCanonicalRecordsInSourceBatches(deferred, localPeople, makeRecord)) people.push(person);
  assert.equal(people.length, clusters.length, 'Canonical assembly lost a record');
  people.sort((left, right) => left.id.localeCompare(right.id));
  return { people, recordAssemblyMetrics: { deferredClusters: deferred.size, peakRetainedMembers, peakRetainedBytes } };
}

export function compilePeopleCatalog(corpus, resolutionDocuments = [], curationOverrides = {}, { getDateStatus = dateAuditStatus } = {}) {
  if (!corpus.coverage || !Number.isInteger(corpus.coverage.sourceChapters) ||
      !Number.isInteger(corpus.coverage.extractedChapters) || !Array.isArray(corpus.coverage.missingChapterIds)) {
    throw new Error('People corpus is missing authoritative chapter coverage metadata');
  }
  if (corpus.coverage.extractedChapters !== corpus.chapters.length ||
      corpus.coverage.sourceChapters !== corpus.coverage.extractedChapters + corpus.coverage.missingChapterIds.length) {
    throw new Error('People corpus chapter coverage metadata is internally inconsistent');
  }
  for (const person of (corpus.identityConstraints ?? corpus.localPeople).values()) {
    for (const claim of person.claims) {
      if (!['same-person', 'different-person'].includes(claim.predicate)) continue;
      const target = claim.value?.personId ?? claim.value?.person;
      if (typeof target !== 'string' || !corpus.localPeople.has(target)) {
        throw new Error(`Cannot compile unresolved identity reference ${JSON.stringify(target)} in ${claim.id}`);
      }
    }
  }
  const resolved = resolveAcceptedPeopleClusters(corpus.identityConstraints ?? corpus.localPeople, resolutionDocuments);
  const currentPromptVersion = readJson(path.join(PEOPLE_DIR, 'config.json')).promptVersion;
  const localMap = new Map();
  for (const cluster of resolved.clusters) {
    for (const localId of cluster.localPeople) localMap.set(localId, cluster.canonicalPersonId);
  }
  const identityReviews = assessCorpusIdentityReviews(corpus, resolved.clusters);
  const unresolvedLocalPeople = identityReviews.pendingLocalPeople;
  const roleData = readJson(path.join(PEOPLE_DIR, 'curation', 'role-vocabulary.json'));
  const roleLabels = new Map(roleData.roles.map((role) => [role.id, role.label]));
  const canonicalByKnownId = new Map();
  for (const cluster of resolved.clusters) {
    canonicalByKnownId.set(cluster.canonicalPersonId, cluster.canonicalPersonId);
    for (const retiredId of cluster.retiredIds) {
      canonicalByKnownId.set(retiredId, cluster.canonicalPersonId);
    }
  }
  const resolvedCurationOverrides = {};
  const unknownOverrides = [];
  for (const [personId, override] of Object.entries(curationOverrides)) {
    const canonicalPersonId = canonicalByKnownId.get(personId);
    if (!canonicalPersonId) {
      unknownOverrides.push(personId);
      continue;
    }
    if (resolvedCurationOverrides[canonicalPersonId]) {
      throw new Error(`Multiple people curation entries resolve to ${canonicalPersonId}`);
    }
    resolvedCurationOverrides[canonicalPersonId] = override;
  }
  if (unknownOverrides.length) {
    throw new Error(`People curation contains unknown canonical IDs: ${unknownOverrides.join(', ')}`);
  }
  const unsupportedPreferredNames = preferredNameOverrideErrors(
    resolved.clusters,
    corpus,
    resolvedCurationOverrides,
  );
  if (unsupportedPreferredNames.length) {
    throw new Error(
      `People curation has ${unsupportedPreferredNames.length} unsupported preferred-name override(s):\n` +
      unsupportedPreferredNames.map((error) => `- ${error}`).join('\n'),
    );
  }
  const assemblyStartedAt = performance.now(), chapterLoadsBeforeAssembly = corpus.metrics?.chapterLoads;
  const { people, recordAssemblyMetrics } = compileCanonicalRecords(resolved.clusters, corpus.localPeople, (cluster, members) =>
    canonicalRecord(
      cluster,
      members,
      localMap,
      roleLabels,
      unresolvedLocalPeople,
      currentPromptVersion,
      resolvedCurationOverrides[cluster.canonicalPersonId] ?? null,
    )
  );
  recordAssemblyMetrics.elapsedMs = Math.round(performance.now() - assemblyStartedAt);
  if (chapterLoadsBeforeAssembly !== undefined) {
    recordAssemblyMetrics.recordChapterLoads = corpus.metrics.chapterLoads - chapterLoadsBeforeAssembly;
  }
  const peopleBySlug = new Map();
  for (const person of people) {
    const existing = peopleBySlug.get(person.slug);
    if (existing) throw new Error(`People ${existing} and ${person.id} share public slug ${person.slug}`);
    peopleBySlug.set(person.slug, person.id);
  }
  for (const person of people) {
    for (const relationship of person.familyRelationships) relationship.derivedInverse = false;
  }
  const familyEdges = buildCanonicalFamilyEdges(people);
  addInverseFamilyRelationships(people);
  attachFamilyEdgeIds(people, familyEdges);
  validateCanonicalFamilyGraph(people, familyEdges);

  const ajv = getPeopleSchemaValidator();
  const validate = ajv.getSchema(CANONICAL_SCHEMA_ID);
  const errors = [];
  for (const person of people) {
    if (!validate(person)) {
      errors.push(...formatSchemaErrors(validate.errors).map((item) => `${person.id}: ${item}`));
    }
  }
  if (errors.length > 0) throw new Error(`Canonical person validation failed:\n${errors.map((item) => `- ${item}`).join('\n')}`);

  const legacyLocalPeople = corpus.promptVersionCounts
    ? [...corpus.promptVersionCounts].reduce((sum, [version, count]) => sum + (version < currentPromptVersion ? count : 0), 0)
    : [...corpus.localPeople.values()].filter((person) => person.promptVersion < currentPromptVersion).length;
  const legacyChapters = corpus.chapters.filter(({ extraction }) =>
    extraction.run.promptVersion < currentPromptVersion
  ).length;
  const pendingTranslationRepairs = corpus.chapters.reduce((count, { extraction }) =>
    count + extraction.translationRepairs.filter((repair) => repair.status === 'proposed').length, 0);
  const missingChapterIds = [...corpus.coverage.missingChapterIds];
  const localPersonMap = Object.fromEntries([...localMap.entries()].sort((a, b) => a[0].localeCompare(b[0])));
  const stats = {
    chapters: corpus.chapters.length,
    sourceChapters: corpus.coverage.sourceChapters,
    extractedChapters: corpus.coverage.extractedChapters,
    missingChapters: missingChapterIds.length,
    dateAuditPendingChapters: missingChapterIds.length + corpus.chapters.filter(({ extraction }) =>
      getDateStatus(extraction.book, extraction.chapter).status !== 'audited').length,
    localPeople: corpus.localPeople.size,
    canonicalPeople: people.length,
    mergedLocalPeople: corpus.localPeople.size - people.length,
    legacyLocalPeople,
    legacyChapters,
    pendingTranslationRepairs,
    identityReviewPendingChapters: identityReviews.pendingChapters,
    reviewedAmbiguousPeople: identityReviews.reviewedAmbiguousPeople,
    familyEdges: familyEdges.length,
    peopleWithFamily: people.filter((person) => person.familyRelationships.length > 0).length,
  };
  const catalog = {
      schemaVersion: 1,
      generatedAt: new Date().toISOString(),
      complete: peopleCatalogIsComplete(stats),
      currentPromptVersion,
      stats,
      people,
      familyEdges,
      localPersonMap,
      identityReviewByChapter: identityReviews.work,
      missingChapterIds,
  };
  applyReviewedIdentityUncertainty(catalog, identityReviews.certificates);
  assertPeopleCatalogPublicationState(catalog);
  const validateCatalog = ajv.getSchema(CATALOG_SCHEMA_ID);
  if (!validateCatalog(catalog)) {
    throw new Error(
      `People catalog validation failed:\n${formatSchemaErrors(validateCatalog.errors).map((item) => `- ${item}`).join('\n')}`,
    );
  }
  return {
    catalog,
    recordAssemblyMetrics,
    identityReviewMetrics: { generatedPairs: 0, pendingChapters: identityReviews.pendingChapters, reviewedAmbiguousPeople: identityReviews.reviewedAmbiguousPeople },
    siteIndex: buildPeopleSiteIndex(corpus, catalog, getDateStatus),
  };
}

// Reconstruct every public fact from freshly qualified source members. The
// globally compiled mapping supplies identity and URL stability, never facts.
export function projectPeopleProduct(corpus, globalCatalog, roleLabels, overrides = {}, getDateStatus = dateAuditStatus, identityCertificates = []) {
  const globalById = new Map(globalCatalog.people.map(person => [person.id, person]));
  const localMap = new Map();
  const membersByCanonical = new Map();
  for (const [localId, member] of corpus.localPeople) {
    const id = globalCatalog.localPersonMap[localId];
    if (!id || !globalById.has(id) || !globalById.get(id).localPeople.includes(localId)) {
      throw new Error(`Scoped source member ${localId} is absent from the sealed global identity mapping`);
    }
    localMap.set(localId, id);
    if (!membersByCanonical.has(id)) membersByCanonical.set(id, []);
    membersByCanonical.get(id).push(localId);
    if (member.promptVersion !== globalCatalog.currentPromptVersion) throw new Error(`Invalid scoped prompt version for ${localId}`);
  }
  const people = [...membersByCanonical].map(([id, localPeople]) => {
    const global = globalById.get(id);
    const cluster = { canonicalPersonId: id, localPeople, retiredIds: global.retiredIds };
    const overrideEntries = [id, ...(global.retiredIds ?? [])].filter(key => overrides[key]);
    if (overrideEntries.length > 1) throw new Error(`Multiple scoped curation overrides for ${id}`);
    const override = overrideEntries.length ? structuredClone(overrides[overrideEntries[0]]) : {};
    const members = localPeople.map(localId => corpus.localPeople.get(localId));
    if (override.preferredDescription && !members.some(member => member.descriptorSuggestion === override.preferredDescription)) {
      throw new Error(`Preferred description for ${id} lacks scoped source support`);
    }
    if (override.preferredName && !members.flatMap(member => member.claims).some(claim =>
      claim.predicate === 'name' && ['en', 'zh', 'pinyin'].every(key =>
        !override.preferredName[key] || claim.value?.[key] === override.preferredName[key]))) {
      throw new Error(`Preferred name for ${id} lacks scoped source support`);
    }
    const person = canonicalRecord(cluster, members, localMap, roleLabels, new Set(),
      globalCatalog.currentPromptVersion, override);
    const inferred = reviewedInferredSourceReferences(members, corpus, id, identityCertificates);
    if (inferred.length) {
      const directKeys = new Set(person.references.map(referenceKey));
      person.references = [...person.references, ...inferred.filter(reference => !directKeys.has(referenceKey(reference)))]
        .sort(compareReferences);
    }
    if (person.references.length === 0) {
      throw new Error(`Scoped canonical person ${id} has no source mention references; repair chapter attribution before publication`);
    }
    person.slug = global.slug;
    return person;
  });
  for (const person of people) {
    for (const relationship of person.familyRelationships) {
      if (!membersByCanonical.has(relationship.value.personId)) {
        throw new Error(`Scoped family target ${relationship.value.personId} lacks scoped source support`);
      }
      relationship.derivedInverse = false;
    }
  }
  const familyEdges = buildCanonicalFamilyEdges(people);
  addInverseFamilyRelationships(people);
  attachFamilyEdgeIds(people, familyEdges);
  validateCanonicalFamilyGraph(people, familyEdges);
  const validator = getPeopleSchemaValidator().getSchema(CANONICAL_SCHEMA_ID);
  for (const person of people) {
    if (!validator(person)) throw new Error(`Scoped canonical person ${person.id}: ${formatSchemaErrors(validator.errors).join('; ')}`);
  }
  // This context deliberately does not claim global catalog completeness.
  const catalog = { schemaVersion: 1, generatedAt: globalCatalog.generatedAt, complete: false,
    currentPromptVersion: globalCatalog.currentPromptVersion, people, familyEdges,
    localPersonMap: Object.fromEntries(localMap) };
  return { catalog, siteIndex: buildPeopleSiteIndex(corpus, catalog, getDateStatus) };
}

function writeCompiledPeopleOutputs(result, options, writers = {
  catalog: writePeopleCatalog,
  siteIndex: writePeopleSiteIndex,
}) {
  if (options.requireResolved && !result.catalog.complete) {
    throw new Error(
      `People catalog is incomplete: ${result.catalog.stats.legacyLocalPeople} legacy local people and ` +
      `${result.catalog.stats.legacyChapters} legacy chapter(s), ` +
      `${result.catalog.stats.missingChapters} missing chapter(s), ` +
      `${result.catalog.stats.dateAuditPendingChapters} date-audit pending chapter(s), ` +
      `${result.catalog.stats.pendingTranslationRepairs} pending translation repair(s), and ` +
      `${result.catalog.stats.identityReviewPendingChapters} person-review pending chapter(s)`,
    );
  }
  writers.catalog(options.out, result.catalog);
  writers.siteIndex(options.siteIndexOut, result.siteIndex);
}

function selfTest() {
  const membersById = new Map(['test:001:p001','test:001:p002','test:002:p001','test:003:p001','test:003:p002']
    .map(id => [id, { localId: id, mentions: [{ id: id + ':m001' }] }]));
  const assemblyClusters = [
    { canonicalPersonId: 'cross', localPeople: ['test:003:p001', 'test:001:p001', 'test:002:p001'] },
    { canonicalPersonId: 'another', localPeople: ['test:001:p002', 'test:003:p002'] },
  ];
  const makeAssemblyRecord = (cluster, members) => ({ id: cluster.canonicalPersonId, members });
  const expectedAssembly = compileCanonicalRecordsInSourceBatches(assemblyClusters, membersById, makeAssemblyRecord);
  const streamedAssembly = compileCanonicalRecords(assemblyClusters, membersById, makeAssemblyRecord);
  assert.deepEqual(streamedAssembly.people, expectedAssembly);
  assert.equal(streamedAssembly.recordAssemblyMetrics.deferredClusters, 0);
  for (const limits of [{ maxRetainedMembers: 1 }, { maxRetainedBytes: 1 }]) {
    const boundedAssembly = compileCanonicalRecords(assemblyClusters, membersById, makeAssemblyRecord, limits);
    assert.deepEqual(boundedAssembly.people, expectedAssembly);
    assert(boundedAssembly.recordAssemblyMetrics.deferredClusters > 0);
    if (limits.maxRetainedMembers) assert.equal(boundedAssembly.recordAssemblyMetrics.peakRetainedMembers, 1);
    if (limits.maxRetainedBytes) assert.equal(boundedAssembly.recordAssemblyMetrics.peakRetainedBytes, 0);
  }

  const referenceMap = new Map([['fixture:001:p001', 'per_fixture_1']]);
  const resolvedValue = rewriteLocalPersonRefs({ relatedPersonIds: ['fixture:001:p001'], text: 'fixture:002:p001' }, referenceMap);
  if (resolvedValue.relatedPersonIds[0] !== 'per_fixture_1' || resolvedValue.text !== 'fixture:002:p001') {
    throw new Error('Nested local person references were not resolved correctly');
  }
  let rejectedMissingReference = false;
  try {
    rewriteLocalPersonRefs({ relatedPersonIds: ['fixture:002:p001'] }, referenceMap);
  } catch (error) {
    if (!error.message.includes('fixture:002:p001')) throw error;
    rejectedMissingReference = true;
  }
  if (!rejectedMissingReference) throw new Error('Unresolved local person reference was silently retained');
  const makePerson = (id, en, zh) => ({
    localId: id,
    book: 'fixture',
    chapter: id.split(':')[1],
    promptVersion: 7,
    preferredNameSuggestion: { en, zh, pinyin: en },
    historicity: 'historical',
    descriptorSuggestion: 'Official',
    identityHints: { nativePlaces: [], relatedLocalPeople: [], activeDateHints: ['AD 1'], polityHints: [] },
    claims: [
      { id: `${id}:c0001`, subject: id, predicate: 'name', value: { kind: 'personal', en, zh }, certainty: 'explicit', evidence: [`${id.split(':').slice(0, 2).join(':')}:s0001`] },
      { id: `${id}:c0002`, subject: id, predicate: 'role', value: { roleId: 'official' }, certainty: 'explicit', evidence: [`${id.split(':').slice(0, 2).join(':')}:s0001`] },
      { id: `${id}:c0003`, subject: id, predicate: 'attestation', value: { sourceDate: { text: 'first year' }, westernYear: { era: 'AD', year: 1, precision: 'year' } }, certainty: 'explicit', evidence: [`${id.split(':').slice(0, 2).join(':')}:s0001`] },
    ],
    mentions: [{
      id: `${id}:m0001`, person: id,
      unit: { id: 's0001', kind: 'paragraph-sentence', blockIndex: 0, collection: 'sentences', itemIndex: 0 },
      kind: 'personal-name', spans: { zh: [{ exact: zh }], en: [{ exact: en }] }, candidateRefs: [],
    }],
  });
  const left = makePerson('fixture:001:p001', 'Fan Ye', '范曄');
  const right = makePerson('fixture:002:p001', 'Fan Ye', '范曄');
  right.descriptorSuggestion = 'Historian and compiler of the Book of Later Han';
  const child = makePerson('fixture:003:p001', 'Fan Child', '范子');
  const emperorWu = makePerson('fixture:004:p001', 'Che', '徹');
  emperorWu.claims.push({
    id: 'fixture:004:c0004',
    subject: emperorWu.localId,
    predicate: 'name',
    value: { kind: 'personal-name', en: 'Liu Che', zh: '劉徹', pinyin: 'Liu Che' },
    certainty: 'explicit',
    evidence: ['fixture:004:s0001'],
  });
  emperorWu.claims.push({
    id: 'fixture:004:c0005',
    subject: emperorWu.localId,
    predicate: 'name',
    value: { kind: 'posthumous-name', en: 'Emperor Wu of Han', zh: '漢武帝', pinyin: 'Han Wudi' },
    certainty: 'explicit',
    evidence: ['fixture:004:s0001'],
  });
  const emperorOverride = {
    preferredName: {
      kind: 'posthumous-name',
      en: 'Emperor Wu of Han',
      zh: '漢武帝',
      pinyin: 'Hàn Wǔdì',
    },
    reason: 'Standard English name',
  };
  const curatedEmperorName = preferredName([emperorWu], emperorOverride);
  if (curatedEmperorName.en !== 'Emperor Wu of Han' || curatedEmperorName.zh !== '漢武帝') {
    throw new Error('A source-backed preferred-name override was not applied');
  }
  if (sourcePreferredNameSuggestion([emperorWu]).en !== 'Che') {
    throw new Error('An improved public identity changed an established person URL');
  }
  const unsupportedOverrides = preferredNameOverrideErrors([
    { canonicalPersonId: 'per_fixture_1', localPeople: [emperorWu.localId] },
    { canonicalPersonId: 'per_fixture_2', localPeople: [left.localId] },
  ], {
    localPeople: new Map([[emperorWu.localId, emperorWu], [left.localId, left]]),
  }, {
    per_fixture_1: { preferredName: { en: 'Unsupported Emperor Name', zh: '無' } },
    per_fixture_2: { preferredName: { en: 'Unsupported Historian Name', zh: '無' } },
  });
  if (unsupportedOverrides.length !== 2) {
    throw new Error('Preferred-name preflight did not report every unsupported override');
  }
  const caoCao1 = makePerson('fixture:009:p001', 'Cao Cao', '曹操');
  const caoCao2 = makePerson('fixture:010:p001', 'Cao Cao', '曹操');
  caoCao1.claims.push({
    id: 'fixture:009:c0004',
    subject: caoCao1.localId,
    predicate: 'name',
    value: { kind: 'posthumous-name', en: 'Emperor Wu of Wei', zh: '魏武帝', pinyin: 'Wei Wudi' },
    certainty: 'explicit',
    evidence: ['fixture:009:s0001'],
  });
  if (preferredName([caoCao1, caoCao2]).en !== 'Cao Cao') {
    throw new Error('A rarely used posthumous title displaced a commonly attested personal name');
  }
  const confucius = makePerson('fixture:005:p001', 'Confucius', '孔子');
  confucius.claims.push({
    id: 'fixture:005:c0004',
    subject: confucius.localId,
    predicate: 'name',
    value: { kind: 'personal-name', en: 'Kong Qiu', zh: '孔丘', pinyin: 'Kong Qiu' },
    certainty: 'explicit',
    evidence: ['fixture:005:s0001'],
  });
  if (preferredName([confucius]).en !== 'Confucius') {
    throw new Error('An unrelated alternate form replaced an established primary name');
  }
  left.claims.push({
    id: 'fixture:001:c0004',
    subject: left.localId,
    predicate: 'family-relationship',
    value: { relation: 'parent-of', personId: child.localId, parentage: 'biological' },
    certainty: 'explicit',
    evidence: ['fixture:001:s0001'],
  });
  const corpus = {
    chapters: ['001', '002', '003'].map((chapter) => ({
      extraction: {
        book: 'fixture',
        chapter,
        run: { promptVersion: 7 },
        mentions: [],
        translationRepairs: [],
      },
    })),
    localPeople: new Map([[left.localId, left], [right.localId, right], [child.localId, child]]),
    coverage: { sourceChapters: 3, extractedChapters: 3, missingChapterIds: [] },
  };
  const resolution = [{
    schemaVersion: 1,
    batch: 'fixture',
    decisions: [{
      decision: 'merge', localPeople: [left.localId, right.localId], basis: ['fixture'], confidence: 'high',
    }],
  }];
  for (const row of corpus.chapters) {
    const members = [...corpus.localPeople.values()].filter(person => person.chapter === row.extraction.chapter);
    row.extraction.mentions = members.flatMap(person => person.mentions.map((mention, index) => ({ ...mention,
      id: `fixture:${row.extraction.chapter}:m${String(index + 1).padStart(4, '0')}`,
      spans: Object.fromEntries(Object.entries(mention.spans).map(([language, spans]) => [language, spans.map(span => ({ ...span, occurrence: 1 }))])),
    })));
  }
  const originalResult = compilePeopleCatalog(corpus, resolution);
  const result = originalResult.catalog;
  const byChapter = new Map(corpus.chapters.map(row => [`${row.extraction.book}:${row.extraction.chapter}`, {
    ...row, localPeople: new Map([...corpus.localPeople].filter(([, person]) => person.chapter === row.extraction.chapter)),
  }]));
  const lazy = createPeopleCorpusReader(consume => {
    for (const row of byChapter.values()) consume(row);
    return { coverage: corpus.coverage };
  }, key => structuredClone(byChapter.get(key)), { cacheSize: 1 });
  const lazyResult = compilePeopleCatalog(lazy, resolution);
  for (const output of ['catalog', 'siteIndex']) {
    assert.deepEqual({ ...lazyResult[output], generatedAt: null }, { ...originalResult[output], generatedAt: null }, `On-demand ${output} differs from full corpus`);
  }
  assert.deepEqual(lazyResult.identityReviewMetrics, originalResult.identityReviewMetrics);
  const filteredCorpus = structuredClone(corpus);
  filteredCorpus.localPeople.delete(child.localId);
  let rejectedFilteredTarget = false;
  try {
    compilePeopleCatalog(filteredCorpus, resolution);
  } catch (error) {
    if (error.message !== `Cannot compile unresolved local person reference ${child.localId}`) throw error;
    rejectedFilteredTarget = true;
  }
  if (!rejectedFilteredTarget) throw new Error('Catalog retained a family claim with a filtered target');
  const identityCorpus = structuredClone(corpus);
  identityCorpus.localPeople.get(left.localId).claims.push({
    id: 'fixture:001:c0005', subject: left.localId, predicate: 'different-person',
    value: { person: child.localId }, certainty: 'explicit', evidence: ['fixture:001:s0001'],
  });
  compilePeopleCatalog(identityCorpus, resolution);
  identityCorpus.localPeople.delete(child.localId);
  let rejectedIdentityTarget = false;
  try {
    compilePeopleCatalog(identityCorpus, resolution);
  } catch (error) {
    if (!error.message.startsWith(`Cannot compile unresolved identity reference "${child.localId}"`)) throw error;
    rejectedIdentityTarget = true;
  }
  if (!rejectedIdentityTarget) throw new Error('Catalog retained an identity claim with a filtered target');
  const fan = result.people.find((person) => person.preferredName.en === 'Fan Ye');
  const compiledChild = result.people.find((person) => person.preferredName.en === 'Fan Child');
  if (result.people.length !== 2 || fan.references.length !== 2) {
    throw new Error('Canonical merge or reference aggregation failed');
  }
  if (fan.description.en !== 'Historian and compiler of the Book of Later Han') {
    throw new Error('Specific canonical description did not outrank a generic role label');
  }
  if (!compiledChild.familyRelationships.some((claim) =>
    claim.value.relation === 'child-of' && claim.value.personId === fan.id && claim.edgeId && claim.derivedInverse
  )) {
    throw new Error('Inverse canonical family relationship was not materialized');
  }
  const familyEdge = result.familyEdges[0];
  if (result.familyEdges.length !== 1 || familyEdge.relation !== 'parent-of' ||
      familyEdge.fromPersonId !== fan.id || familyEdge.toPersonId !== compiledChild.id ||
      familyEdge.assertions.length !== 1) {
    throw new Error('Canonical family graph edge was not compiled correctly');
  }
  if (!fan.familyRelationships.some((claim) => claim.edgeId === familyEdge.id && !claim.derivedInverse) ||
      !compiledChild.familyRelationships.some((claim) => claim.edgeId === familyEdge.id)) {
    throw new Error('Canonical family edge is not shared by both reciprocal adjacencies');
  }
  const resolvedHomonym = makePerson('fixture:011:p001', 'Shared Title', '同名');
  const ambiguousHomonymA = makePerson('fixture:012:p001', 'Shared Title', '同名');
  const ambiguousHomonymB = makePerson('fixture:013:p001', 'Shared Title', '同名');
  const homonymCorpus = {
    chapters: ['011', '012', '013'].map((chapter) => ({
      extraction: {
        book: 'fixture', chapter, run: { promptVersion: 7 }, mentions: [], translationRepairs: [],
      },
    })),
    localPeople: new Map([
      [resolvedHomonym.localId, resolvedHomonym],
      [ambiguousHomonymA.localId, ambiguousHomonymA],
      [ambiguousHomonymB.localId, ambiguousHomonymB],
    ]),
    coverage: { sourceChapters: 3, extractedChapters: 3, missingChapterIds: [] },
  };
  const homonymResolution = [{
    schemaVersion: 1,
    batch: 'homonym-fixture',
    authority: 'curated',
    decisions: [ambiguousHomonymA, ambiguousHomonymB].map((other) => ({
      decision: 'keep-separate',
      localPeople: [resolvedHomonym.localId, other.localId],
      basis: ['fixture'],
      confidence: 'high',
    })),
  }];
  const homonymCatalog = compilePeopleCatalog(homonymCorpus, homonymResolution).catalog;
  const resolvedPage = homonymCatalog.people.find((person) => person.localPeople.includes(resolvedHomonym.localId));
  const ambiguousPages = homonymCatalog.people.filter((person) =>
    person.localPeople.includes(ambiguousHomonymA.localId) ||
    person.localPeople.includes(ambiguousHomonymB.localId)
  );
  if ([resolvedPage, ...ambiguousPages].some(person => person.curation.status !== 'needs-review')) {
    throw new Error('Historical pair decisions incorrectly granted independent chapter-person coverage');
  }
  const homonymWork = homonymCatalog.identityReviewByChapter;
  if (['fixture:011', 'fixture:012', 'fixture:013'].some(id => homonymWork[id]?.targetCases !== 1 || homonymWork[id].heldCases !== 1) ||
      Object.hasOwn(homonymCatalog, 'resolutionWorkByChapter')) {
    throw new Error('Chapter identity work must count bounded person cases, never pair comparisons');
  }
  // The matching name block excludes this alternate-name member of the merged person.
  const alternateHomonym = makePerson('fixture:014:p001', 'Alternate Name', '別名');
  const aliasCorpus = structuredClone(homonymCorpus);
  aliasCorpus.localPeople.set(alternateHomonym.localId, alternateHomonym);
  aliasCorpus.chapters.push({extraction: {
    book: 'fixture', chapter: '014', run: {promptVersion: 7}, mentions: [], translationRepairs: [],
  }});
  aliasCorpus.coverage.sourceChapters += 1;
  aliasCorpus.coverage.extractedChapters += 1;
  const aliasResolution = [{
    schemaVersion: 1,
    batch: 'merged-alias-separation-fixture',
    decisions: [{
      decision: 'merge',
      localPeople: [resolvedHomonym.localId, alternateHomonym.localId],
      basis: ['fixture'], confidence: 'high',
    }, {
      decision: 'keep-separate',
      localPeople: [alternateHomonym.localId, ambiguousHomonymA.localId],
      basis: ['fixture'], confidence: 'high',
    }],
  }];
  const aliasCatalog = compilePeopleCatalog(aliasCorpus, aliasResolution).catalog;
  const alternateWork = aliasCatalog.identityReviewByChapter['fixture:014'];
  const sharedAliasRecord = aliasCatalog.people.find(person => person.localPeople.includes(alternateHomonym.localId));
  if (alternateWork?.targetCases !== 1 || alternateWork.heldCases !== 1 ||
      !sharedAliasRecord.localPeople.includes(resolvedHomonym.localId) || sharedAliasRecord.curation.status !== 'needs-review') {
    throw new Error('An accepted alias merge lost its chapter identity case or existing canonical members');
  }
  const reviewedAmbiguity = {
    schemaVersion: 1,
    batch: 'reviewed-ambiguity-fixture',
    decisions: [{
      decision: 'possible-same-as',
      localPeople: [ambiguousHomonymA.localId, ambiguousHomonymB.localId],
      basis: ['insufficient-source-evidence'],
      confidence: 'medium',
    }],
  };
  const reviewedHomonymCatalog = compilePeopleCatalog(
    homonymCorpus,
    [...homonymResolution, reviewedAmbiguity],
  ).catalog;
  if (reviewedHomonymCatalog.stats.identityReviewPendingChapters !== homonymCorpus.chapters.length ||
      Object.values(reviewedHomonymCatalog.identityReviewByChapter).some(row => row.status !== 'review-required')) {
    throw new Error('A historical ambiguity pair incorrectly substituted for complete chapter-person proof coverage');
  }
  if (!/^per_[0-9A-HJKMNP-TV-Z]{20}$/u.test(fan.id)) throw new Error('Stable canonical ID is invalid');
  const retiredOverrideResult = compilePeopleCatalog(corpus, resolution, {
    [fan.retiredIds[0]]: {
      preferredName: {
        kind: 'personal', en: 'Fan Ye', zh: '范曄', pinyin: 'Fàn Yè',
      },
      preferredDescription: 'Later Han historian',
      preferredSlug: 'fan-ye-stable',
      reason: 'Retired-ID fixture',
    },
  }).catalog;
  const curatedFan = retiredOverrideResult.people.find((person) => person.id === fan.id);
  if (curatedFan.preferredName.pinyin !== 'Fàn Yè' || curatedFan.description.en !== 'Later Han historian' ||
      curatedFan.slug !== 'fan-ye-stable') {
    throw new Error('Curation keyed by a retired canonical ID did not follow the surviving cluster');
  }
  if (result.complete || result.stats.dateAuditPendingChapters !== 3) throw new Error('Unaudited fixture catalog was incorrectly marked complete');
  const outputCalls = [];
  const fixtureWriters = Object.fromEntries(['catalog', 'siteIndex'].map(key =>
    [key, () => outputCalls.push(key)]));
  const outputOptions = { requireResolved: true, out: 'catalog', siteIndexOut: 'siteIndex' };
  try {
    writeCompiledPeopleOutputs({ catalog: result }, outputOptions, fixtureWriters);
    throw new Error('Incomplete required catalog unexpectedly passed');
  } catch (error) {
    if (!error.message.includes('date-audit pending chapter(s)')) throw error;
  }
  if (outputCalls.length !== 0) throw new Error('Incomplete required catalog modified output before failing');
  writeCompiledPeopleOutputs({ catalog: { ...result, complete: true } }, outputOptions, fixtureWriters);
  if (outputCalls.join(',') !== 'catalog,siteIndex') throw new Error('Complete catalog output did not use every writer');
  const incompleteCorpus = structuredClone(corpus);
  incompleteCorpus.coverage = { sourceChapters: 4, extractedChapters: 3, missingChapterIds: ['fixture:004'] };
  const incomplete = compilePeopleCatalog(incompleteCorpus, resolution).catalog;
  if (incomplete.complete || incomplete.stats.missingChapters !== 1 ||
      incomplete.missingChapterIds[0] !== 'fixture:004') {
    throw new Error('Missing chapter coverage did not keep the catalog gated');
  }
  const pendingRepairCorpus = structuredClone(corpus);
  pendingRepairCorpus.chapters[0].extraction.translationRepairs.push({ status: 'proposed' });
  const pendingRepair = compilePeopleCatalog(pendingRepairCorpus, resolution).catalog;
  if (pendingRepair.complete || pendingRepair.stats.pendingTranslationRepairs !== 1) {
    throw new Error('Pending translation repair did not keep the catalog gated');
  }
  const contradictory = structuredClone(incomplete);
  contradictory.complete = true;
  try {
    assertPeopleCatalogPublicationState(contradictory);
    throw new Error('Contradictory publication state unexpectedly passed');
  } catch (error) {
    if (!String(error.message).includes('contradicts')) throw error;
  }
  console.log('compile-people-catalog self-test: ok');
}

// Return only the compiled products. The source reader, validation indexes and
// resolution inputs must become collectible before hashing inputs and writing
// output alongside the much larger catalog and site index.
function compileCurrentPeopleCatalog() {
  const inputSeal = identityInputSeal();
  const corpus = loadValidatedPeopleCorpusOnDemand();
  console.log(JSON.stringify({ phase: 'validated-corpus-index', chapters: corpus.chapters.length, localPeople: corpus.localPeople.size, ...process.memoryUsage() }));
  const resolutions = loadValidatedResolutionDocuments(corpus.localPeople);
  const curation = readJson(path.join(PEOPLE_DIR, 'curation', 'overrides.json'));
  if (curation.schemaVersion !== 1 || !curation.people || Array.isArray(curation.people) ||
      typeof curation.people !== 'object') {
    throw new Error('People curation overrides must contain schemaVersion 1 and a people object');
  }
  for (const [personId, override] of Object.entries(curation.people)) {
    const name = override?.preferredName;
    const description = override?.preferredDescription;
    const preferredSlug = override?.preferredSlug;
    const keys = Object.keys(override ?? {});
    const validName = !name || (typeof name.kind === 'string' &&
      [name.en, name.zh, name.pinyin].some((value) => typeof value === 'string' && value.trim()));
    const validDescription = description === undefined ||
      (typeof description === 'string' && description.trim() && description.length <= 200);
    const validSlug = preferredSlug === undefined ||
      (typeof preferredSlug === 'string' && /^[a-z0-9]+(?:-[a-z0-9]+)*$/u.test(preferredSlug));
    if (!/^per_[0-9A-HJKMNP-TV-Z]{20}$/u.test(personId) ||
        (!name && description === undefined && preferredSlug === undefined) ||
        !validName || !validDescription || !validSlug ||
        keys.some((key) => !['preferredName', 'preferredDescription', 'preferredSlug', 'reason'].includes(key)) ||
        typeof override.reason !== 'string' || !override.reason.trim()) {
      throw new Error(`Invalid people curation override for ${personId}`);
    }
  }
  const result = compilePeopleCatalog(corpus, resolutions, curation.people);
  console.log(JSON.stringify({ phase: 'compiled-catalog', chapterLoads: corpus.metrics.chapterLoads, ...result.recordAssemblyMetrics, ...process.memoryUsage() }));
  return { result, inputSeal };
}

function main() {
  const options = parseArgs(process.argv.slice(2));
  if (options.selfTest) return selfTest();
  assertRemotePeopleGeneration('Corpus catalog and site-index generation');
  const { result, inputSeal } = compileCurrentPeopleCatalog();
  if (identityInputSeal() !== inputSeal) throw new Error('Identity inputs changed during compilation; refusing publication');
  console.log(JSON.stringify({ phase: 'rechecked-catalog-inputs', ...process.memoryUsage() }));
  writeCompiledPeopleOutputs(result, options);
  console.log(JSON.stringify({ phase: 'wrote-catalog-outputs', ...process.memoryUsage() }));
  writeJsonAtomic(`${options.out}.identity-seal.json`, {
    schemaVersion: 2, kind: 'people-accepted-identity-seal', inputs: inputSeal,
    catalog: peopleDigest(result.catalog), siteIndex: peopleDigest(result.siteIndex),
    identityReviews: peopleDigest(result.catalog.identityReviewByChapter),
  });
  console.log(
    `people catalog: ${result.catalog.stats.canonicalPeople} canonical from ` +
    `${result.catalog.stats.localPeople} local people; ${result.catalog.stats.identityReviewPendingChapters} ` +
    `person-review pending chapter(s); ${result.catalog.stats.familyEdges} family edge(s) -> ` +
    `${path.relative(REPO_ROOT, options.out)}`,
  );
}

if (isMain) {
  try {
    main();
  } catch (error) {
    console.error(error instanceof Error ? error.stack : error);
    process.exit(1);
  }
}
