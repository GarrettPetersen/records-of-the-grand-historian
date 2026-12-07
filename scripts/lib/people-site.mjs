import fs from 'node:fs';
import assert from 'node:assert/strict';
import { loadCertifiedPeopleSite } from './people-certified-site.mjs';
import path from 'node:path';
import { exactSpanAt, PEOPLE_DIR } from './people-content.mjs';

const CATALOG_PATH = path.join(PEOPLE_DIR, 'generated', 'catalog.json');
const SITE_INDEX_PATH = path.join(PEOPLE_DIR, 'generated', 'site-index.json');

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/gu, '&amp;')
    .replace(/</gu, '&lt;')
    .replace(/>/gu, '&gt;')
    .replace(/"/gu, '&quot;')
    .replace(/'/gu, '&#039;');
}

function previewEnabled() {
  return process.env.PEOPLE_SITE_PREVIEW === '1';
}

export function indexNestedNameLinks(people) {
  const links = new Map();
  for (const person of people) {
    for (const reference of person.references) {
      if (!reference.nestedName) continue;
      const { zh, en } = reference.nestedName;
      if (!reference.reviewedCaseId || !reference.kinds.includes('inferred-kinship') || reference.mentionRefs.length ||
          typeof zh !== 'string' || !zh.trim() || (en != null && (typeof en !== 'string' || !en.trim()))) {
        throw new Error(`Invalid reviewed nested name reference for ${person.id}`);
      }
      const chapterId = `${reference.book}:${reference.chapter}`;
      if (!links.has(chapterId)) links.set(chapterId, new Map());
      const units = links.get(chapterId);
      if (!units.has(reference.unitId)) units.set(reference.unitId, new Map());
      const targets = units.get(reference.unitId);
      if (targets.has(person.id)) throw new Error(`Duplicate nested name reference for ${person.id} in ${chapterId}:${reference.unitId}`);
      targets.set(person.id, { personId: person.id, slug: person.slug, names: reference.nestedName });
    }
  }
  return links;
}

export function loadPeopleSiteContext({ allowMissing = true, allowPreview = previewEnabled(), trackRenderingInputs = false } = {}) {
  const missing = [CATALOG_PATH, SITE_INDEX_PATH].filter((file) => !fs.existsSync(file));
  if (missing.length > 0) {
    if (!allowMissing) throw new Error(`Missing generated people data: ${missing.join(', ')}`);
    return { active: false, preview: false, reason: 'generated-data-missing' };
  }

  // A stored global complete flag is never current publication authority.
  // Both normal and diagnostic contexts qualify the current sealed source scope.
  const context = loadCertifiedPeopleSite({ trackRenderingInputs });
  context.nestedNameLinks = indexNestedNameLinks(context.catalog.people);
  if (!allowPreview) return context;
  return {
    ...context,
    preview: true,
    publication: { ...context.publication, mode: 'diagnostic-preview',
      publishedChapters: 0, publishedPeople: 0, publishedNonemptyChapters: 0 },
  };
}

export function chapterPeopleContext(siteContext, book, chapter) {
  if (!siteContext?.active) return null;
  const chapterId = `${book}:${String(chapter).padStart(3, '0')}`;
  const record = siteContext.siteIndex.chapters[chapterId];
  if (!record) return null;
  const mentionsByUnit = new Map();
  for (const mention of record.mentions) {
    if (!mentionsByUnit.has(mention.unit.id)) mentionsByUnit.set(mention.unit.id, []);
    mentionsByUnit.get(mention.unit.id).push(mention);
  }
  return { chapterId, record, mentionsByUnit, nestedNamesByUnit: siteContext.nestedNameLinks?.get(chapterId) };
}

function linkedRanges(text, mentions, language) {
  const ranges = [];
  const seen = new Set();
  for (const mention of mentions ?? []) {
    for (const span of mention.spans?.[language] ?? []) {
      const located = exactSpanAt(text, span.exact, span.occurrence);
      const key = `${located.startCodePoint}:${located.endCodePoint}:${mention.personId}`;
      if (seen.has(key)) continue;
      seen.add(key);
      ranges.push({
        ...located,
        personId: mention.personId,
        slug: mention.slug,
        mentionId: mention.mentionId,
      });
    }
  }
  ranges.sort((left, right) =>
    left.startCodePoint - right.startCodePoint || left.endCodePoint - right.endCodePoint ||
    left.personId.localeCompare(right.personId)
  );
  for (let index = 1; index < ranges.length; index += 1) {
    if (ranges[index].startCodePoint < ranges[index - 1].endCodePoint) {
      throw new Error(
        `Overlapping rendered person spans ${ranges[index - 1].mentionId} and ${ranges[index].mentionId}`,
      );
    }
  }
  return ranges;
}

function chineseWords(value) {
  return Array.from(value).filter((char) => char.trim()).map((char) =>
    `<span class="word" data-char="${escapeHtml(char)}">${escapeHtml(char)}</span>`
  ).join('');
}

export function renderPersonLinkedText({
  text,
  mentions = [],
  language,
  hrefPrefix = '../people/',
  hrefForPerson = null,
  chineseWordSpans = language === 'zh',
}) {
  if (!['zh', 'en'].includes(language)) throw new Error(`Unsupported people-link language ${language}`);
  const source = String(text ?? '');
  const ranges = linkedRanges(source, mentions, language);
  const points = Array.from(source);
  const renderFragment = chineseWordSpans ? chineseWords : escapeHtml;
  let cursor = 0;
  let html = '';
  for (const range of ranges) {
    html += renderFragment(points.slice(cursor, range.startCodePoint).join(''));
    const linkedText = renderFragment(points.slice(range.startCodePoint, range.endCodePoint).join(''));
    const href = hrefForPerson ? hrefForPerson(range) : `${hrefPrefix}${range.slug}.html`;
    if (!href) throw new Error(`No person-link target for ${range.personId}`);
    html += `<a class="person-link" href="${escapeHtml(href)}" ` +
      `data-person-id="${escapeHtml(range.personId)}">${linkedText}</a>`;
    cursor = range.endCodePoint;
  }
  html += renderFragment(points.slice(cursor).join(''));
  return html;
}

export function chapterPeopleLinkUnitIds(chapterContext) {
  return new Set([...chapterContext.mentionsByUnit.keys(), ...(chapterContext.nestedNamesByUnit?.keys() ?? [])]);
}

export function nestedPersonLinksForUnit(chapterContext, unitId, language) {
  const targets = chapterContext?.nestedNamesByUnit?.get(unitId);
  if (!targets) return [];
  const mentions = chapterContext.mentionsByUnit.get(unitId) ?? [];
  return [...targets.values()].filter(target => target.names[language] &&
    !mentions.some(mention => mention.personId === target.personId && mention.spans[language]?.length));
}

export function renderUnitWithPeople({
  unitId,
  text,
  language,
  chapterContext,
  hrefPrefix = '../people/',
  hrefForPerson = null,
  chineseWordSpans = language === 'zh',
}) {
  const mentions = chapterContext?.mentionsByUnit.get(unitId) ?? [];
  const linked = renderPersonLinkedText({ text, mentions, language, hrefPrefix, hrefForPerson, chineseWordSpans });
  const adjacentLinks = [];
  for (const target of nestedPersonLinksForUnit(chapterContext, unitId, language)) {
    const name = target.names[language];
    if (!String(text).includes(name)) {
      throw new Error(`Reviewed nested name ${target.personId} is absent from ${language}-${unitId}`);
    }
    const href = hrefForPerson ? hrefForPerson(target) : `${hrefPrefix}${target.slug}.html`;
    if (!href) throw new Error(`No person-link target for ${target.personId}`);
    adjacentLinks.push(`<sup class="person-nested-link"><a class="person-link" href="${escapeHtml(href)}" ` +
      `data-nested-person-id="${escapeHtml(target.personId)}">${escapeHtml(name)}</a></sup>`);
  }
  return adjacentLinks.length ? `${linked} ${adjacentLinks.join(' ')}` : linked;
}

export function peopleSentenceAnchor(language, unitId) {
  if (!['zh', 'en'].includes(language)) throw new Error(`Unsupported sentence-anchor language ${language}`);
  return `${language}-${unitId}`;
}

export function peopleSiteSelfTest() {
  const mentions = [{
    mentionId: 'fixture:001:m0001',
    personId: 'per_0123456789ABCDEFGHJK',
    slug: 'fan-ye-01234567',
    spans: {
      zh: [{ exact: '范曄', occurrence: 0 }],
      en: [{ exact: 'Fan Ye', occurrence: 1 }],
    },
  }];
  const en = renderPersonLinkedText({
    text: 'Fan Ye met Fan Ye.',
    mentions,
    language: 'en',
  });
  if (!en.includes('met <a class="person-link"') || en.startsWith('<a')) {
    throw new Error('English occurrence-aware person linking failed');
  }
  const zh = renderPersonLinkedText({ text: '范曄至。', mentions, language: 'zh' });
  if (!zh.includes('<a class="person-link"') || !zh.includes('<span class="word"')) {
    throw new Error('Chinese person linking did not preserve word spans');
  }
  const overlap = structuredClone(mentions);
  overlap.push({
    ...structuredClone(mentions[0]),
    mentionId: 'fixture:001:m0002',
    personId: 'per_1123456789ABCDEFGHJK',
    slug: 'fan-11234567',
    spans: { zh: [], en: [{ exact: 'Ye', occurrence: 1 }] },
  });
  try {
    renderPersonLinkedText({ text: 'Fan Ye met Fan Ye.', mentions: overlap, language: 'en' });
    throw new Error('Overlapping people spans unexpectedly rendered');
  } catch (error) {
    if (!String(error.message).includes('Overlapping rendered person spans')) throw error;
  }
  const relative = 'per_1123456789ABCDEFGHJK';
  const chapter = { book: 'fixture', chapter: '001', mentions };
  mentions[0].unit = { id: 's0001' };
  const related = {
    id: relative,
    slug: 'fan-relative-11234567',
    references: [{
      book: chapter.book, chapter: chapter.chapter, unitId: 's0001', kinds: ['inferred-kinship'],
      reviewedCaseId: 'reviewed-case', mentionRefs: [], nestedName: { en: 'Li Qing', zh: '李清' },
    }],
  };
  const fixture = {
    active: true,
    siteIndex: { chapters: { 'fixture:001': chapter, 'fixture:002': { mentions: [] } } },
    nestedNameLinks: indexNestedNameLinks([related]),
  };
  const chapterContext = chapterPeopleContext(fixture, 'fixture', 1);
  const rendered = renderUnitWithPeople({ unitId: 's0001', text: 'Fan Ye met Fan Ye and Li Qing.', language: 'en', chapterContext });
  assert.match(rendered, /data-person-id="per_0123456789ABCDEFGHJK">Fan Ye<\/a> and Li Qing\. <sup class="person-nested-link">/u);
  assert.match(rendered, /data-nested-person-id="per_1123456789ABCDEFGHJK">Li Qing<\/a><\/sup>/u);
  const renderedChinese = renderUnitWithPeople({ unitId: 's0001', text: '范曄見李清。', language: 'zh', chapterContext });
  assert.match(renderedChinese, /data-nested-person-id="per_1123456789ABCDEFGHJK">李清<\/a><\/sup>/u);
  const otherChapter = chapterPeopleContext(fixture, 'fixture', 2);
  assert.equal(renderUnitWithPeople({ unitId: 's0001', text: 'Fan Ye', language: 'en', chapterContext: otherChapter }), 'Fan Ye');
  assert.throws(() => renderUnitWithPeople({ unitId: 's0001', text: '范曄至。', language: 'zh', chapterContext }), /Reviewed nested name .* is absent/u);
  const unreviewed = structuredClone(related);
  delete unreviewed.references[0].reviewedCaseId;
  assert.throws(() => indexNestedNameLinks([unreviewed]), /Invalid reviewed nested name reference/u);
  console.log('people-site self-test: ok');
}
