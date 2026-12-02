import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { buildPeopleExtractionPacket } from './build-people-extraction-packet.mjs';
import { loadProperNounMatcher } from './lib/people-candidates.mjs';
import { DATA_DIR, codePoints, extractionPath, readJson } from './lib/people-content.mjs';
import { validateCompactPeopleExtraction, validatePeopleExtraction } from './validate-people-extraction.mjs';

const languages = ['zh', 'en'];
const personalKinds = new Set(['personal-name', 'courtesy-name', 'childhood-name', 'religious-name', 'style-name']);
const word = /[\p{L}\p{M}\p{N}]/u;
const placeSuffix = /^\s+(?:county|commandery|prefecture|province|district)\b/iu;
const key = (language, exact) => `${language}\0${exact}`;
const intersects = (span, candidate) => span.startCodePoint < candidate.endCodePoint && span.endCodePoint > candidate.startCodePoint;

function occurrences(text, exact, language) {
  const result = [];
  const haystack = codePoints(text);
  const needle = codePoints(exact);
  let occurrence = 0;
  for (let start = 0; start <= haystack.length - needle.length; start++) {
    if (!needle.every((char, index) => haystack[start + index] === char)) continue;
    const end = start + needle.length;
    const index = occurrence++;
    if (language === 'en' && (word.test(haystack[start - 1] ?? '') || word.test(haystack[end] ?? ''))) continue;
    result.push({ exact, occurrence: index, startCodePoint: start, endCodePoint: end });
  }
  return result;
}

// Use reviewed source spans as retrieval evidence. A returned hit still needs
// contextual review, especially for a one-character name or another homonym.
export function screenBilingualNameLinks(units, mentions) {
  const names = new Map();
  const byUnit = new Map();
  const owners = new Map();
  for (const mention of mentions) {
    if (!byUnit.has(mention.unit.id)) byUnit.set(mention.unit.id, { zh: [], en: [] });
    for (const language of languages) for (const span of mention.spans[language]) {
      byUnit.get(mention.unit.id)[language].push({ ...span, person: mention.person });
      if (!personalKinds.has(mention.kind)) continue;
      if (!names.has(mention.person)) names.set(mention.person, { zh: new Map(), en: new Map() });
      const personNames = names.get(mention.person)[language];
      personNames.set(span.exact, null);
      const given = language === 'en' && mention.kind === 'personal-name' && span.exact.match(/\s+([\p{Lu}][\p{L}\p{M}]{2,})$/u)?.[1];
      if (given && !personNames.has(given)) personNames.set(given, span.exact);
    }
  }
  for (const [person, forms] of names) for (const language of languages) for (const exact of forms[language].keys()) {
    const alias = key(language, exact);
    if (!owners.has(alias)) owners.set(alias, new Set());
    owners.get(alias).add(person);
  }
  const results = [];
  for (const unit of units) {
    const spans = byUnit.get(unit.id);
    if (!spans) continue;
    for (const language of languages) {
      const opposite = spans[language === 'zh' ? 'en' : 'zh'];
      const anchored = new Set(opposite.map(span => span.person));
      const found = [];
      for (const person of anchored) {
        for (const [exact, fullName] of names.get(person)?.[language] ?? []) {
          if (owners.get(key(language, exact)).size !== 1) continue;
          if (fullName && !spans[language].some(span => span.person === person && span.exact === fullName)) continue;
          for (const candidate of occurrences(unit[language], exact, language)) {
            if (!spans[language].some(span => intersects(span, candidate))) found.push({ ...candidate, person });
          }
        }
      }
      const selected = [];
      found.sort((a, b) => (b.endCodePoint - b.startCodePoint) - (a.endCodePoint - a.startCodePoint) || a.startCodePoint - b.startCodePoint || a.person.localeCompare(b.person));
      for (const candidate of found) {
        if (!selected.some(span => intersects(span, candidate) && span.person === candidate.person)) selected.push(candidate);
      }
      results.push(...selected.map(candidate => ({ unit: unit.id, language, ...candidate })));
    }
  }
  return results;
}

export function screenNonPersonLinks(units, mentions, claims = []) {
  const byUnit = new Map();
  const chineseNamesByPerson = new Map();
  const officesByUnit = new Map();
  for (const claim of claims) {
    const label = claim.value?.label;
    if (claim.predicate !== 'office' || claim.certainty !== 'explicit' ||
        typeof label?.zh !== 'string' || !label.zh || typeof label.en !== 'string' || !label.en) continue;
    for (const evidence of claim.evidence) {
      const id = evidence.split(':').at(-1);
      if (!officesByUnit.has(id)) officesByUnit.set(id, []);
      officesByUnit.get(id).push({ person: claim.subject.split(':').at(-1), label });
    }
  }
  for (const mention of mentions) {
    const personal = personalKinds.has(mention.kind);
    if (!personal && !['title-reference', 'kinship-reference'].includes(mention.kind)) continue;
    const unitId = mention.unit.id;
    if (!byUnit.has(unitId)) byUnit.set(unitId, []);
    if (personal && mention.spans.zh.length) {
      if (!chineseNamesByPerson.has(mention.person)) chineseNamesByPerson.set(mention.person, new Set());
      for (const span of mention.spans.zh) chineseNamesByPerson.get(mention.person).add(span.exact);
    }
    for (const language of languages) for (const span of mention.spans[language]) {
      byUnit.get(unitId).push({ person: mention.person, kind: mention.kind, language, ...span });
    }
  }
  const findings = [];
  for (const unit of units) {
    const spans = byUnit.get(unit.id);
    if (!spans?.length) continue;
    const english = codePoints(unit.en);
    const chinese = codePoints(unit.zh);
    for (const { person, label } of officesByUnit.get(unit.id) ?? []) {
      const truncated = languages.map(language => {
        const full = occurrences(unit[language], label[language], language);
        if (full.length !== 1) return null;
        const [office] = full;
        return spans.find(span => span.language === language && span.kind === 'title-reference' && span.person.split(':').at(-1) === person &&
          span.exact !== office.exact && span.startCodePoint >= office.startCodePoint && span.endCodePoint <= office.endCodePoint);
      });
      const [zh, en] = truncated;
      if (zh && en) findings.push({ unit: unit.id, ...en, context: 'truncated-bilingual-office', suggestedExact: label.en,
        pairedChinese: { ...zh, suggestedExact: label.zh } });
    }
    for (const span of spans.filter(span => span.language === 'zh' && personalKinds.has(span.kind))) {
      const name = span.exact.match(/^([\p{Script=Han}]+)[風风]$/u)?.[1];
      if (name && chinese[span.startCodePoint - 1] === '有' && chineseNamesByPerson.get(span.person)?.has(name) &&
          /\b(?:manner|style)\b/iu.test(unit.en) && spans.some(ref => ref.language === 'en' && ref.kind === 'kinship-reference' && ref.person === span.person)) {
        findings.push({ unit: unit.id, ...span, context: 'bilingual-name-with-manner-suffix', suggestedExact: name });
      }
    }
    for (const span of spans.filter(span => span.language === 'en' && span.kind !== 'kinship-reference')) {
      if (placeSuffix.test(english.slice(span.endCodePoint).join(''))) {
        findings.push({ unit: unit.id, ...span, context: 'english-place-suffix' });
        continue;
      }
      if (span.kind !== 'title-reference') continue;
      const samePerson = spans.filter(other => other.person === span.person);
      const englishNames = samePerson.filter(name => name.language === 'en' && personalKinds.has(name.kind) && name.endCodePoint < span.startCodePoint);
      const chineseNames = samePerson.filter(name => name.language === 'zh' && personalKinds.has(name.kind));
      const between = (text, name, target) => text.slice(name.endCodePoint, target.startCodePoint).join('');
      const ofPhrase = englishNames.some(name => /^\s+of\s+$/iu.test(between(english, name, span)));
      const recommended = englishNames.some(name => /\brecommended\b[^,;.!?]*$/iu.test(english.slice(0, name.startCodePoint).join('')) &&
        /^\s+(?:of\s+[\p{L}\p{M}\s'-]+\s+)?as\s+$/iu.test(between(english, name, span)));
      for (const label of samePerson.filter(other => other.language === 'zh' && other.kind === 'title-reference')) {
        if (ofPhrase && chineseNames.some(name => label.endCodePoint === name.startCodePoint)) {
          findings.push({ unit: unit.id, ...span, context: 'bilingual-origin-qualifier', pairedChinese: label });
        }
        if (recommended && chineseNames.some(name => name.endCodePoint <= label.startCodePoint &&
          /[舉薦][^，。；、：]*$/u.test(chinese.slice(0, name.startCodePoint).join('')) && between(chinese, name, label) === '為')) {
          findings.push({ unit: unit.id, ...span, context: 'bilingual-recommendation-category', pairedChinese: label });
        }
      }
    }
  }
  return findings;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { values: { book, chapter, source, extraction } } = parseArgs({ options: {
    book: { type: 'string' }, chapter: { type: 'string' }, source: { type: 'string' }, extraction: { type: 'string' },
  } });
  if (!/^[a-z0-9_-]+$/u.test(book ?? '') || !/^\d{3}$/u.test(chapter ?? '') || Boolean(source) !== Boolean(extraction)) {
    throw new Error('Usage: screen-people-bilingual-name-links.mjs --book BOOK --chapter NNN [--source FILE --extraction FILE]');
  }
  const raw = readJson(extraction ?? extractionPath(book, chapter));
  const chapterData = readJson(source ?? path.join(DATA_DIR, book, `${chapter}.json`));
  const packet = buildPeopleExtractionPacket(book, chapter, { chapterData, properNounMatcher: loadProperNounMatcher() });
  const validate = raw.schemaVersion === 2 ? validateCompactPeopleExtraction : validatePeopleExtraction;
  const { normalized } = validate(raw, packet, { strictAliasDispositions: true });
  console.log(JSON.stringify({ scope: `${book}/${chapter}`, unitsChecked: packet.units.length,
    requiresSourceReview: true, findings: screenBilingualNameLinks(packet.units, normalized.mentions),
    suspectExistingLinks: screenNonPersonLinks(packet.units, normalized.mentions, normalized.claims) }, null, 2));
}
