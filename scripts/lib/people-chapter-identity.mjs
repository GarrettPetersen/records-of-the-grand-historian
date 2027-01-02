import { isDocumentedParallelWitness, parallelIdentitySources } from './people-parallel-identity-witness.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { PEOPLE_DIR, DATA_DIR, extractionPath, readJson, contentUnits } from './people-content.mjs';
import { editorialDecisionPath } from './people-editorial-decisions.mjs';
import { peopleDigest } from './people-identity-seal.mjs';
import { extractionAuthorAgentIds } from './people-extraction-authorship.mjs';
import { assertCapturedIdentityReviewParts } from './people-identity-review-transport.mjs';
import { localNameKeys } from './people-resolution.mjs';
import { validateDossierIdentityEvidence, memberContract } from './people-identity-dossiers.mjs';
import { identityOrdinalReplayMembers, validateIdentityProofComposition } from './people-identity-proof-composition.mjs';
import { identityChapterChineseFingerprint } from './people-identity-semantic-source.mjs';

export class ChapterIdentityReviewError extends Error {}
const validatedCertificates = new WeakSet();
export const IDENTITY_UNCERTAINTY_NOTE = 'It is not yet established whether this person is the same as similarly named people in other chapters.';
const need = (condition, message) => { if (!condition) throw new ChapterIdentityReviewError(message); };
const only = (object, keys) => object && Object.keys(object).sort().join('\0') === [...keys].sort().join('\0');
const byteDigest = bytes => `sha256:${createHash('sha256').update(bytes).digest('hex')}`;

export function chapterIdentityReviewPath(book, chapter) {
  need(/^[a-z0-9_-]+$/u.test(book) && /^\d{3}$/u.test(chapter), 'Explicit identity review scope required');
  return path.join(PEOPLE_DIR, 'identity-reviews', book, `${chapter}.json`);
}

// Digest actual bytes. The absence of optional editorial history is explicit;
// required source/extraction files never fall back to empty values. Catalog
// assessment may explicitly record an absent date report; qualification and
// preparation require it, and the independent chronology gate always remains.
export function chapterIdentityInputs(book, chapter, { requireAuditReport = true } = {}) {
  chapterIdentityReviewPath(book, chapter);
  const editorial = editorialDecisionPath(book, chapter);
  const dateFile = path.join(PEOPLE_DIR, 'date-audits', book, `${chapter}.json`);
  need(!requireAuditReport || fs.existsSync(dateFile), `Missing required independent date report: ${book}:${chapter}`);
  return { source: byteDigest(fs.readFileSync(path.join(DATA_DIR, book, `${chapter}.json`))),
    extraction: byteDigest(fs.readFileSync(extractionPath(book, chapter))),
    editorial: byteDigest(fs.existsSync(editorial) ? fs.readFileSync(editorial) : Buffer.from('null')),
    dateAudit: byteDigest(fs.existsSync(dateFile) ? fs.readFileSync(dateFile) : Buffer.from('null')) };
}

// One view per sealed accepted catalog, reused across chapter qualification.
// No name scan, candidate graph, or pair expansion is needed to check a proof.
export function acceptedCatalogIdentityView(catalog) {
  const localPersonMap = new Map(Object.entries(catalog.localPersonMap)), canonicalByKnownId = new Map();
  for (const person of catalog.people) for (const known of [person.id, ...person.retiredIds]) {
    need(!canonicalByKnownId.has(known), `Conflicting accepted identity lineage ${known}`);
    canonicalByKnownId.set(known, person.id);
  }
  return { localPersonMap, canonicalByKnownId };
}

// sourceChapters contains ONLY current native-validated chapter/anchor material.
// External chapters supply identity evidence; this grants none of their facts.
export function validateChapterIdentityBundle(view, sourceChapters, scope, bundle, inputs) {
  if (bundle?.kind === 'chapter-identity-review-composition') {
    try {
      const certificate = validateIdentityProofComposition(view, sourceChapters, scope, bundle, inputs);
      validatedCertificates.add(certificate); return certificate;
    } catch (error) { throw new ChapterIdentityReviewError(error.message, { cause: error }); }
  }
  const mentionRows = bundle?.historicalExternalMentionIds;
  const claimRows = bundle?.historicalExternalClaimIds;
  const bundleKeys = ['schemaVersion', 'kind', 'scope', 'plan', 'report', 'receipt'];
  if (mentionRows !== undefined) bundleKeys.push('historicalExternalMentionIds');
  if (claimRows !== undefined) bundleKeys.push('historicalExternalClaimIds');
  need(only(bundle, bundleKeys) &&
    bundle.schemaVersion === 1 && bundle.kind === 'chapter-identity-review' &&
    peopleDigest(bundle.scope) === peopleDigest(scope) && peopleDigest(bundle.plan.scope) === peopleDigest(scope), 'Malformed or wrong-scope chapter identity proof');
  need(only(bundle.receipt, ['actualReviewerAgentId', 'authorAgentIds', 'planFingerprint', 'reportFingerprint', 'sourcePeople', 'chapterChinese', ...(bundle.receipt?.reviewParts !== undefined ? ['reviewParts'] : [])]) &&
    bundle.receipt.planFingerprint === bundle.plan.fingerprint && bundle.receipt.reportFingerprint === peopleDigest(bundle.report), 'Identity review transport receipt does not match the preserved report');
  try { assertCapturedIdentityReviewParts(bundle.report, bundle.receipt); } catch (error) { throw new ChapterIdentityReviewError(error.message, { cause: error }); }
  const chapterKey = `${scope.book}:${scope.chapter}`, own = sourceChapters.get(chapterKey);
  need(own, 'Current extractor provenance required');
  let actualAuthors;
  try { actualAuthors = extractionAuthorAgentIds(own.extraction); } catch (error) { throw new ChapterIdentityReviewError(error.message, { cause: error }); }
  need(actualAuthors.every(id => bundle.receipt.authorAgentIds.includes(id)), 'Actual extraction author missing from identity review provenance');
  need(bundle.receipt.chapterChinese === chapterChineseEvidenceFingerprint(own.packet), 'Reviewed chapter Chinese source or unit inventory changed; fresh source coverage is required');
  const localPeople = new Map(), memberVersions = new Map(), sourceUnits = new Map(), subjects = new Map();
  for (const [key, source] of sourceChapters) {
    need(key === `${source.extraction.book}:${source.extraction.chapter}`, 'Current source chapter scope mismatch');
    for (const person of source.localPeople.values()) {
      need(!localPeople.has(person.localId), `Duplicate current identity source ${person.localId}`);
      localPeople.set(person.localId, person);
      memberVersions.set(person.localId, peopleDigest(memberContract(person, localNameKeys(person))));
      if (key === chapterKey) {
        const id = view.localPersonMap.get(person.localId);
        need(id, `Missing accepted canonical identity for ${person.localId}`);
        if (!subjects.has(id)) subjects.set(id, []);
        subjects.get(id).push(person.localId);
      }
    }
    for (const unit of source.packet.units) {
      const id = `${key}:${unit.id}`;
      need(!sourceUnits.has(id), `Duplicate primary identity unit ${id}`); sourceUnits.set(id, unit.zh);
    }
  }
  need(Array.isArray(bundle.receipt.sourcePeople) && new Set(bundle.receipt.sourcePeople.map(row => row.localId)).size === bundle.receipt.sourcePeople.length,
    'Complete original reviewer source dependencies required');
  const historicalMentions = externalIdMappings(mentionRows, chapterKey, 'mention');
  const historicalClaims = externalIdMappings(claimRows, chapterKey, 'claim');
  const dependencies = new Map();
  for (const row of bundle.receipt.sourcePeople) {
    need(only(row, ['localId', 'fingerprint']), 'Unexpected reviewer source dependency fields');
    const person = localPeople.get(row.localId), source = person && sourceChapters.get(`${person.book}:${person.chapter}`);
    const mentionIds = historicalMentions.get(row.localId), claimIds = historicalClaims.get(row.localId);
    const failed = `Reviewed primary context or person evidence changed: ${row.localId}`;
    need(source, failed);
    const reviewedPerson = projectLegacyIdentitySourceDependency(person, source.packet, row.fingerprint, mentionIds, claimIds);
    need(reviewedPerson, failed);
    if (claimIds !== undefined) {
      // Legacy anchor versions encode claim IDs. Use the exact captured ID
      // projection only in this proof replay, with current accepted membership.
      localPeople.set(row.localId, reviewedPerson);
      memberVersions.set(row.localId, peopleDigest(memberContract(reviewedPerson, localNameKeys(reviewedPerson))));
    }
    historicalMentions.delete(row.localId);
    historicalClaims.delete(row.localId);
    dependencies.set(row.localId, row.fingerprint);
  }
  need(historicalMentions.size === 0, 'Unexpected historical mention ID source dependency');
  need(historicalClaims.size === 0, 'Unexpected historical claim ID source dependency');
  const required = new Set(bundle.plan.cases.flatMap(item => [...item.localPeople, item.canonicalMembership.anchorLocalId]));
  for (const review of bundle.report.reviews) for (const witness of review.sourceWitnesses) required.add(witness.localId);
  need(required.size === dependencies.size && [...required].every(id => dependencies.has(id)), 'Missing or extraneous original source-person review dependencies');
  const index = { ...view, localPeople, memberVersions, chapters: new Map([[chapterKey, subjects]]) };
  try {
    need(only(inputs, ['source', 'extraction', 'editorial', 'dateAudit']) && Object.values(inputs).every(value => /^sha256:[a-f0-9]{64}$/u.test(value)), 'Current chapter evidence fingerprints required');
    const proof = validateDossierIdentityEvidence(index, bundle.plan, bundle.report, sourceUnits,
      bundle.receipt.actualReviewerAgentId, bundle.receipt.authorAgentIds, localNameKeys);
    // Never rewrite the original plan/report hashes. This is a new aggregate
    // over the unchanged independently reviewed identity and primary contexts.
    // Current editorial/date approval is checked separately by the shared gate.
    const certificate = { ...proof, kind: 'revalidated-chapter-identity-dossiers',
      reviewedInputs: bundle.plan.inputs, currentInputs: inputs,
      sourceDependencies: peopleDigest(bundle.receipt.sourcePeople), originalBundle: peopleDigest(bundle),
      unchangedSourceProofsReused: peopleDigest(inputs) !== peopleDigest(bundle.plan.inputs) };
    validatedCertificates.add(certificate);
    return certificate;
  } catch (error) { throw new ChapterIdentityReviewError(error.message, { cause: error }); }
}

export function readChapterIdentityBundle(book, chapter) {
  const file = chapterIdentityReviewPath(book, chapter);
  need(fs.existsSync(file), `Missing independent person-dossier review: ${book}:${chapter}`);
  return readJson(file);
}

export function chapterIdentityEvidenceScopes(bundle) {
  const scopes = new Map();
  for (const item of bundle.plan.cases) for (const id of [...item.localPeople, item.canonicalMembership.anchorLocalId]) {
    const [book, chapter] = id.split(':'); chapterIdentityReviewPath(book, chapter);
    scopes.set(`${book}:${chapter}`, { book, chapter });
  }
  if (bundle.kind === 'chapter-identity-review-composition') {
    need(Array.isArray(bundle.components), 'Missing immutable identity source components');
    for (const id of identityOrdinalReplayMembers(bundle.plan, bundle.ordinalReplays)) {
      const [book, chapter] = id.split(':'); chapterIdentityReviewPath(book, chapter);
      scopes.set(`${book}:${chapter}`, { book, chapter });
    }
    for (const component of bundle.components) {
      need(Array.isArray(component.receipt?.sourcePeople), 'Missing captured composition dependencies');
      if (component.receipt.sourcePeople.some(row => parallelIdentitySources(row.localId).length)) {
        const report = JSON.parse(component.reportText);
        for (const row of report.reviews) for (const witness of row.sourceWitnesses) {
          if (!isDocumentedParallelWitness(witness)) continue;
          const {book, chapter} = witness;
          scopes.set(book + ':' + chapter, {book, chapter});
        }
      }
      for (const person of component.receipt.sourcePeople) {
        const [book,chapter] = person.localId.split(':'); chapterIdentityReviewPath(book,chapter);
        scopes.set(`${book}:${chapter}`,{ book,chapter });
      }
    }
    return [...scopes.values()];
  }
  // Witnesses to optional retrieved candidates must also be verified against
  // actual source, rather than trusting the model's quoted attachment.
  for (const row of bundle.report.reviews) for (const witness of row.sourceWitnesses) {
    chapterIdentityReviewPath(witness.book, witness.chapter);
    scopes.set(`${witness.book}:${witness.chapter}`, { book: witness.book, chapter: witness.chapter });
  }
  return [...scopes.values()];
}

export function assertReviewedIdentityCoverage(corpus, view, certificates) {
  const coverage = new Map();
  need(Array.isArray(certificates), 'Current independently validated person certificates required');
  for (const certificate of certificates) {
    need(validatedCertificates.has(certificate), 'Identity coverage requires a current validated report, not a serialized certificate');
    for (const row of certificate.retained) for (const localId of row.localPeople) {
      need(!coverage.has(localId), `Duplicate independent identity coverage ${localId}`);
      need(view.localPersonMap.get(localId) === row.canonicalPersonId, `Changed accepted canonical assignment ${localId}`);
      coverage.set(localId, row);
    }
  }
  for (const localId of corpus.localPeople.keys()) need(coverage.has(localId), `Missing independent person coverage ${localId}`);
  return coverage;
}

export function applyReviewedIdentityUncertainty(projectedCatalog, certificates) {
  const uncertain = new Set(certificates.flatMap(certificate => certificate.retained.filter(row => row.unresolvedIdentity).map(row => row.canonicalPersonId)));
  for (const person of projectedCatalog.people) if (uncertain.has(person.id) && !person.curation.notes.includes(IDENTITY_UNCERTAINTY_NOTE)) {
    person.curation.notes.push(IDENTITY_UNCERTAINTY_NOTE);
  }
}

// Full compilation has already run the native corpus validator. Reuse those
// normalized people and load only the primary units needed by preserved reports.
export function assessCorpusIdentityReviews(corpus, clusters) {
  const catalog = { localPersonMap: {}, people: clusters.map(cluster => ({ id: cluster.canonicalPersonId, retiredIds: cluster.retiredIds })) };
  for (const cluster of clusters) for (const id of cluster.localPeople) catalog.localPersonMap[id] = cluster.canonicalPersonId;
  const view = acceptedCatalogIdentityView(catalog), chapters = new Map(), pendingLocalPeople = new Set(), certificates = [], work = {};
  for (const { extraction } of corpus.chapters) chapters.set(`${extraction.book}:${extraction.chapter}`, { extraction, localIds: [] });
  for (const id of corpus.localPeople.keys()) {
    const chapter = chapters.get(id.split(':').slice(0, 2).join(':'));
    need(chapter, `Missing validated chapter for ${id}`); chapter.localIds.push(id);
  }
  const materialize = (book, chapter) => {
    const key = `${book}:${chapter}`, result = chapters.get(key);
    need(result, `Missing validated identity source chapter ${key}`);
    if (!result.localPeople) result.localPeople = new Map(result.localIds.map(id => [id, corpus.localPeople.get(id)]));
    if (!result.packet) result.packet = { units: contentUnits(readJson(path.join(DATA_DIR, book, `${chapter}.json`))) };
    return result;
  };
  for (const [key, own] of chapters) {
    const { book, chapter } = own.extraction, cases = new Set(own.localIds.map(id => view.localPersonMap.get(id))).size;
    let certificate = null, reason = null;
    if (cases) {
      try {
        const bundle = readChapterIdentityBundle(book, chapter), evidence = new Map();
        for (const scope of chapterIdentityEvidenceScopes(bundle)) evidence.set(`${scope.book}:${scope.chapter}`, materialize(scope.book, scope.chapter));
        certificate = validateChapterIdentityBundle(view, evidence, { book, chapter }, bundle, chapterIdentityInputs(book, chapter, { requireAuditReport: false }));
        assertReviewedIdentityCoverage(materialize(book, chapter), view, [certificate]); certificates.push(certificate);
      } catch (error) {
        if (!(error instanceof ChapterIdentityReviewError)) throw error;
        reason = error.message;
        for (const id of own.localIds) pendingLocalPeople.add(id);
      }
    }
    work[key] = { targetCases: cases, approvedCases: certificate ? certificate.retained.length : 0,
      heldCases: reason ? cases : 0, reviewedAmbiguousCases: certificate ? certificate.ambiguity.length : 0,
      status: reason ? 'review-required' : cases ? 'reviewed' : 'no-people', reason };
  }
  return { work, pendingLocalPeople, certificates,
    pendingChapters: Object.values(work).filter(row => row.status === 'review-required').length,
    reviewedAmbiguousPeople: new Set(certificates.flatMap(certificate => certificate.retained.filter(row => row.unresolvedIdentity).map(row => row.canonicalPersonId))).size };
}

// These are derived from the EXACT original packet the independent reviewer read.
// Later validation checks whole relevant Chinese units as well as claims/hints;
// retaining an old name quote alone cannot hide changed historical context.
export function identitySourceEvidenceFingerprint(person, packet) {
  const prefix = person.localId.split(':').slice(0, 2).join(':'), ids = new Set();
  for (const claim of person.claims) for (const id of claim.evidence) {
    need(id.startsWith(prefix + ':'), 'Identity claim evidence outside its source chapter'); ids.add(id.slice(prefix.length + 1));
  }
  const units = new Map(packet.units.map(unit => [unit.id, unit.zh]));
  const primary = [...ids].sort().map(id => { need(units.has(id), `Missing reviewed identity source unit ${prefix}:${id}`); return [id, units.get(id)]; });
  return peopleDigest({ localId: person.localId, promptVersion: person.promptVersion,
    preferredNameSuggestion: person.preferredNameSuggestion, identityHints: person.identityHints ?? null,
    claims: person.claims, mentions: person.mentions ?? [], primary });
}

function externalIdMappings(rows, chapterKey, kind) {
  const mappings = new Map();
  if (rows === undefined) return mappings;
  need(Array.isArray(rows) && rows.length > 0, 'Expected external historical ' + kind + ' ID rows');
  for (const row of rows) {
    need(only(row, ['localId', 'ids']) && typeof row.localId === 'string' &&
      !row.localId.startsWith(chapterKey + ':') && !mappings.has(row.localId) && Array.isArray(row.ids),
      'Invalid, local or duplicate historical ' + kind + ' ID row');
    mappings.set(row.localId, row.ids);
  }
  return mappings;
}

function projectGeneratedIds(rows, pairs, localScope, kind, ordinal) {
  if (pairs === undefined) return rows;
  need(Array.isArray(pairs) && pairs.length > 0, 'Historical ' + kind + ' ID mapping must be nonempty');
  const validId = value => typeof value === 'string' && value.startsWith(localScope) &&
    ordinal.test(value.slice(localScope.length));
  const replacements = new Map();
  for (const pair of pairs) {
    need(only(pair, ['current', 'original']) && validId(pair.current) && validId(pair.original) &&
      pair.current !== pair.original && !replacements.has(pair.current), 'Invalid historical ' + kind + ' ID mapping');
    replacements.set(pair.current, pair.original);
  }
  const mapped = rows.map(row => {
    if (!replacements.has(row.id)) return row;
    const id = replacements.get(row.id);
    replacements.delete(row.id);
    return { ...row, id };
  });
  need(replacements.size === 0 && new Set(mapped.map(row => row.id)).size === mapped.length,
    'Historical ' + kind + ' ID mapping must pair existing ' + kind + 's with unique historical IDs');
  return mapped;
}

// Reconstruct the captured digest by translating only generated external IDs
// on a temporary projection. Current source and evidence drive all other checks.
function projectLegacyIdentitySourceDependency(person, packet, capturedFingerprint, mentionIds, claimIds) {
  const direct = identitySourceEvidenceFingerprint(person, packet);
  if (mentionIds === undefined && claimIds === undefined) return direct === capturedFingerprint ? person : null;
  need(direct !== capturedFingerprint, 'Historical generated ID mapping must be necessary');
  const localScope = person.localId.split(':').slice(0, 2).join(':') + ':';
  const mentions = projectGeneratedIds(person.mentions ?? [], mentionIds, localScope, 'mention', /^m[0-9]{4,}$/u);
  const claims = projectGeneratedIds(person.claims, claimIds, localScope, 'claim', /^c[0-9]{4,}$/u);
  const projected = { ...person, mentions, claims };
  return identitySourceEvidenceFingerprint(projected, packet) === capturedFingerprint ? projected : null;
}

export function legacyIdentitySourceDependencyMatches(person, packet, capturedFingerprint, mentionIds, claimIds) {
  return projectLegacyIdentitySourceDependency(person, packet, capturedFingerprint, mentionIds, claimIds) !== null;
}

// Full target-chapter Chinese is part of the independent coverage proof, including
// previously unmentioned units. A metadata/English edit may reuse unchanged person
// proofs; inserting an unseen actor in an unmentioned Chinese unit may not.
export function chapterChineseEvidenceFingerprint(packet) {
  try { return identityChapterChineseFingerprint(packet); }
  catch (error) { throw new ChapterIdentityReviewError(error.message, { cause: error }); }
}
