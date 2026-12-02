import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

function sha256(bytes) {
  return 'sha256:' + createHash('sha256').update(bytes).digest('hex');
}

function parseObject(text, label) {
  let value;
  try {
    value = JSON.parse(text);
  } catch (cause) {
    throw new Error(label + ': expected valid JSON', { cause });
  }
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error(label + ': expected a JSON object');
  }
  return value;
}

export function readCapturedPeopleReview(rawResult, receipt) {
  if (receipt?.schemaVersion !== 1 || receipt.status !== 'finished') {
    throw new Error('Expected a finished version 1 provider receipt');
  }
  if (rawResult.length !== receipt.rawResultBytes || sha256(rawResult) !== receipt.rawResultSha256) {
    throw new Error('Provider result bytes do not match the capture receipt');
  }

  const provider = parseObject(new TextDecoder('utf-8', { fatal: true }).decode(rawResult), 'Provider result');
  if (typeof provider.response !== 'string' || sha256(provider.response) !== receipt.exactFinalResponseSha256) {
    throw new Error('Provider final response does not match the capture receipt');
  }

  const response = provider.response.trim();
  let body = response;
  if (response.startsWith('```')) {
    const fenced = /^`{3}json[ \t]*\r?\n([\s\S]*?)\r?\n`{3}$/u.exec(response);
    if (!fenced) throw new Error('Reviewer response: expected a single JSON fence with no surrounding prose');
    body = fenced[1];
  }
  return parseObject(body, 'Reviewer response');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const [resultFile, receiptFile, ...extra] = process.argv.slice(2);
    if (!resultFile || !receiptFile || extra.length) {
      throw new Error('Usage: node scripts/check-people-review-return.mjs PROVIDER_RESULT PROVIDER_RECEIPT');
    }
    const receipt = parseObject(readFileSync(receiptFile, 'utf8'), 'Capture receipt');
    const review = readCapturedPeopleReview(readFileSync(resultFile), receipt);
    process.stdout.write(JSON.stringify(review, null, 2) + '\n');
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
