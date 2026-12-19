import { hasConcreteWesternChronology, temporalContainers } from './people-date-values.mjs';
import { personClaimReception } from './people-reception.mjs';

const proseWesternYear = /\b(?:AD|BC)\s+[1-9]\d*\b|\b[1-9]\d*\s+(?:AD|BC)\b/gu;

export function triageDateEvidence(packet, report) {
  if (report && (report.book !== packet.book || report.chapter !== packet.chapter ||
      report.sourceHash !== packet.sourceHash || report.extractionHash !== packet.extractionHash)) {
    throw new Error('Date evidence triage report must bind the exact chapter packet');
  }
  const units = new Map(packet.units.map((unit, index) => [unit.id, { unit, index }]));
  const reviews = new Map((report?.itemChecks ?? []).map(check => [check.id, check]));
  const reasonCounts = new Map();
  for (const { reason } of reviews.values()) reasonCounts.set(reason, (reasonCounts.get(reason) ?? 0) + 1);
  const dateLabels = new Map();
  const dated = [];
  const proseDateFindings = [];
  for (const item of packet.items) {
    const action = item.value?.action;
    if (item.predicate === 'event-participation' && personClaimReception(item) &&
        typeof action === 'string' && !hasConcreteWesternChronology(item.value)) {
      const years = [...new Set(action.match(proseWesternYear) ?? [])];
      if (years.length) proseDateFindings.push({
        itemId: item.id, personId: item.personId, action, years, citedUnits: item.evidence,
      });
    }
    const labels = new Set(temporalContainers(item.value).flatMap(value => {
      const label = value.sourceDate?.text?.trim();
      return label && (value.westernYear || value.westernInterval || value.westernBounds) ? [label] : [];
    }));
    for (const label of labels) {
      if (!dateLabels.has(label)) dateLabels.set(label, new Set());
      dateLabels.get(label).add(item.personId);
      dated.push({ item, label });
    }
  }
  const locations = new Map();
  const findings = [];
  for (const { item, label } of dated) {
    const cited = item.evidence.map(id => units.get(id));
    const hasDateText = cited.some(row => row?.unit.zh.includes(label));
    const hasPersonMention = item.evidence.some(id => packet.unitPeople[id]?.includes(item.personId));
    const sharesCitedUnit = cited.some(row => row?.unit.zh.includes(label) &&
      packet.unitPeople[row.unit.id]?.includes(item.personId));
    if (sharesCitedUnit) continue;
    if (!locations.has(label)) locations.set(label, [...units.values()].filter(row => row.unit.zh.includes(label)));
    const reference = cited.find(Boolean)?.index ?? 0;
    const nearbyDateUnits = locations.get(label).slice().sort((a, b) =>
      Math.abs(a.index - reference) - Math.abs(b.index - reference) || a.index - b.index
    ).slice(0, 3).map(({ unit }) => unit.id);
    const review = reviews.get(item.id);
    findings.push({ itemId: item.id, personId: item.personId, predicate: item.predicate,
      sourceDate: label, claimedValue: item.value, citedUnits: item.evidence, hasDateText, hasPersonMention,
      nearbyDateUnits, peopleUsingDateText: dateLabels.get(label).size,
      ...(review ? { verdict: review.verdict, reportedEvent: review.event, identicalReasonCount: reasonCounts.get(review.reason) } : {}) });
  }
  return { book: packet.book, chapter: packet.chapter, sourceHash: packet.sourceHash, extractionHash: packet.extractionHash,
    datedClaims: new Set(dated.map(({ item }) => item.id)).size, findings, proseDateFindings };
}
