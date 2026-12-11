import path from 'node:path';
import {PEOPLE_DIR, readJson} from './people-content.mjs';
import {peopleDigest} from './people-identity-seal.mjs';
import {projectPeopleProduct} from '../compile-people-catalog.mjs';
import {dateAuditStatus} from './people-date-audit.mjs';

export function applyEbookPreferredNames(corpus, catalog, overrides, book, policy) {
  if (policy?.schemaVersion !== 1 || !Array.isArray(policy.names) ||
      !/^[a-z0-9_-]+$/u.test(book) ||
      [...corpus.localPeople.values()].some(person => person.book !== book)) {
    throw new Error('Invalid ebook preferred-name policy or product scope');
  }
  const result = { ...overrides };
  const seen = new Map();
  for (const entry of policy.names) {
    if (!entry || typeof entry !== 'object') throw new Error('Invalid ebook preferred-name entry');
    const { book: entryBook, personId, overrideId = personId, localId, unit, name, chapterOnly = false, preferredDescription } = entry;
    const key = entryBook + ':' + personId;
    if (!/^[a-z0-9_-]+$/u.test(entryBook) || !/^per_[A-Z0-9]+$/u.test(personId) || !/^per_[A-Z0-9]+$/u.test(overrideId) ||
        typeof localId !== 'string' || !localId.startsWith(entryBook + ':') ||
        !/^\d{3}:p\d{3,}$/u.test(localId.slice(entryBook.length + 1)) ||
        !/^s\d+$/u.test(unit) || typeof chapterOnly !== 'boolean' ||
        (preferredDescription !== undefined && (typeof preferredDescription !== 'string' || !preferredDescription.trim())) ||
        (name === undefined && preferredDescription === undefined) ||
        (name !== undefined && (!name || ['kind', 'en', 'zh'].some(field => !name[field]) ||
          Object.entries(name).some(([field, value]) =>
            !['kind', 'en', 'zh', 'pinyin'].includes(field) || typeof value !== 'string' || !value.trim())))) {
      throw new Error(`Invalid or duplicate ebook preferred name: ${key}`);
    }
    const chapterScope = chapterOnly ? localId.split(':')[1] : null;
    const previousScopes = seen.get(key) ?? new Set();
    if (previousScopes.has(null) || previousScopes.has(chapterScope) ||
        (chapterScope === null && previousScopes.size > 0)) {
      throw new Error(`Invalid or duplicate ebook preferred name: ${key}`);
    }
    previousScopes.add(chapterScope);
    seen.set(key, previousScopes);
    if (entryBook !== book || !corpus.localPeople.has(localId)) continue;
    const person = corpus.localPeople.get(localId);
    if (chapterOnly && [...corpus.localPeople.values()].some(member => member.chapter !== person.chapter)) continue;
    const source = localId.slice(0, localId.lastIndexOf(':')) + ':' + unit;
    const binding = overrideId === personId || catalog.people?.find(row => row.id === personId)?.retiredIds?.includes(overrideId);
    if (catalog.localPersonMap[localId] !== personId || !binding) {
      throw new Error(`Ebook preferred name lacks its exact current source claim: ${key}`);
    }
    const override = overrides[overrideId];
    const witnesses = person.claims.filter(claim => claim.subject === localId && claim.evidence.includes(source));
    if (name !== undefined && (!override?.preferredName ||
        !witnesses.some(claim => claim.predicate === 'name' && peopleDigest(claim.value) === peopleDigest(name)))) {
      throw new Error(`Ebook preferred name lacks its exact current source claim: ${key}`);
    }
    if (preferredDescription !== undefined &&
        (!override?.preferredDescription || person.descriptorSuggestion !== preferredDescription || !witnesses.length)) {
      throw new Error(`Ebook preferred description lacks its exact current source support: ${key}`);
    }
    result[overrideId] = { ...override };
    if (name !== undefined) result[overrideId].preferredName = name;
    if (preferredDescription !== undefined) result[overrideId].preferredDescription = preferredDescription;
  }
  return result;
}

// Website, ebook qualification and bounded host preflights must use the same
// required curation. Missing inputs are errors, never an uncurated projection.
export function loadPeopleProductInputs(peopleDirectory = PEOPLE_DIR) {
  const rolesFile = path.join(peopleDirectory, 'curation/role-vocabulary.json');
  const overridesFile = path.join(peopleDirectory, 'curation/overrides.json');
  const roles = readJson(rolesFile), overrides = readJson(overridesFile);
  if (!Array.isArray(roles.roles) || !overrides.people || typeof overrides.people !== 'object' || Array.isArray(overrides.people)) {
    throw new Error('Invalid required people product curation inputs');
  }
  const roleLabels = new Map();
  for (const role of roles.roles) {
    if (typeof role.id !== 'string' || typeof role.label !== 'string' || roleLabels.has(role.id)) throw new Error('Invalid or duplicate product role');
    roleLabels.set(role.id, role.label);
  }
  return {roleLabels, overrides: overrides.people,
    evidence: {rolesFile, overridesFile, roles: peopleDigest(roles), overrides: peopleDigest(overrides)}};
}

export function projectQualifiedPeopleProduct(corpus, catalog, certificates, {peopleDirectory = PEOPLE_DIR, getDateStatus = dateAuditStatus, ebookBook = null} = {}) {
  const inputs = loadPeopleProductInputs(peopleDirectory);
  const policy = ebookBook === null ? null : readJson(path.resolve(peopleDirectory, '..', '..', 'ebooks', 'people-preferred-names.json'));
  const overrides = ebookBook === null ? inputs.overrides :
    applyEbookPreferredNames(corpus, catalog, inputs.overrides, ebookBook, policy);
  const projected = projectPeopleProduct(corpus, catalog, inputs.roleLabels, overrides, getDateStatus, certificates);
  return {...projected, productInputs: {
    ...inputs.evidence,
    ...(ebookBook === null ? {} : { ebookPreferredNames: peopleDigest(policy) })
  }};
}
