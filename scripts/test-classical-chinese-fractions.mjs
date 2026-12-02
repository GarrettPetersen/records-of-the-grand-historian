import assert from 'node:assert/strict';
import test from 'node:test';
import { screenChineseFractions } from './check-classical-chinese-fractions.mjs';

test('identifies inverted or garbled astronomical ratios in both fields', () => {
  const rows = [
    ['土星最高一十一又一百零四萬二千六百分之三十五萬二千六百日天半徑；', '1,042,626/352,606', '352600/1042600'],
    ['木星最高六又一百九十二萬九千四百八十分之一百三十萬五千九百日天半徑；', '1,929,408/1,305,590', '1305900/1929480'],
    ['火星最高二又六百三十萬二千七百五十分之五百五十五萬二千二百五十日天半徑；', '6,302,705/5,552,250', '5552250/6302750'],
  ];
  const result = screenChineseFractions(rows.map(([zh, ratio], i) =>
    ({ id: String(i), zh, literal: `At highest: ${ratio}.`, en: `Apogee: ${ratio}.` })));
  assert.equal(result.comparedFields, 6);
  assert.deepEqual(result.findings.map(row => row.expected), rows.flatMap(([, , expected]) => [expected, expected]));
});

test('accepts equivalent ratios and skips styles or pairings outside the bounded comparison', () => {
  assert.deepEqual(screenChineseFractions([
    { id: 's0001', zh: '百分之五十', literal: '1/2', en: '0.5' },
    { id: 's0002', zh: '三分之一與三分之二', literal: '1/3', en: 'one third and two thirds' },
    { id: 's0003', zh: '三分之一', literal: '1/3 or 2/3', en: 'one third' },
    { id: 's0004', zh: '一億二萬分之一', literal: '1/20,000', en: '0.5/3' },
    { id: 's0005', zh: '三分之一', literal: '1.5/3', en: 'one third' },
  ]), { comparedFields: 1, findings: [] });
});
