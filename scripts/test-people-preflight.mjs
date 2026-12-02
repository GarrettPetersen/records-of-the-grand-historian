import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { ESLint } from 'eslint';

const lint = new ESLint({
  cwd: fileURLToPath(new URL('..', import.meta.url)),
  overrideConfigFile: true,
  allowInlineConfig: false,
  errorOnUnmatchedPattern: false,
  overrideConfig: {
    rules: {
      'no-use-before-define': ['error', { functions: false }],
      'no-unreachable': 'error',
      'no-dupe-keys': 'error',
    },
  },
});

test('rejects the Jinshu 056 preflight reference to a shadowing const before initialization', async () => {
  const source = `
    for (const [book, chapter, expected] of cases) {
      assert.equal(cert.retained.length, expected);
      const expected = restoredMentions(book, chapter);
      verifyMentions(expected);
    }
  `;
  const [broken] = await lint.lintText(source, { filePath: '.github/people-preflight/regression.mjs' });
  assert.deepEqual(broken.messages.map(({ ruleId, line }) => [ruleId, line]), [['no-use-before-define', 3]]);

  const fixed = source.replace('chapter, expected]', 'chapter, expectedCases]')
    .replace('retained.length, expected)', 'retained.length, expectedCases)');
  const [corrected] = await lint.lintText(fixed, { filePath: '.github/people-preflight/regression.mjs' });
  assert.deepEqual(corrected.messages, []);
});

test('hosted people preflight scripts pass static checks', async () => {
  const results = await lint.lintFiles('.github/people-preflight/**/*.mjs');
  const formatter = await lint.loadFormatter('stylish');
  const diagnostics = await formatter.format(results);
  assert.equal(results.reduce((sum, result) => sum + result.errorCount, 0), 0, diagnostics);
});
