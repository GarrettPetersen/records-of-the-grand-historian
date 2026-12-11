#!/usr/bin/env node
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { isAbsolute, resolve, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

async function main() {
  const { values: args } = parseArgs({
    options: {
      job: { type: 'string' },
      from: { type: 'string' },
      count: { type: 'string', default: '32' },
      baseline: { type: 'string' },
      claim: { type: 'string', multiple: true },
      help: { type: 'boolean' },
    },
  });
  if (args.help) {
    console.log('Usage: node scripts/audit-people-owner-window.mjs --job JOB_DIR [--from UNIT_ID] [--count 1-32] [--baseline SAVED_EXTRACTION] [--claim c0179 ...]');
    console.log('Read-only diagnostic. Run after saving a window and before marking coverage. Use the full native gate for approval.');
    return;
  }
  const count = Number(args.count);
  if (!args.job || !Number.isInteger(count) || count < 1 || count > 32) {
    throw new Error('Expected --job and a window of 1 through 32 units');
  }
  const claimIds = [...new Set(args.claim ?? [])];
  if (claimIds.length > 16 || claimIds.some((id) => !/^c\d{4,}$/u.test(id))) {
    throw new Error('Use up to 16 native claim IDs such as c0179');
  }
  const dir = resolve(args.job);
  const read = (name) => readFileSync(join(dir, name + '.json'));
  const jobBytes = read('job');
  const sourceBytes = read('source');
  const extractionBytes = read('extraction');
  const job = JSON.parse(jobBytes);
  const extraction = JSON.parse(extractionBytes);
  if (!isAbsolute(job.nativeRoot ?? '') || !job.nativeSeals?.length) {
    throw new Error('The chapter job has no pinned native runtime');
  }
  for (const { file, sha256 } of job.nativeSeals) {
    const actual = 'sha256:' + createHash('sha256').update(readFileSync(join(job.nativeRoot, file))).digest('hex');
    if (actual !== sha256) throw new Error('Pinned native runtime changed: ' + file);
  }
  const nativeImport = (file) => import(pathToFileURL(resolve(job.nativeRoot, 'scripts', file)).href);
  const [
    { buildPeopleExtractionPacket }, { loadProperNounMatcher }, { compactInputErrors, expandPeopleExtraction },
    { exactSpanAt }, { validateClaimVocabulary },
  ] =
    await Promise.all([
      nativeImport('build-people-extraction-packet.mjs'),
      nativeImport('lib/people-candidates.mjs'),
      nativeImport('lib/people-compact.mjs'),
      nativeImport('lib/people-content.mjs'),
      nativeImport('validate-people-extraction.mjs'),
    ]);
  const packet = buildPeopleExtractionPacket(job.book, job.chapter, {
    chapterData: JSON.parse(sourceBytes),
    properNounMatcher: loadProperNounMatcher(),
  });
  const start = args.from === undefined ? 0 : packet.units.findIndex((unit) => unit.id === args.from);
  if (start < 0) throw new Error('Unknown source unit ' + args.from);
  const window = packet.units.slice(start, start + count);
  const units = new Map(window.map((unit) => [unit.id, unit]));
  const reports = new Map(window.map((unit) => [unit.id, {
    id: unit.id,
    invalidOccurrences: [],
    overlappingOccurrences: [],
    unaccountedCandidates: [],
    disposesExactMention: [],
    invalidAttestations: [],
    removedStructuredClaims: [],
  }]));
  const spansByUnit = new Map(window.map((unit) => [unit.id, []]));
  for (const [index, [person, kind, language, exact, locations]] of extraction.surfaces.entries()) {
    for (const [id, occurrences] of locations) {
      const unit = units.get(id);
      if (!unit) continue;
      for (const occurrence of occurrences) {
        const mention = { pointer: '/surfaces/' + index, person, kind, language, exact, occurrence };
        let span;
        try {
          span = exactSpanAt(unit[language] ?? '', exact, occurrence);
        } catch {
          reports.get(id).invalidOccurrences.push(mention);
          continue;
        }
        const located = { ...mention, start: span.startCodePoint, end: span.endCodePoint };
        const prior = spansByUnit.get(id);
        for (const other of prior) {
          if (other.language === language && located.start < other.end && other.start < located.end) {
            reports.get(id).overlappingOccurrences.push([other, located]);
          }
        }
        prior.push(located);
      }
    }
  }
  const dispositions = new Map();
  for (const [index, [disposition, reason, entries]] of extraction.candidateDispositions.entries()) {
    for (const [id] of entries) {
      dispositions.set(job.book + ':' + job.chapter + ':' + id, {
        disposition, reason, pointer: '/candidateDispositions/' + index,
      });
    }
  }
  for (const candidate of packet.preflight.candidates) {
    const report = reports.get(candidate.unit);
    if (!report) continue;
    const matching = spansByUnit.get(candidate.unit).filter((mention) =>
      mention.language === candidate.language && mention.start <= candidate.startCodePoint &&
      mention.end >= candidate.endCodePoint);
    const disposition = dispositions.get(candidate.id);
    const evidence = { id: candidate.id, language: candidate.language, exact: candidate.exact, occurrence: candidate.occurrence };
    if (!disposition && matching.length !== 1) {
      report.unaccountedCandidates.push({ ...evidence, matchingMentions: matching.length });
    }
    if (disposition?.disposition === 'not-person' && disposition.reason === 'not-a-name') {
      const exactMention = matching.find((mention) =>
        mention.start === candidate.startCodePoint && mention.end === candidate.endCodePoint);
      if (exactMention) report.disposesExactMention.push({ ...evidence, disposition, mention: exactMention });
    }
  }
  // Expand only saved attestations touching this window. The complete draft and its
  // coverage flags stay unchanged, even if the owner has just edited the source.
  const attestationRows = extraction.claims
    .map((row, index) => ({ row, index }))
    .filter(({ row }) => row[1] === 'attestation' && row[4].some((id) => units.has(id)));
  const { claims: attestations } = expandPeopleExtraction({
    ...extraction, people: [], surfaces: [], candidateDispositions: [], translationRepairs: [],
    claims: attestationRows.map(({ row }) => row),
  }, packet);
  for (const [index, claim] of attestations.entries()) {
    const { row, index: draftIndex } = attestationRows[index];
    const errors = [];
    validateClaimVocabulary(claim, packet, errors);
    if (errors.length === 0) continue;
    const unit = row[4].find((id) => units.has(id));
    reports.get(unit).invalidAttestations.push({ pointer: '/claims/' + draftIndex, person: row[0], errors });
  }

  if (args.baseline) {
    const baseline = JSON.parse(readFileSync(args.baseline));
    if (baseline.book !== job.book || baseline.chapter !== job.chapter || !Array.isArray(baseline.claims)) {
      throw new Error('Baseline must be a saved compact extraction for this chapter');
    }
    const evidenceKey = (person, predicate, unit) => JSON.stringify([person, predicate, unit]);
    const currentEvidence = new Set(extraction.claims.flatMap(([person, predicate, , , evidence]) =>
      evidence.map((unit) => evidenceKey(person, predicate, unit))));
    for (const [index, [person, predicate, , , evidence]] of baseline.claims.entries()) {
      // A generic attestation may be replaced by a more specific native claim.
      if (predicate === 'attestation') continue;
      const unit = evidence.find((id) => units.has(id));
      if (!unit || evidence.some((id) => currentEvidence.has(evidenceKey(person, predicate, id)))) continue;
      reports.get(unit).removedStructuredClaims.push({
        baselinePointer: '/claims/' + index, person, predicate, evidence,
      });
    }
  }

  const claimPointers = [];
  if (claimIds.length > 0) {
    const compactRows = [];
    for (const [index, [person, , , , , names, roles]] of extraction.people.entries()) {
      for (const [row, value] of names.entries()) {
        compactRows.push({ pointer: '/people/' + index + '/5/' + row, person, predicate: 'name', compact: value, evidence: value[2] });
      }
      for (const [row, value] of roles.entries()) {
        compactRows.push({ pointer: '/people/' + index + '/6/' + row, person, predicate: 'role', compact: value, evidence: value[2] });
      }
    }
    for (const [index, value] of extraction.claims.entries()) {
      compactRows.push({ pointer: '/claims/' + index, person: value[0], predicate: value[1], compact: value, evidence: value[4] });
    }
    const { claims } = expandPeopleExtraction({
      ...extraction, surfaces: [], candidateDispositions: [], translationRepairs: [],
    }, packet);
    const namespace = job.book + ':' + job.chapter + ':';
    for (const id of claimIds) {
      const index = claims.findIndex((claim) => claim.id === namespace + id);
      if (index === -1) throw new Error('Unknown native claim ID ' + id);
      const claim = claims[index];
      const { pointer, person, predicate, compact, evidence } = compactRows[index] ?? {};
      if (claim.subject !== namespace + person || claim.predicate !== predicate ||
          JSON.stringify(claim.evidence) !== JSON.stringify(evidence?.map((unit) => namespace + unit))) {
        throw new Error('Native claim order changed. Cannot resolve the compact pointer for ' + id);
      }
      claimPointers.push({ id, pointer, person, predicate, compact });
    }
  }

  const inputErrors = compactInputErrors(extraction, packet);
  if (!jobBytes.equals(read('job')) || !sourceBytes.equals(read('source')) ||
      !extractionBytes.equals(read('extraction'))) {
    throw new Error('Chapter draft changed during the audit. Rerun against a stable window.');
  }
  console.log(JSON.stringify({
    chapter: job.book + '/' + job.chapter,
    revision: job.revision,
    approvalGranted: false,
    inputErrors,
    ...(claimPointers.length > 0 ? { claimPointers } : {}),
    nextUnit: packet.units[start + count]?.id ?? null,
    units: [...reports.values()],
  }, null, 2));
}

await main();
