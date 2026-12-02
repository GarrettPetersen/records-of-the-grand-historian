import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { ESLint } from 'eslint';
import { readCapturedPeopleReview } from './check-people-review-return.mjs';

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

function reviewCapture(response) {
  const result = Buffer.from(JSON.stringify({ response }));
  const digest = bytes => 'sha256:' + createHash('sha256').update(bytes).digest('hex');
  return {
    result,
    receipt: {
      schemaVersion: 1,
      status: 'finished',
      rawResultBytes: result.length,
      rawResultSha256: digest(result),
      exactFinalResponseSha256: digest(typeof response === 'string' ? response : JSON.stringify(response)),
    },
  };
}

test('captures bare JSON and the fenced form returned in the Qingshigao 026 replay', () => {
  const expected = { reports: [{ scope: 'hanshu/091' }, { scope: 'shiji/084' }], evidenceRequests: [] };
  const json = JSON.stringify(expected, null, 2);
  const fence = '`'.repeat(3);
  for (const response of [json, fence + 'json\n' + json + '\n' + fence + '\n',
    ' \r\n' + fence + 'json\r\n' + json.replaceAll('\n', '\r\n') + '\r\n' + fence + ' \t\r\n']) {
    const { result, receipt } = reviewCapture(response);
    const original = Buffer.from(result);
    assert.deepEqual(readCapturedPeopleReview(result, receipt), expected);
    assert.deepEqual(result, original);
  }
});

test('rejects malformed, ambiguous and non-object reviewer responses', () => {
  const fence = '`'.repeat(3);
  const fenced = fence + 'json\n{}\n' + fence;
  for (const response of ['{', '[]', 'null', fenced + '\n' + fenced, fenced + '\nDone',
    'Findings\n' + fenced, fence + 'text\n{}\n' + fence, fence + 'json\n{}']) {
    const { result, receipt } = reviewCapture(response);
    assert.throws(() => readCapturedPeopleReview(result, receipt), /Reviewer response/);
  }
});

test('checks the provider envelope and final response digests before parsing the review', () => {
  const { result, receipt } = reviewCapture('{');
  const changed = Buffer.from(result);
  changed[0] = 0x20;
  assert.throws(() => readCapturedPeopleReview(changed, receipt), /result bytes/);
  assert.throws(() => readCapturedPeopleReview(result, { ...receipt, rawResultBytes: 0 }), /result bytes/);
  assert.throws(() => readCapturedPeopleReview(result, { ...receipt, exactFinalResponseSha256: receipt.rawResultSha256 }), /final response/);
  assert.throws(() => readCapturedPeopleReview(result, { ...receipt, status: 'running' }), /finished/);
  assert.throws(() => readCapturedPeopleReview(result, { ...receipt, schemaVersion: 2 }), /version 1/);
  const invalid = reviewCapture({ reports: [] });
  assert.throws(() => readCapturedPeopleReview(invalid.result, invalid.receipt), /final response/);
});
