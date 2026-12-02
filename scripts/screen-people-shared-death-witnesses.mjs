#!/usr/bin/env node
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { REPO_ROOT, sha256 } from './lib/people-content.mjs';
import { dateAuditItems } from './lib/people-date-audit.mjs';
import { gitIdentitySnapshot } from './lib/people-pinned-identity-source.mjs';

export function sharedDeathWitnesses(extraction, audit) {
  if (audit.status !== 'audited' || audit.extractionHash !== sha256(JSON.stringify(extraction))) {
    throw new Error('Screen requires an audited report pinned to the extraction');
  }
  const witnessed = new Set();
  if (extraction.schemaVersion === 2) {
    for (const [person, , language, , occurrences] of extraction.surfaces) {
      if (language === 'zh') for (const [unit] of occurrences) witnessed.add(`${person}/${unit}`);
    }
  } else {
    for (const mention of extraction.mentions) {
      if (mention.language === 'zh') witnessed.add(`${mention.person}/${mention.unit.id.split(':').at(-1)}`);
    }
  }
  const reviewed = new Map(audit.itemChecks.filter(check => check.verdict === 'supported').map(check => [check.id, check]));
  const groups = new Map();
  for (const item of dateAuditItems(extraction).items) {
    if (item.predicate !== 'death' || item.certainty === 'explicit') continue;
    const units = new Set(reviewed.get(item.id)?.evidence.map(citation => citation.unit));
    if (units.size !== 1) continue;
    const [unit] = units;
    if (witnessed.has(`${item.personId}/${unit}`)) continue;
    if (!groups.has(unit)) groups.set(unit, []);
    groups.get(unit).push({ claimId: item.id, personId: item.personId, value: item.value });
  }
  return [...groups].flatMap(([unit, claims]) => {
    const subjects = new Set(claims.map(claim => claim.personId)).size;
    return subjects >= 3 ? [{ unit, subjects, claims }] : [];
  });
}

export function validateSharedDeathWitnesses(extraction, audit) {
  const findings = sharedDeathWitnesses(extraction, audit);
  if (!findings.length) return;
  const witnesses = findings.map(({ unit, claims }) =>
    `${unit} (${claims.map(({ claimId, personId }) => `${claimId}/${personId}`).join(', ')})`);
  throw new Error(`Sole unnamed witness for multiple inferred deaths at ${witnesses.join('; ')}. Review the Chinese evidence connecting each person to the dated event.`);
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  const { values } = parseArgs({ options: {
    revision: { type: 'string' }, chapter: { type: 'string', multiple: true },
    'fail-on-findings': { type: 'boolean' },
  } });
  const snapshot = gitIdentitySnapshot(REPO_ROOT, values.revision);
  const scopes = values.chapter ?? [...snapshot.files.keys()].flatMap(file => {
    const match = /^data\/people\/identity-reviews\/([a-z0-9_-]+\/\d{3})\.json$/u.exec(file);
    return match ? [match[1]] : [];
  });
  if (!scopes.length || scopes.some(scope => !/^[a-z0-9_-]+\/\d{3}$/u.test(scope))) {
    throw new Error('Supply at least one canonical book/chapter scope or a revision with identity reviews');
  }
  const findings = [];
  for (const scope of new Set(scopes)) {
    const extraction = snapshot.json(`data/people/extractions/${scope}.json`);
    const audit = snapshot.json(`data/people/date-audits/${scope}.json`);
    findings.push(...sharedDeathWitnesses(extraction, audit).map(finding => ({ scope, ...finding })));
  }
  console.log(JSON.stringify({ revision: snapshot.revision, scopesChecked: new Set(scopes).size, findings }, null, 2));
  if (findings.length && values['fail-on-findings']) process.exitCode = 1;
}
