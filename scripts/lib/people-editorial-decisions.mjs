import path from 'node:path';
import {
  PEOPLE_DIR,
  sha256,
} from './people-content.mjs';
import {
  formatSchemaErrors,
  getPeopleSchemaValidator,
} from './people-schema.mjs';

const SCHEMA_V3_ID = 'https://24histories.com/schema/people/editorial-decision-v3.json';
const SCHEMA_V4_ID = 'https://24histories.com/schema/people/editorial-decision-v4.json';
const HANZI_RE = /\p{Script=Han}/u;

export class EditorialDecisionValidationError extends Error {
  constructor(errors) {
    super(`Editorial decision validation failed:\n${errors.map((error) => `- ${error}`).join('\n')}`);
    this.name = 'EditorialDecisionValidationError';
    this.errors = errors;
  }
}

export function editorialDecisionPath(book, chapter) {
  return path.join(PEOPLE_DIR, 'editorial-decisions', book, `${chapter}.json`);
}

function reviewDocument(book, chapter, review) {
  return {
    schemaVersion: 3,
    book,
    chapter,
    ...structuredClone(review),
  };
}

function reviewRecord(document) {
  const {
    schemaVersion: _schemaVersion,
    book: _book,
    chapter: _chapter,
    ...review
  } = document;
  return structuredClone(review);
}

export function editorialReviews(document) {
  if (document?.schemaVersion === 3) return [document];
  if (document?.schemaVersion === 4 && Array.isArray(document.reviews)) {
    return document.reviews.map((review) => reviewDocument(document.book, document.chapter, review));
  }
  return [];
}

function proposalContract(repair) {
  const { status: _status, ...contract } = repair;
  return contract;
}

function canonicalize(value) {
  if (Array.isArray(value)) return value.map(canonicalize);
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(
    Object.keys(value).sort().map((key) => [key, canonicalize(value[key])]),
  );
}

function claimCoreContract(claim) {
  const { id: _id, evidence: _evidence, ...contract } = claim;
  return JSON.stringify(canonicalize(contract));
}

function evidenceIncludes(current, reviewed) {
  return reviewed.every((item) => current.includes(item));
}

function reviewedNameValue(language, value) {
  const text = String(value ?? '').normalize('NFKC').trim();
  if (language === 'zh') return text;
  return text
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/gu, '')
    .toLocaleLowerCase('en')
    .replace(/[^a-z0-9]+/gu, ' ')
    .trim()
    .replace(/\s+/gu, ' ');
}

function containsReviewedClaim(extraction, reviewedClaim) {
  const reviewedCore = claimCoreContract(reviewedClaim);
  if (extraction.claims.some((current) =>
    claimCoreContract(current) === reviewedCore &&
    evidenceIncludes(current.evidence, reviewedClaim.evidence)
  )) return true;
  if (reviewedClaim.predicate !== 'name') return false;

  const currentNames = extraction.claims.filter((claim) =>
    claim.subject === reviewedClaim.subject &&
    claim.predicate === 'name' &&
    evidenceIncludes(claim.evidence, reviewedClaim.evidence)
  );
  const reviewedValues = ['en', 'zh', 'pinyin']
    .map((language) => [language, reviewedClaim.value?.[language]])
    .filter(([, value]) => typeof value === 'string' && value.length > 0);
  if (currentNames.length === 0 || reviewedValues.length === 0) return false;
  const person = extraction.people.find((item) => item.localId === reviewedClaim.subject);
  const valueIsPresent = ([language, value]) =>
    reviewedNameValue(language, person?.preferredNameSuggestion?.[language]) ===
      reviewedNameValue(language, value) ||
    currentNames.some((claim) =>
      reviewedNameValue(language, claim.value?.[language]) === reviewedNameValue(language, value)
    );
  return reviewedValues.every(valueIsPresent) && currentNames.some((claim) =>
    claim.certainty === reviewedClaim.certainty &&
    reviewedValues.some(([language, value]) => claim.value?.[language] === value)
  );
}

export function proposalContracts(extraction) {
  return extraction.translationRepairs
    .filter((repair) => repair.status === 'proposed')
    .map(proposalContract);
}

export function proposalSetFingerprint(proposals) {
  return sha256(JSON.stringify(proposals));
}

export function proposalsFingerprint(extraction) {
  return proposalSetFingerprint(proposalContracts(extraction));
}

export function editorialDecisionSeed(extraction) {
  const proposals = proposalContracts(extraction);
  return {
    schemaVersion: 3,
    book: extraction.book,
    chapter: extraction.chapter,
    input: {
      chapterFingerprint: extraction.input.chapterFingerprint,
      proposalsFingerprint: proposalSetFingerprint(proposals),
    },
    reviewer: {
      kind: 'cursor-agent',
      name: '',
      model: null,
      agentId: null,
      runId: null,
      completedAt: new Date(0).toISOString(),
    },
    proposals,
    decisions: proposals.map((repair) => ({
      repairId: repair.id,
      decision: 'reject',
      after: null,
      reason: '',
      sourceWitness: null,
    })),
    claimRetractions: [],
    claimRevisions: [],
    claimAdditions: [],
  };
}

function selectKeys(value, keys) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return value;
  return Object.fromEntries(keys.filter((key) => key in value).map((key) => [key, value[key]]));
}

function normalizeSourceWitness(value, context) {
  const witness = selectKeys(value, ['source', 'citation', 'excerpt']);
  if (
    witness && typeof witness.citation === 'object' &&
    typeof witness.citation?.id === 'string'
  ) {
    witness.citation = `${context.book}/${context.chapter} ${witness.citation.id}`;
  }
  return witness;
}

function normalizeClaim(value) {
  return selectKeys(value, ['id', 'subject', 'predicate', 'value', 'certainty', 'evidence']);
}

/**
 * Remove model-authored commentary keys from strict schema wrappers. Semantic
 * fields, including arbitrary claim values, remain untouched and still pass
 * through the full editorial validator before acceptance.
 */
export function normalizeEditorialDecisionArtifact(document, extraction = null) {
  if (!document || typeof document !== 'object' || document.schemaVersion !== 3) return document;
  const context = { book: document.book, chapter: document.chapter };
  const claimById = new Map((extraction?.claims ?? []).map((claim) => [claim.id, claim]));
  const normalized = selectKeys(structuredClone(document), [
    'schemaVersion',
    'book',
    'chapter',
    'input',
    'reviewer',
    'proposals',
    'decisions',
    'claimRetractions',
    'claimRevisions',
    'claimAdditions',
  ]);
  normalized.input = selectKeys(normalized.input, ['chapterFingerprint', 'proposalsFingerprint']);
  normalized.reviewer = selectKeys(
    normalized.reviewer,
    ['kind', 'name', 'model', 'agentId', 'runId', 'completedAt'],
  );
  normalized.proposals = (normalized.proposals ?? []).map((proposal) => ({
    ...selectKeys(proposal, ['id', 'unit', 'field', 'before', 'after', 'reason', 'confidence']),
    unit: selectKeys(proposal.unit, ['id', 'kind', 'blockIndex', 'collection', 'itemIndex']),
  }));
  normalized.decisions = (normalized.decisions ?? []).map((decision) => ({
    ...selectKeys(decision, ['repairId', 'decision', 'after', 'reason', 'sourceWitness', 'supersededBy']),
    sourceWitness: normalizeSourceWitness(decision.sourceWitness, context),
  }));
  normalized.claimRetractions = (normalized.claimRetractions ?? []).map((retraction) => {
    const claimId = retraction.claim?.id ?? retraction.claimId ?? retraction.id;
    const authoritativeClaim = claimById.get(claimId);
    return {
      ...selectKeys(retraction, ['repairId', 'claim', 'reason', 'sourceWitness']),
      claim: authoritativeClaim ? structuredClone(authoritativeClaim) : normalizeClaim(retraction.claim),
      sourceWitness: normalizeSourceWitness(retraction.sourceWitness, context),
    };
  });
  normalized.claimRevisions = (normalized.claimRevisions ?? []).map((revision) => {
    const claimId = revision.before?.id ?? revision.claimId ?? revision.id;
    const authoritativeClaim = claimById.get(claimId);
    return {
      ...selectKeys(revision, ['repairId', 'before', 'after', 'reason', 'sourceWitness']),
      before: authoritativeClaim ? structuredClone(authoritativeClaim) : normalizeClaim(revision.before),
      after: normalizeClaim(revision.after),
      sourceWitness: normalizeSourceWitness(revision.sourceWitness, context),
    };
  });
  normalized.claimAdditions = (normalized.claimAdditions ?? []).map((addition) => ({
    ...selectKeys(addition, ['repairId', 'claim', 'reason', 'sourceWitness']),
    claim: normalizeClaim(addition.claim),
    sourceWitness: normalizeSourceWitness(addition.sourceWitness, context),
  }));
  return normalized;
}

function singleEditorialDocumentErrors(document, { validateSchema = true } = {}) {
  const errors = [];
  if (validateSchema) {
    const ajv = getPeopleSchemaValidator();
    const validate = ajv.getSchema(SCHEMA_V3_ID);
    if (!validate(document)) {
      errors.push(...formatSchemaErrors(validate.errors).map((error) => `schema: ${error}`));
    }
  }

  const embeddedProposalFingerprint = proposalSetFingerprint(document.proposals ?? []);
  if (document.input?.proposalsFingerprint !== embeddedProposalFingerprint) {
    errors.push('proposal fingerprint does not match the embedded proposals');
  }

  const proposals = document.proposals ?? [];
  const proposalById = new Map(proposals.map((repair) => [repair.id, repair]));
  if (proposalById.size !== proposals.length) errors.push('proposal IDs must be unique');
  const decisionById = new Map();
  for (const decision of document.decisions ?? []) {
    if (decisionById.has(decision.repairId)) errors.push(`duplicate decision for ${decision.repairId}`);
    decisionById.set(decision.repairId, decision);
    if (!proposalById.has(decision.repairId)) errors.push(`decision refers to unknown proposal ${decision.repairId}`);
  }
  for (const proposal of proposals) {
    if (!decisionById.has(proposal.id)) errors.push(`missing decision for ${proposal.id}`);
  }
  for (const decision of document.decisions ?? []) {
    const proposal = proposalById.get(decision.repairId);
    if (!proposal || decision.decision === 'reject') continue;
    const reviewedAfter = decision.decision === 'revise' ? decision.after : proposal.after;
    if (HANZI_RE.test(reviewedAfter)) {
      errors.push(`${proposal.id} reviewed English replacement contains Chinese characters`);
    }
    if (decision.decision === 'revise') {
      if (decision.after === proposal.before) {
        errors.push(`${proposal.id} revised replacement is identical to its original text`);
      }
      if (decision.after === proposal.after) {
        errors.push(`${proposal.id} uses revise without changing the proposal; use accept`);
      }
    }
  }

  const retractedClaimIds = new Set();
  for (const retraction of document.claimRetractions ?? []) {
    const claimId = retraction.claim?.id;
    if (retractedClaimIds.has(claimId)) errors.push(`duplicate claim retraction for ${claimId}`);
    retractedClaimIds.add(claimId);
    const proposal = proposalById.get(retraction.repairId);
    if (!proposal) {
      errors.push(`claim retraction refers to unknown proposal ${retraction.repairId}`);
      continue;
    }
    const decision = decisionById.get(retraction.repairId);
    if (!decision || decision.decision === 'reject') {
      errors.push(`claim retraction ${claimId} is tied to a rejected repair ${retraction.repairId}`);
    }
  }

  const revisedClaimIds = new Set();
  for (const revision of document.claimRevisions ?? []) {
    const claimId = revision.before?.id;
    if (revisedClaimIds.has(claimId)) errors.push(`duplicate claim revision for ${claimId}`);
    if (retractedClaimIds.has(claimId)) errors.push(`claim ${claimId} cannot be both retracted and revised`);
    revisedClaimIds.add(claimId);
    const proposal = proposalById.get(revision.repairId);
    if (!proposal) {
      errors.push(`claim revision refers to unknown proposal ${revision.repairId}`);
      continue;
    }
    const decision = decisionById.get(revision.repairId);
    if (!decision || decision.decision === 'reject') {
      errors.push(`claim revision ${claimId} is tied to a rejected repair ${revision.repairId}`);
    }
    if (revision.after?.id !== claimId) errors.push(`claim revision ${claimId} must preserve its claim ID`);
    for (const key of ['subject', 'predicate']) {
      if (JSON.stringify(revision.before?.[key]) !== JSON.stringify(revision.after?.[key])) {
        errors.push(`claim revision ${claimId} must preserve ${key}`);
      }
    }
    const repairedEvidence = proposal
      ? `${document.book}:${document.chapter}:${proposal.unit.id}`
      : null;
    const beforeEvidence = revision.before?.evidence ?? [];
    const afterEvidence = revision.after?.evidence ?? [];
    const removesOnlyRepairedEvidence =
      repairedEvidence &&
      beforeEvidence.includes(repairedEvidence) &&
      afterEvidence.length > 0 &&
      JSON.stringify(afterEvidence) === JSON.stringify(
        beforeEvidence.filter((evidence) => evidence !== repairedEvidence),
      );
    if (
      JSON.stringify(beforeEvidence) !== JSON.stringify(afterEvidence) &&
      !removesOnlyRepairedEvidence
    ) {
      errors.push(
        `claim revision ${claimId} may only remove the repaired unit from evidence ` +
        'while preserving at least one other citation',
      );
    }
    if (JSON.stringify(revision.before) === JSON.stringify(revision.after)) {
      errors.push(`claim revision ${claimId} does not change the claim`);
    }
  }

  const addedClaimIds = new Set();
  for (const addition of document.claimAdditions ?? []) {
    const claimId = addition.claim?.id;
    if (addedClaimIds.has(claimId)) errors.push(`duplicate claim addition for ${claimId}`);
    if (retractedClaimIds.has(claimId) || revisedClaimIds.has(claimId)) {
      errors.push(`claim ${claimId} cannot be added and also retracted or revised`);
    }
    addedClaimIds.add(claimId);
    const proposal = proposalById.get(addition.repairId);
    if (!proposal) {
      errors.push(`claim addition refers to unknown proposal ${addition.repairId}`);
      continue;
    }
    const decision = decisionById.get(addition.repairId);
    if (!decision || decision.decision === 'reject') {
      errors.push(`claim addition ${claimId} is tied to a rejected repair ${addition.repairId}`);
    }
  }

  return {
    errors,
    proposalById,
    decisionById,
    retractedClaimIds,
    revisedClaimIds,
    addedClaimIds,
  };
}

function editorialDocumentErrors(document) {
  if (document?.schemaVersion === 3) return singleEditorialDocumentErrors(document);

  const errors = [];
  const ajv = getPeopleSchemaValidator();
  const validate = ajv.getSchema(SCHEMA_V4_ID);
  if (!validate?.(document)) {
    errors.push(...formatSchemaErrors(validate?.errors).map((error) => `schema: ${error}`));
  }
  const reviewFingerprints = new Set();
  for (const [index, review] of editorialReviews(document).entries()) {
    const result = singleEditorialDocumentErrors(review, { validateSchema: false });
    errors.push(...result.errors.map((error) => `review ${index + 1}: ${error}`));
    const fingerprint = review.input?.proposalsFingerprint;
    if (reviewFingerprints.has(fingerprint)) {
      errors.push(`review ${index + 1}: duplicate proposal-set fingerprint ${fingerprint}`);
    }
    reviewFingerprints.add(fingerprint);
  }
  return { errors };
}

export function validateEditorialDecisionDocument(document) {
  const result = editorialDocumentErrors(document);
  if (result.errors.length > 0) throw new EditorialDecisionValidationError(result.errors);
  return result;
}

function currentReview(document, extraction) {
  const proposals = proposalContracts(extraction);
  const fingerprint = proposalSetFingerprint(proposals);
  return editorialReviews(document).find((review) =>
    review.input?.proposalsFingerprint === fingerprint &&
    JSON.stringify(review.proposals) === JSON.stringify(proposals)
  ) ?? null;
}

export function hasEditorialReviewForProposals(document, extraction) {
  return currentReview(document, extraction) !== null;
}

export function mergeEditorialDecisionReview(existing, incoming) {
  validateEditorialDecisionDocument(existing);
  validateEditorialDecisionDocument(incoming);
  if (existing.book !== incoming.book || existing.chapter !== incoming.chapter) {
    throw new EditorialDecisionValidationError([
      `cannot merge ${incoming.book}/${incoming.chapter} review into ${existing.book}/${existing.chapter}`,
    ]);
  }
  const incomingReview = editorialReviews(incoming)[0];
  const reviews = editorialReviews(existing)
    .filter((review) => review.input.proposalsFingerprint !== incomingReview.input.proposalsFingerprint)
    .map(reviewRecord);
  reviews.push(reviewRecord(incomingReview));
  const merged = {
    schemaVersion: 4,
    book: existing.book,
    chapter: existing.chapter,
    reviews,
  };
  validateEditorialDecisionDocument(merged);
  return merged;
}

export function validateAppliedEditorialDecisions(document, extraction) {
  const documentResult = editorialDocumentErrors(document);
  const errors = [...documentResult.errors];
  const reviews = editorialReviews(document);
  const pendingReview = extraction.translationRepairs.some(repair => repair.status === 'proposed')
    ? currentReview(document, extraction) : null;
  const pendingFingerprint = pendingReview?.input.proposalsFingerprint ?? null;
  const repairsByTarget = new Map();
  for (const repair of extraction.translationRepairs) {
    const target = `${repair.unit.id}:${repair.field}`;
    const repairs = repairsByTarget.get(target) ?? [];
    repairs.push(repair);
    repairsByTarget.set(target, repairs);
  }
  // History must account for every applied change, as well as every historical
  // approval remaining applied. The presence of one valid review cannot bless
  // later repairs that were never independently authorized. IDs may be
  // resequenced during reconciliation, so compare the exact reviewed contract.
  const repairContract = (unit, field, before, after, reason) => JSON.stringify(canonicalize({
    unit, field, before, after, reason,
  }));
  const authorizedRepairs = new Map();
  const reviewedHistoricalSteps = new Set();
  for (const review of reviews) {
    if (pendingFingerprint && review.input.proposalsFingerprint === pendingFingerprint) continue;
    if (review.reviewer?.agentId && extraction.run?.agentId &&
        review.reviewer.agentId === extraction.run.agentId) continue;
    const proposals = new Map((review.proposals ?? []).map(proposal => [proposal.id, proposal]));
    for (const decision of review.decisions ?? []) {
      if (!['accept', 'revise'].includes(decision.decision)) continue;
      const proposal = proposals.get(decision.repairId);
      if (!proposal) continue;
      const contract = repairContract(proposal.unit, proposal.field, proposal.before,
        decision.decision === 'revise' ? decision.after : proposal.after, decision.reason);
      authorizedRepairs.set(contract, proposal.id);
    }
  }
  for (const [index, review] of reviews.entries()) {
    if (pendingFingerprint && review.input.proposalsFingerprint === pendingFingerprint) continue;
    const prefix = document.schemaVersion === 4 ? `review ${index + 1}: ` : '';
    const reviewResult = singleEditorialDocumentErrors(review, { validateSchema: false });
    if (
      review.reviewer?.agentId &&
      extraction.run?.agentId &&
      review.reviewer.agentId === extraction.run.agentId
    ) {
      errors.push(`${prefix}the extraction agent cannot review its own editorial proposals`);
    }
    for (const decision of review.decisions ?? []) {
      const proposal = reviewResult.proposalById.get(decision.repairId);
      if (!proposal) continue;
      const target = `${proposal.unit.id}:${proposal.field}`;
      if (decision.decision === 'reject') {
        if (decision.supersededBy) {
          // Keep a rejected intermediate journal step as history only when
          // every subsequent step to the reviewed effective wording is exact
          // and independently approved.
          const steps = repairsByTarget.get(target) ?? [];
          const indexOfRejected = steps.findIndex((repair) => repair.id === proposal.id &&
            repair.status === 'applied' && repair.before === proposal.before && repair.after === proposal.after);
          const successors = steps.slice(indexOfRejected + 1);
          const last = successors.at(-1);
          let text = proposal.after;
          let valid = indexOfRejected >= 0 && last?.id === decision.supersededBy && last.after !== text;
          for (const successor of successors) {
            const authorization = authorizedRepairs.get(repairContract(successor.unit, successor.field,
              successor.before, successor.after, successor.reason));
            valid &&= successor.status === 'applied' && successor.before === text &&
              authorization === successor.id;
            text = successor.after;
          }
          if (!valid) {
            errors.push(`${prefix}${proposal.id} has no exact independently approved superseding chain to ${decision.supersededBy}`);
          } else {
            const repair = steps[indexOfRejected];
            reviewedHistoricalSteps.add(repair.id);
          }
          continue;
        }
        // A later review may correct a different defect in the same original
        // sentence; require its exact approved wording and reasoning.
        if ((repairsByTarget.get(target) ?? []).some((repair) =>
          repair.status === 'applied' && repair.before === proposal.before &&
          !reviews.slice(index + 1).some((later) => later.decisions.some((approval) => {
            if (approval.decision === 'reject') return false;
            const replacement = later.proposals.find((item) => item.id === approval.repairId);
            return replacement?.unit.id === proposal.unit.id && replacement.field === proposal.field &&
              replacement.before === repair.before &&
              (approval.decision === 'revise' ? approval.after : replacement.after) === repair.after &&
              approval.reason === repair.reason;
          }))
        )) {
          errors.push(`${prefix}rejected ${decision.repairId}, but it is applied`);
        }
        continue;
      }
      const expectedAfter = decision.decision === 'revise' ? decision.after : proposal.after;
      const applied = (repairsByTarget.get(target) ?? []).find((repair) =>
        repair.status === 'applied' &&
        repair.before === proposal.before &&
        repair.after === expectedAfter
      );
      if (!applied) {
        errors.push(`${prefix}does not match applied decision ${decision.repairId}`);
      } else if (applied.reason !== decision.reason) {
        errors.push(`${prefix}lost review reasoning for ${decision.repairId}`);
      }
    }
    for (const retraction of review.claimRetractions ?? []) {
      if (exactReviewedClaimMatches(extraction, retraction.claim).length > 0) {
        errors.push(`${prefix}retracted ${retraction.claim.id}, but its fact remains applied`);
      }
    }
    for (const revision of review.claimRevisions ?? []) {
      const replacementPresent = containsReviewedClaim(extraction, revision.after) ||
        supersededByLaterNameCorrection(revision.after, reviews.slice(index + 1).filter((later) =>
          !(pendingFingerprint && later.input.proposalsFingerprint === pendingFingerprint) &&
          !(later.reviewer?.agentId && later.reviewer.agentId === extraction.run?.agentId)), {
          book: document.book, chapter: document.chapter,
          present: (claim) => containsReviewedClaim(extraction, claim),
          applied: (claim) => exactReviewedClaimMatches(extraction, claim).length > 0,
        });
      if (exactReviewedClaimMatches(extraction, revision.before).length > 0) {
        errors.push(`${prefix}revised ${revision.before.id}, but its old fact remains applied`);
      }
      if (!replacementPresent) {
        errors.push(`${prefix}revised ${revision.before.id}, but its replacement fact is missing`);
      }
    }
    for (const addition of review.claimAdditions ?? []) {
      if (!containsReviewedClaim(extraction, addition.claim)) {
        errors.push(`${prefix}added ${addition.claim.id}, but its fact is missing`);
      }
    }
  }

  for (const repair of extraction.translationRepairs) {
    if (repair.status !== 'applied') continue;
    const contract = repairContract(repair.unit, repair.field, repair.before, repair.after, repair.reason);
    if (!authorizedRepairs.has(contract) && !reviewedHistoricalSteps.has(repair.id)) {
      errors.push(`applied ${repair.id} has no matching independent accept/revise authorization`);
    }
  }

  if (errors.length > 0) throw new EditorialDecisionValidationError(errors);
  return documentResult;
}

import { supersededByLaterNameCorrection } from './people-name-claim-correction.mjs';

function exactReviewedClaimMatches(extraction, reviewedClaim) {
  const reviewedCore = claimCoreContract(reviewedClaim);
  return extraction.claims.filter((claim) =>
    claimCoreContract(claim) === reviewedCore &&
    evidenceIncludes(claim.evidence, reviewedClaim.evidence)
  );
}

function nextPreservedClaimId(extraction) {
  const namespace = `${extraction.book}:${extraction.chapter}:c`;
  const used = new Set(extraction.claims.map((claim) => claim.id));
  let ordinal = Math.max(0, ...[...used]
    .filter((id) => id.startsWith(namespace))
    .map((id) => Number(id.slice(namespace.length)))
    .filter(Number.isInteger)) + 1;
  return () => {
    let id;
    do id = `${namespace}${String(ordinal++).padStart(4, '0')}`;
    while (used.has(id));
    used.add(id);
    return id;
  };
}

function nextPreservedMentionId(extraction) {
  const namespace = `${extraction.book}:${extraction.chapter}:m`;
  const used = new Set((extraction.mentions ?? []).map((mention) => mention.id));
  let ordinal = Math.max(0, ...[...used]
    .filter((id) => id.startsWith(namespace))
    .map((id) => Number(id.slice(namespace.length)))
    .filter(Number.isInteger)) + 1;
  return () => {
    let id;
    do id = `${namespace}${String(ordinal++).padStart(4, '0')}`;
    while (used.has(id));
    used.add(id);
    return id;
  };
}

function remapNestedPersonId(value, from, to) {
  if (value === from) return to;
  if (Array.isArray(value)) return value.map((item) => remapNestedPersonId(item, from, to));
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, remapNestedPersonId(item, from, to)]));
}

function claimNameValues(claim) {
  if (claim?.predicate !== 'name' || !claim.value || typeof claim.value !== 'object') return [];
  return ['zh', 'en', 'pinyin'].map((field) => claim.value[field]).filter((value) => typeof value === 'string' && value.length > 0);
}

function overlappingValues(left, right) {
  return left.some((value) => right.includes(value));
}

function sourceAnchoredReplacementPerson(extraction, priorExtraction, personId) {
  const priorNames = (priorExtraction?.claims ?? []).filter((claim) => claim.subject === personId && claim.predicate === 'name');
  const candidates = extraction.people.filter((person) => {
    const currentNames = extraction.claims.filter((claim) => claim.subject === person.localId && claim.predicate === 'name');
    return priorNames.some((prior) => currentNames.some((current) =>
      overlappingValues(prior.evidence ?? [], current.evidence ?? []) &&
      overlappingValues(claimNameValues(prior), claimNameValues(current))
    ));
  });
  return candidates.length === 1 ? candidates[0].localId : null;
}

export function preserveAppliedEditorialClaims(document, extraction, priorExtraction = null) {
  const result = editorialDocumentErrors(document);
  if (result.errors.length > 0) throw new EditorialDecisionValidationError(result.errors);
  const nextClaimId = nextPreservedClaimId(extraction);
  const nextMentionId = nextPreservedMentionId(extraction);
  const restoredPeople = new Set();
  let removed = 0;
  let restored = 0;

  const removeExact = (reviewedClaim) => {
    const matches = new Set(exactReviewedClaimMatches(extraction, reviewedClaim));
    if (matches.size === 0) return;
    extraction.claims = extraction.claims.filter((claim) => !matches.has(claim));
    removed += matches.size;
  };
  const restore = (reviewedClaim) => {
    if (containsReviewedClaim(extraction, reviewedClaim)) return;
    if (!extraction.people.some((person) => person.localId === reviewedClaim.subject)) {
      const replacementId = sourceAnchoredReplacementPerson(extraction, priorExtraction, reviewedClaim.subject);
      if (replacementId) {
        // Local ordinals change when a source-fresh extraction adds or drops other
        // people.  A unique shared source witness plus an explicit shared name is
        // strong enough to retain the reviewed local ID without guessing across a
        // same-name block.
        Object.assign(extraction, remapNestedPersonId(extraction, replacementId, reviewedClaim.subject));
      }
    }
    if (!extraction.people.some((person) => person.localId === reviewedClaim.subject)) {
      const priorPerson = priorExtraction?.people?.find((person) => person.localId === reviewedClaim.subject);
      if (!priorPerson) {
        throw new EditorialDecisionValidationError([
          `cannot preserve reviewed claim ${reviewedClaim.id}: subject ${reviewedClaim.subject} is missing`,
        ]);
      }
      // A current extractor may omit a sparse, one-surface person even though an
      // independently reviewed applied claim explicitly preserves that person's
      // attestation.  Retain the prior, evidence-backed record rather than silently
      // dropping the reviewed fact or guessing a replacement identity.
      extraction.people.push(structuredClone(priorPerson));
      restoredPeople.add(priorPerson.localId);
    }
    const claim = { ...structuredClone(reviewedClaim), id: nextClaimId() };
    extraction.claims.push(claim);
    restored += 1;
    if (claim.predicate !== 'name') return;
    const person = extraction.people.find((item) => item.localId === claim.subject);
    for (const field of ['en', 'zh', 'pinyin']) {
      if (typeof claim.value?.[field] === 'string' && claim.value[field].length > 0) {
        person.preferredNameSuggestion[field] = claim.value[field];
      }
    }
  };

  for (const review of editorialReviews(document)) {
    for (const retraction of review.claimRetractions ?? []) removeExact(retraction.claim);
    for (const revision of review.claimRevisions ?? []) {
      removeExact(revision.before);
      restore(revision.after);
    }
    for (const addition of review.claimAdditions ?? []) restore(addition.claim);
  }

  // A reviewed addition can be an attestation, date, or relationship rather than a
  // name or role.  A compact person record nevertheless requires its source-backed
  // identity skeleton.  Restore the prior name and role claims for a person that had
  // to be brought back above, without replacing any current evidence or inventing a
  // new identity.
  for (const personId of restoredPeople) {
    for (const priorClaim of priorExtraction?.claims ?? []) {
      if (priorClaim.subject !== personId || !['name', 'role'].includes(priorClaim.predicate)) continue;
      if (exactReviewedClaimMatches(extraction, priorClaim).length > 0) continue;
      extraction.claims.push({ ...structuredClone(priorClaim), id: nextClaimId() });
      if (priorClaim.predicate !== 'name') continue;
      const person = extraction.people.find((item) => item.localId === personId);
      for (const field of ['en', 'zh', 'pinyin']) {
        if (typeof priorClaim.value?.[field] === 'string' && priorClaim.value[field].length > 0) {
          person.preferredNameSuggestion[field] = priorClaim.value[field];
        }
      }
    }
    // The preserved record must remain reachable from its attested source surface.
    // Old candidate IDs are scanner artifacts, not evidence; carrying them across a
    // source-fresh packet could create a stale callback, so the preserved mention is
    // deliberately a direct source-backed link instead.
    for (const priorMention of priorExtraction?.mentions ?? []) {
      if (priorMention.person !== personId) continue;
      extraction.mentions ??= [];
      extraction.mentions.push({
        ...structuredClone(priorMention),
        id: nextMentionId(),
        candidateRefs: [],
      });
    }
  }
  extraction.people.sort((left, right) => left.localId.localeCompare(right.localId, 'en'));
  return { removed, restored };
}

export function validateEditorialDecisions(document, extraction, packet) {
  const allResults = editorialDocumentErrors(document);
  const errors = [...allResults.errors];
  const review = currentReview(document, extraction);
  if (!review) {
    errors.push('no review batch matches the current proposed repairs');
    throw new EditorialDecisionValidationError(errors);
  }
  const documentResult = singleEditorialDocumentErrors(review, { validateSchema: false });
  errors.push(...documentResult.errors);

  if (review.book !== extraction.book || review.chapter !== extraction.chapter) {
    errors.push(
      `decision scope ${review.book}/${review.chapter} does not match extraction ` +
      `${extraction.book}/${extraction.chapter}`,
    );
  }
  if (review.input?.chapterFingerprint !== packet.input.chapterFingerprint) {
    errors.push('chapter fingerprint does not match the current chapter');
  }
  const expectedProposals = proposalContracts(extraction);
  const expectedProposalFingerprint = proposalSetFingerprint(expectedProposals);
  if (
    review.input?.proposalsFingerprint !== expectedProposalFingerprint ||
    JSON.stringify(review.proposals) !== JSON.stringify(expectedProposals)
  ) {
    errors.push('proposal fingerprint does not match the current proposed repairs');
  }
  if (
    review.reviewer?.agentId &&
    extraction.run?.agentId &&
    review.reviewer.agentId === extraction.run.agentId
  ) {
    errors.push('the extraction agent cannot review its own editorial proposals');
  }

  const reviewedRepairs = [];
  for (const proposal of extraction.translationRepairs.filter((repair) => repair.status === 'proposed')) {
    const decision = documentResult.decisionById.get(proposal.id);
    if (!decision || decision.decision === 'reject') continue;
    const after = decision.decision === 'revise' ? decision.after : proposal.after;
    if (after === proposal.before) errors.push(`${proposal.id} reviewed replacement is identical to its original text`);
    reviewedRepairs.push({
      ...proposal,
      after,
      reason: decision.reason,
    });
  }

  const claimById = new Map(extraction.claims.map((claim) => [claim.id, claim]));
  const retractedClaimIds = new Set();
  for (const retraction of review.claimRetractions ?? []) {
    const current = claimById.get(retraction.claim.id);
    if (!current) {
      errors.push(`claim retraction refers to missing claim ${retraction.claim.id}`);
      continue;
    }
    if (JSON.stringify(current) !== JSON.stringify(retraction.claim)) {
      errors.push(`claim retraction contract is stale for ${retraction.claim.id}`);
    }
    const proposal = documentResult.proposalById.get(retraction.repairId);
    const expectedEvidence = `${extraction.book}:${extraction.chapter}:${proposal?.unit.id}`;
    if (!retraction.claim.evidence.includes(expectedEvidence)) {
      errors.push(
        `claim retraction ${retraction.claim.id} is not evidenced in repaired unit ${proposal?.unit.id}`,
      );
    }
    retractedClaimIds.add(retraction.claim.id);
  }

  const revisedClaims = new Map();
  for (const revision of review.claimRevisions ?? []) {
    const current = claimById.get(revision.before.id);
    if (!current) {
      errors.push(`claim revision refers to missing claim ${revision.before.id}`);
      continue;
    }
    if (JSON.stringify(current) !== JSON.stringify(revision.before)) {
      errors.push(`claim revision contract is stale for ${revision.before.id}`);
    }
    const proposal = documentResult.proposalById.get(revision.repairId);
    const expectedEvidence = `${extraction.book}:${extraction.chapter}:${proposal?.unit.id}`;
    if (!revision.before.evidence.includes(expectedEvidence)) {
      errors.push(
        `claim revision ${revision.before.id} is not evidenced in repaired unit ${proposal?.unit.id}`,
      );
    }
    revisedClaims.set(revision.before.id, structuredClone(revision.after));
  }

  const people = new Set(extraction.people.map((person) => person.localId));
  const addedClaims = [];
  for (const addition of review.claimAdditions ?? []) {
    const claim = addition.claim;
    if (claimById.has(claim.id)) {
      errors.push(`claim addition reuses existing claim ID ${claim.id}`);
      continue;
    }
    if (!people.has(claim.subject)) {
      errors.push(`claim addition ${claim.id} refers to missing subject ${claim.subject}`);
    }
    const proposal = documentResult.proposalById.get(addition.repairId);
    const expectedEvidence = `${extraction.book}:${extraction.chapter}:${proposal?.unit.id}`;
    if (!claim.evidence.includes(expectedEvidence)) {
      errors.push(
        `claim addition ${claim.id} is not evidenced in repaired unit ${proposal?.unit.id}`,
      );
    }
    addedClaims.push(structuredClone(claim));
  }

  if (errors.length > 0) throw new EditorialDecisionValidationError(errors);
  return {
    reviewedRepairs,
    decisions: documentResult.decisionById,
    retractedClaimIds,
    revisedClaims,
    addedClaims,
  };
}
