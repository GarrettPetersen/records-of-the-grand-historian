import { buildDateAuditPacket, dateAuditReferencesCurrent, validateNewDateAuditReport } from './people-date-audit.mjs';
import { validateSharedDeathWitnesses } from '../screen-people-shared-death-witnesses.mjs';
import { extractionPath, readJson } from './people-content.mjs';

export function assertPeopleReleaseChronology(book, chapter, report) {
  const extraction = readJson(extractionPath(book, chapter));
  validateNewDateAuditReport(report, buildDateAuditPacket(book, chapter, { extraction }));
  if (!dateAuditReferencesCurrent(report)) {
    throw new Error('Independent date reference changed or quotation is unsupported');
  }
  validateSharedDeathWitnesses(extraction, report);
}
