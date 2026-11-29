import assert from 'node:assert/strict';
import test from 'node:test';
import { load } from 'cheerio';
import { hasPersonLinks } from './lib/people-html-link-detection.mjs';
import { nestedChapterLinkErrors, reviewedSourceBacklinkErrors } from './verify-people-site.mjs';
const cases = [
  '', '<p>無名。 A normal unannotated chapter.</p>',
  '<a href="/people/name.html">No person attribute</a>',
  '<a data-person-id="per_example">Person</a>',
  '<A DATA-PERSON-ID = per_example>Person',
  `<a class="person-link"
DaTa-PeRsOn-Id="id">Person</a>`,
  '<a data-person-id>Person</a>',
  '<!-- <a data-person-id="id">comment</a> -->',
  `<script>const s = '<a data-person-id="id">text</a>';</script>`,
  '<p>&lt;a data-person-id="id"&gt;escaped text&lt;/a&gt;</p>',
  '<span data-person-id="id">Not an anchor</span>',
  '<a title="data-person-id">Attribute text</a>',
  '<a data-person-id-suffix="id">Different attribute</a>',
  '<a data&#45;person-id="id">Attribute names do not decode entities</a>',
  '<svg><foreignObject><A DATA-PERSON-ID="id">Nested anchor</A></foreignObject></svg>',
  '<template><a data-person-id="id">Template content</a></template>',
  '<p>' + '史'.repeat(100000) + '</p><a DATA-PERSON-ID="id">Late anchor</a>',
  '<sup><a data-nested-person-id="per_example">Person</a></sup>',
  '<!-- <a data-nested-person-id="per_example">Comment</a> -->',
];
test('person-link detection preserves the actual DOM predicate across HTML syntax and content', () => {
  for (const html of cases) assert.equal(hasPersonLinks(html), load(html)('a[data-person-id], a[data-nested-person-id]').length > 0, html.slice(0,120));
});
test('invalid chapter data fails loudly rather than being treated as absence', () => {
  for (const value of [null, undefined, 0, {}, []]) assert.throws(() => hasPersonLinks(value), TypeError);
});

test('reviewed source backlinks cannot be replaced with fact citations or a link to another chapter', () => {
  const person = { slug: 'li-qianhui', references: [{
    book: 'jiuwudaishi', chapter: '066', unitId: 's0019', reviewedCaseId: 'reviewed', mentionRefs: [], languages: ['zh', 'en'],
  }] };
  const previous = '<a class="person-reference-en" href="../jiuwudaishi/062.html#en-s0139">Old reference</a>' +
    '<a href="../jiuwudaishi/066.html#en-s0019">Fact citation</a>';
  assert.equal(reviewedSourceBacklinkErrors(previous, person).length, 2);
  const updated = previous + ['en', 'zh'].map(language =>
    `<a class="person-reference-${language}" href="../jiuwudaishi/066.html#${language}-s0019">Passage</a>`).join('');
  assert.deepEqual(reviewedSourceBacklinkErrors(updated, person), []);
});

test('a nested chapter link must have the qualified target in each exact language anchor', () => {
  const chapter = { book: 'jiuwudaishi', chapter: '066', mentions: [] };
  const target = { personId: 'per_li', slug: 'li-qianhui', names: { en: 'Li Qianhui', zh: '李虔徽' } };
  const index = new Map([['s0019', new Map([[target.personId, target]])]]);
  const link = language => `<sup class="person-nested-link"><a data-nested-person-id="per_li" ` +
    `href="../people/li-qianhui.html">${target.names[language]}</a></sup>`;
  const en = `<span id="en-s0019">${link('en')}</span>`;
  const zh = `<span id="zh-s0019">${link('zh')}</span>`;
  assert.deepEqual(nestedChapterLinkErrors(load(en + zh), chapter, index), []);
  assert.match(nestedChapterLinkErrors(load(en), chapter, index)[0], /omits nested name link zh-s0019/u);
  assert.match(nestedChapterLinkErrors(load(en + zh.replace('li-qianhui.html', 'wrong.html')), chapter, index)[0], /invalid.*zh-s0019/u);
  assert.match(nestedChapterLinkErrors(load(en + zh + zh), chapter, index)[0], /duplicate.*zh-s0019/u);
  assert.match(nestedChapterLinkErrors(load(en), chapter, undefined)[0], /unexpected.*en-s0019/u);
});
