#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { fileURLToPath } from 'node:url';
import { exactSpanAt, PEOPLE_DIR, readJson, REPO_ROOT, sha256 } from './lib/people-content.mjs';
import { buildDateAuditPacket } from './lib/people-date-audit.mjs';

const normalizeDateWording = text => text.normalize('NFKC').replace(/[\p{P}\p{Z}\s]/gu, '');

function inspectDateWording(packet, report, units) {
  const reviewed = new Map(report.itemChecks.map(check => [check.id, check]));
  const normalizedUnits = new Map([...units].map(([id, text]) => [id, normalizeDateWording(text)]));
  const findings = [];
  let checks = 0;
  for (const item of packet.items) {
    const text = item.value?.sourceDate?.text;
    const check = reviewed.get(item.id);
    if (typeof text !== 'string' || check?.verdict !== 'supported') continue;
    const wording = normalizeDateWording(text);
    if (!wording) continue;
    checks++;
    for (const citation of check.evidence) {
      if (!citation.quote || !units.get(citation.unit)?.includes(citation.quote)) {
        throw new Error('Unknown or empty source quotation in ' + check.id);
      }
    }
    if (check.evidence.some(citation => normalizeDateWording(citation.quote).includes(wording))) continue;
    const citedUnits = [...new Set(check.evidence.map(citation => citation.unit))];
    const matchingCitedUnits = citedUnits.filter(unit => normalizedUnits.get(unit)?.includes(wording));
    const matchingExtractionUnits = item.evidence.filter(unit => normalizedUnits.get(unit)?.includes(wording));
    const chapterMatches = [...normalizedUnits].filter(([, text]) => text.includes(wording)).map(([id]) => id);
    findings.push({ check: item.id, person: item.personId, predicate: item.predicate, sourceDate: text,
      citedUnits, matchingCitedUnits, matchingExtractionUnits, matchingChapterUnits: chapterMatches.slice(0, 8),
      chapterMatchCount: chapterMatches.length });
  }
  return { checks, findings };
}

export function inspectPeopleDateWitnesses(packet, extraction, report) {
  if (report.book !== packet.book || report.chapter !== packet.chapter ||
      extraction.book !== packet.book || extraction.chapter !== packet.chapter ||
      report.sourceHash !== packet.sourceHash || report.extractionHash !== packet.extractionHash ||
      sha256(JSON.stringify(packet.units)) !== packet.sourceHash ||
      sha256(JSON.stringify(extraction)) !== packet.extractionHash) {
    throw new Error('Expected an extraction and a date report bound to this exact date packet.');
  }
  const units = new Map(packet.units.map(unit => [unit.id, unit.zh]));
  const names = new Map(packet.people.map(person => [person.id, person.names[1]]));
  const spansByUnit = new Map();
  for (const [person, kind, language, exact, locations] of extraction.surfaces ?? []) {
    if (language !== 'zh') continue;
    for (const [unit, occurrences] of locations) {
      if (!spansByUnit.has(unit)) spansByUnit.set(unit, []);
      for (const occurrence of occurrences) {
        const span = exactSpanAt(units.get(unit), exact, occurrence);
        spansByUnit.get(unit).push({ ...span, person, kind });
      }
    }
  }
  const hintedPeople = new Map(packet.items
    .filter(item => item.predicate === 'active-date-hints' && item.value.length)
    .map(item => [item.id, item.personId]));
  const supportsSubjectInspection = extraction.schemaVersion === 2;
  const checks = supportsSubjectInspection ? [
    ...report.personChecks.map(check => [check, check.id]),
    ...report.itemChecks.filter(check => hintedPeople.has(check.id))
      .map(check => [check, hintedPeople.get(check.id)]),
  ].filter(([check]) => check.verdict === 'supported') : [];
  const findings = [];
  const sharedHintQuotes = new Map();
  for (const [check, person] of checks) {
    let namesOwner = false;
    const otherPeople = new Map();
    for (const { unit, quote } of check.evidence) {
      const text = units.get(unit);
      if (!quote || !text?.includes(quote)) throw new Error('Unknown or empty source quotation in ' + check.id);
      for (let offset = text.indexOf(quote); offset !== -1; offset = text.indexOf(quote, offset + 1)) {
        const start = [...text.slice(0, offset)].length;
        const end = start + [...quote].length;
        for (const span of spansByUnit.get(unit) ?? []) {
          if (span.startCodePoint < start || span.endCodePoint > end) continue;
          if (span.person === person) {
            namesOwner = true;
          } else if (span.kind === 'personal-name' && span.exact === names.get(span.person)) {
            otherPeople.set(unit + '/' + span.person, { unit, person: span.person, name: span.exact });
          }
        }
      }
    }
    if (!namesOwner && otherPeople.size) {
      findings.push({ check: check.id, person, name: names.get(person) ?? null, otherPeople: [...otherPeople.values()] });
    }
    if (!namesOwner && hintedPeople.has(check.id)) {
      const citations = new Set(check.evidence.map(({ unit, quote }) => JSON.stringify([unit, quote])));
      if (citations.size !== 1) continue;
      const [key] = citations;
      if (!sharedHintQuotes.has(key)) sharedHintQuotes.set(key, new Set());
      sharedHintQuotes.get(key).add(person);
    }
  }
  const sharedHintWitnesses = [...sharedHintQuotes].filter(([, owners]) => owners.size >= 3)
    .map(([key, owners]) => {
      const [unit, quote] = JSON.parse(key);
      return { unit, quote, owners: [...owners] };
    });
  return { supportsSubjectInspection, checks: checks.length, findings, sharedHintWitnesses,
    dateWording: inspectDateWording(packet, report, units) };
}

function screenChangedDateReports(base) {
  if (!/^[0-9a-f]{40}$/u.test(base) || /^0+$/u.test(base)) throw new Error('An exact base commit is required');
  const files = execFileSync('git', ['diff', '--name-only', '-z', '--no-renames', '--diff-filter=AM',
    base, 'HEAD', '--', 'data/people/date-audits'], { cwd: REPO_ROOT, encoding: 'utf8' }).split('\0');
  let screened = 0;
  for (const file of files) {
    const scope = /^data\/people\/date-audits\/([a-z0-9_-]+)\/(\d{3})\.json$/u.exec(file);
    if (!scope) continue;
    const [, book, chapter] = scope;
    const report = readJson(join(REPO_ROOT, file));
    if (report.status !== 'audited') continue;
    const extraction = readJson(join(PEOPLE_DIR, 'extractions', book, chapter + '.json'));
    const packet = buildDateAuditPacket(book, chapter, { extraction });
    const result = inspectPeopleDateWitnesses(packet, extraction, report);
    screened++;
    const total = result.findings.length + result.sharedHintWitnesses.length + result.dateWording.findings.length;
    if (total === 0) continue;
    console.log(`::warning file=${file}::${total} chronology witness findings for editorial inspection. See this step's JSON output.`);
    console.log(JSON.stringify({ book, chapter, ...result }, null, 2));
  }
  console.log(`Screened ${screened} changed chronology approvals for source-witness findings.`);
}

function main(args) {
  const { values } = parseArgs({ args, options: {
    base: { type: 'string' }, packet: { type: 'string' }, extraction: { type: 'string' }, report: { type: 'string' },
  } });
  if (values.base && !values.packet && !values.extraction && !values.report) return screenChangedDateReports(values.base);
  if (values.base || !values.packet || !values.extraction || !values.report) {
    throw new Error('Usage: --packet PATH --extraction PATH --report PATH, or --base COMMIT');
  }
  const read = file => JSON.parse(readFileSync(file, 'utf8'));
  const result = inspectPeopleDateWitnesses(read(values.packet), read(values.extraction), read(values.report));
  console.log(JSON.stringify(result, null, 2));
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2));
}
