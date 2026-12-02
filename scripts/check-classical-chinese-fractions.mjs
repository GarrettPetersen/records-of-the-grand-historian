import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseChineseNumber } from './weishu116-translate-s1601.mjs';
import { contentUnits, readJson } from './lib/people-content.mjs';

// Compare only units with one explicit Chinese fraction and one Arabic ratio
// in the field. Other styles require a source-based editorial check.
const CHINESE_FRACTION = /(?<![零〇一二三四五六七八九十百千萬億亿万兩两廿卅卌])([零〇一二三四五六七八九十百千萬]+)分之([零〇一二三四五六七八九十百千萬]+)(?![零〇一二三四五六七八九十百千萬億亿万兩两廿卅卌])/gu;
const ARABIC_RATIO = /(?<![\d,.])([0-9]+(?:,[0-9]{3})*)\s*\/\s*([0-9]+(?:,[0-9]{3})*)(?![\d,]|\.\d)/gu;
const arabic = value => BigInt(value.replaceAll(',', ''));

function classicalInteger(value) {
  if (!/[十百千萬]/u.test(value) && value.length > 1) return null;
  if ([...value].filter(character => character === '萬').length > 1) return null;
  const number = parseChineseNumber(value);
  return Number.isSafeInteger(number) ? BigInt(number) : null;
}

export function screenChineseFractions(units) {
  let comparedFields = 0;
  const findings = [];
  for (const unit of units) {
    const matches = [...unit.zh.matchAll(CHINESE_FRACTION)];
    if (matches.length !== 1) continue;
    const [sourceFraction, denominatorText, numeratorText] = matches[0];
    const expectedNumerator = classicalInteger(numeratorText);
    const expectedDenominator = classicalInteger(denominatorText);
    if (expectedNumerator === null || !expectedDenominator) continue;
    for (const [field, content] of [['literal', unit.literal], ['idiomatic', unit.en]]) {
      const ratios = [...(content ?? '').matchAll(ARABIC_RATIO)];
      if (ratios.length !== 1) continue;
      const [englishFraction, numeratorText, denominatorText] = ratios[0];
      const numerator = arabic(numeratorText), denominator = arabic(denominatorText);
      comparedFields++;
      if (denominator && expectedNumerator * denominator === numerator * expectedDenominator) continue;
      findings.push({ unit: unit.id, field, sourceFraction, englishFraction,
        expected: `${expectedNumerator}/${expectedDenominator}` });
    }
  }
  return { comparedFields, findings };
}

function main(files) {
  if (!files.length) throw new Error('Usage: node scripts/check-classical-chinese-fractions.mjs CHAPTER_JSON [...]');
  const results = files.map(file => ({ file, ...screenChineseFractions(contentUnits(readJson(file))) }));
  console.log(JSON.stringify(results, null, 2));
  return results.some(result => result.findings.length) ? 1 : 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = main(process.argv.slice(2));
}
