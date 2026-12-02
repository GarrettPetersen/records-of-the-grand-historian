#!/usr/bin/env node
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { load } from 'cheerio';
import { loadQualifiedPeopleChapterContributions, loadQualifiedPeopleScope } from './lib/people-qualified-scope.mjs';
import { chapterIdentityInputs, IDENTITY_UNCERTAINTY_NOTE } from './lib/people-chapter-identity.mjs';
import { DATA_DIR, contentUnits, readJson } from './lib/people-content.mjs';
import { chapterPeopleContext, chapterPeopleLinkUnitIds, indexNestedNameLinks, nestedPersonLinksForUnit, renderUnitWithPeople } from './lib/people-site.mjs';
import { renderEbookGlossaryShard, ebookPersonAnchor } from './lib/ebook-people-render.mjs';
import { planEbookContentDocuments } from './lib/ebook-content-layout.mjs';
import { peopleDigest } from './lib/people-identity-seal.mjs';
import { readChapterWebsiteProof } from './lib/people-release-web-proof.mjs';

// A chapter contribution checks real qualified facts through the shared ebook
// renderer. It grants no whole-book/product certificate and packages no ebook.
const options = {};
const usage = 'Usage: --book BOOK --chapter NNN --out NEW_DIRECTORY [--website-root BUILT_WEBSITE_DIRECTORY], or --batch SCOPE_JSON --out NEW_DIRECTORY [--website-root BUILT_WEBSITE_DIRECTORY]';
for (let i = 2; i < process.argv.length; i += 2) {
  const key = process.argv[i].slice(2);
  assert(['book', 'chapter', 'out', 'website-root', 'batch'].includes(key) && process.argv[i].startsWith('--') && process.argv[i + 1] && !Object.hasOwn(options, key), usage);
  options[key] = process.argv[i + 1];
}
const { book, chapter, out, batch } = options;
const validScope = scope => scope && typeof scope.book === 'string' && typeof scope.chapter === 'string' &&
  /^[a-z0-9_-]+$/u.test(scope.book) && /^\d{3}$/u.test(scope.chapter);
assert(out && !fs.existsSync(out), 'Explicit new output directory required');

function verifyChapter({ book, chapter, inputs, out }, qualified) {
  const { catalog, siteIndex, gateEvidence, identityCertificates } = qualified;
  assert(catalog.people.length > 0 && gateEvidence.length === 1 && identityCertificates.length === 1, 'Real nonempty qualified chapter required');
  const context = { ...qualified, active: true, preview: false, peopleById: new Map(catalog.people.map(person => [person.id, person])),
    nestedNameLinks: indexNestedNameLinks(catalog.people) };
  const chapterContext = chapterPeopleContext(context, book, chapter);
  assert(chapterContext, 'Qualified chapter context required');
  const linkUnits = chapterPeopleLinkUnitIds(chapterContext);
  assert(linkUnits.size > 0, 'Qualified chapter mentions required');
  const data = readJson(path.join(DATA_DIR, book, `${chapter}.json`));
  const file = 'glossary-001.xhtml';
  const state = { book, people: catalog.people, chapterIds: new Set([chapter]),
    familyPeopleById: context.peopleById, fileByPersonId: new Map(catalog.people.map(person => [person.id, file])),
    certificate: { kind: 'qualified-chapter-contribution-only' } };
  const layout = planEbookContentDocuments([{ chapter, data }], { hasAbout: false, peopleActive: true, peopleShards: 1 });
  const glossary = renderEbookGlossaryShard({ number: 1, people: catalog.people }, state,
    new Map([[chapter, data.meta.title?.en || `Chapter ${Number(chapter)}`]]), layout, new Map([[chapter, data]]));
  const $ = load(glossary, { xmlMode: true });
  assert.equal($('.glossary-entry').length, catalog.people.length, 'Every qualified person needs an ebook entry');
  for (const person of catalog.people) {
    const entry = $(`[id="${ebookPersonAnchor(person.id)}"]`);
    assert.equal(entry.length, 1, `Missing or duplicate ebook person ${person.id}`);
    assert(person.references.every(reference => reference.book === book && reference.chapter === chapter), 'External facts leaked into contribution');
    if (person.curation.notes.includes(IDENTITY_UNCERTAINTY_NOTE)) assert(entry.text().includes(IDENTITY_UNCERTAINTY_NOTE), 'Missing reviewed identity uncertainty');
  }
  let bilingualMentionLinks = 0;
  const rendered = [];
  const nestedNameTargets = [];
  const units = new Map(contentUnits(data).map(unit => [unit.id, unit]));
  for (const unitId of linkUnits) {
    const unit = units.get(unitId);
    assert(unit, `Missing linked ebook source unit ${chapter}:${unitId}`);
    const mentions = chapterContext.mentionsByUnit.get(unitId) ?? [];
    for (const language of ['zh', 'en']) {
      const html = renderUnitWithPeople({ unitId, text: unit[language], language,
        chineseWordSpans: false, chapterContext, hrefForPerson: ({ personId }) => `${file}#${ebookPersonAnchor(personId)}` });
      const document = load(html);
      for (const mention of mentions) if (mention.spans[language]?.length) {
        assert(document(`a[href="${file}#${ebookPersonAnchor(mention.personId)}"]`).length > 0, `Missing ${language} ebook mention ${mention.mentionId}`);
        bilingualMentionLinks++;
      }
      for (const { personId } of nestedPersonLinksForUnit(chapterContext, unitId, language)) {
        assert.equal(document(`a[data-nested-person-id="${personId}"][href="${file}#${ebookPersonAnchor(personId)}"]`).length, 1,
          `Missing ${language} embedded ebook mention ${personId}`);
        nestedNameTargets.push({ personId, unitId, language });
        bilingualMentionLinks++;
      }
      rendered.push({ unitId, language, html });
    }
  }
  assert.equal(peopleDigest(chapterIdentityInputs(book, chapter)), peopleDigest(inputs), 'Chapter inputs changed during contribution verification');
  const receipt = { schemaVersion: 1, scope: { book, chapter }, inputs, qualifiedGateEvidence: gateEvidence,
    identity: qualified.identity, identityInputs: qualified.inputs, people: catalog.people.length,
    personTargets: catalog.people.map(person => ({ id: person.id, slug: person.slug, name: person.preferredName, retiredIds: person.retiredIds, uncertain: person.curation.notes.includes(IDENTITY_UNCERTAINTY_NOTE) })),
    mentionTargets: chapterContext.record.mentions.map(mention => ({ personId: mention.personId, unitId: mention.unit.id, languages: ['zh', 'en'].filter(language => mention.spans[language]?.length) })),
    ...(nestedNameTargets.length ? { nestedNameTargets } : {}),
    reviewedCases: identityCertificates[0].retained.length, reviewedAmbiguousCases: identityCertificates[0].ambiguity.length,
    bilingualMentionLinks, ebookContribution: { verified: true, glossaryFingerprint: peopleDigest(glossary), mentionFingerprint: peopleDigest(rendered), wholeBookCertified: false },
    dataQualified: true, livePublished: false, checkedAt: new Date().toISOString() };
  if (options['website-root']) {
    receipt.websiteContribution = readChapterWebsiteProof({ outputRoot: options['website-root'],
      identityInputs: receipt.identityInputs, gateEvidence: gateEvidence[0], personTargets: receipt.personTargets });
  }
  fs.mkdirSync(out, { recursive: false });
  fs.writeFileSync(path.join(out, file), glossary, { flag: 'wx' });
  fs.writeFileSync(path.join(out, 'bilingual-mentions.json'), JSON.stringify(rendered) + '\n', { flag: 'wx' });
  fs.writeFileSync(path.join(out, 'qualification-and-contribution.json'), JSON.stringify(receipt, null, 2) + '\n', { flag: 'wx' });
  return receipt;
}

if (batch) {
  assert(!book && !chapter, usage);
  const scopes = readJson(batch);
  assert(Array.isArray(scopes) && scopes.length && scopes.every(scope => validScope(scope) && Object.keys(scope).length === 2),
    'Batch must contain a nonempty array of explicit { book, chapter } scopes');
  const scopeKey = ({ book, chapter }) => `${book}-${chapter}`;
  assert.equal(new Set(scopes.map(scopeKey)).size, scopes.length, 'Duplicate batch chapter scope');
  const prepared = new Map(), failures = new Map();
  for (const scope of scopes) {
    try { prepared.set(scope, chapterIdentityInputs(scope.book, scope.chapter)); }
    catch (error) { failures.set(scope, error); }
  }
  const results = prepared.size ? loadQualifiedPeopleChapterContributions([...prepared.keys()]) : [];
  fs.mkdirSync(out, { recursive: false });
  for (const { scope, qualified, error: qualificationError } of results) {
    try {
      if (qualificationError) throw qualificationError;
      const receipt = verifyChapter({ ...scope, inputs: prepared.get(scope), out: path.join(out, scopeKey(scope)) }, qualified);
      console.log(JSON.stringify({ scope, people: receipt.people, dataQualified: receipt.dataQualified, ebookContribution: receipt.ebookContribution }));
    } catch (error) { failures.set(scope, error); }
  }
  for (const [scope, error] of failures) {
    const detail = { scope, name: error.name, message: error.message };
    fs.writeFileSync(path.join(out, `${scopeKey(scope)}.failure.json`), JSON.stringify(detail) + '\n', { flag: 'wx' });
    console.error(JSON.stringify(detail));
  }
  if (failures.size) process.exitCode = 1;
} else {
  const scope = { book, chapter };
  assert(validScope(scope), usage);
  const inputs = chapterIdentityInputs(book, chapter);
  const receipt = verifyChapter({ ...scope, inputs, out }, loadQualifiedPeopleScope([scope], { ebookBook: book }));
  console.log(JSON.stringify(receipt));
}
