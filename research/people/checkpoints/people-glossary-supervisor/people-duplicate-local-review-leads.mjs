/**
 * Find explicit name claims whose same-unit bilingual mention is already
 * assigned to another local person. These are review leads only.
 */
export function duplicateLocalReviewLeads({ book, chapter, claims, mentions }) {
  const mentionOwners = new Map();
  const chineseByUnitAndOwner = new Map();
  const key = (...parts) => JSON.stringify(parts);

  for (const { person, unit, spans } of mentions) {
    const bagKey = key(unit.id, person);
    const names = chineseByUnitAndOwner.get(bagKey) ?? new Set();
    for (const { exact } of spans.zh) names.add(exact);
    chineseByUnitAndOwner.set(bagKey, names);
    for (const { exact } of spans.en) {
      const nameKey = key(unit.id, exact);
      const owners = mentionOwners.get(nameKey) ?? new Set();
      owners.add(person);
      mentionOwners.set(nameKey, owners);
    }
  }

  const leads = [];
  const prefix = book + ':' + chapter + ':';
  for (const { id, predicate, certainty, subject, value, evidence } of claims) {
    if (predicate !== 'name' || certainty !== 'explicit'
      || typeof value.en !== 'string' || !value.en.trim()
      || typeof value.zh !== 'string' || [...value.zh.trim()].length < 2) continue;
    for (const witness of evidence) {
      if (!witness.startsWith(prefix)) continue;
      const unit = witness.slice(prefix.length);
      const owners = mentionOwners.get(key(unit, value.en));
      if (!owners || owners.size !== 1 || owners.has(subject)) continue;
      const [linked] = owners;
      const chineseOptions = [...(chineseByUnitAndOwner.get(key(unit, linked)) ?? [])];
      const chineseMatch = chineseOptions.find(exact => exact === value.zh)
        ?? (value.kind === 'temple-name' ? chineseOptions.find(exact => exact.startsWith(value.zh)) : undefined);
      if (chineseMatch) {
        leads.push({ claim: id, unit, subject, linked, en: value.en, claimedZh: value.zh, linkedZh: chineseMatch });
      }
    }
  }
  return leads;
}
