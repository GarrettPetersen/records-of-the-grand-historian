import fs from 'node:fs';
import path from 'node:path';
import {isDeepStrictEqual} from 'node:util';
import {digest, ownerDirectory} from './people-chapter-owner.mjs';
import {contentUnits, validateUnitIds} from './people-content.mjs';
import {chapterIdentityCheckFields, chapterIdentityContracts, readChapterIdentityInventory} from './people-chapter-identity-draft.mjs';

function coverage(expected, recorded) {
  const remaining = new Set(expected);
  const seen = new Set();
  const discrepancies = [];
  for (const id of recorded) {
    if (typeof id !== 'string' || !id || id.length > 128) {
      discrepancies.push({kind:'invalid-id'});
      continue;
    }
    if (seen.has(id)) discrepancies.push({kind:'duplicate', id});
    else if (!remaining.delete(id)) discrepancies.push({kind:'unexpected', id});
    seen.add(id);
  }
  return {
    expected:expected.length,
    recorded:recorded.length,
    missing:remaining.size,
    gaps:Array.from(remaining,id=>({kind:'missing', id})).concat(discrepancies),
  };
}

function reportRows(report, field) {
  const rows = report[field];
  if (rows === undefined) return [];
  if (!Array.isArray(rows)) throw Error('Expected an array in /'+field);
  return rows;
}

function reviewCoverage(expected, report, field, direct=false) {
  const rows = reportRows(report,field);
  return {initialized:Object.hasOwn(report,field), ...coverage(expected,direct?rows:rows.map(row=>row?.id))};
}

function identityCoverage(contracts, report, field) {
  const result = reviewCoverage([...contracts.keys()],report,field);
  for (const row of reportRows(report,field)) {
    const contract = contracts.get(row?.id);
    if (contract && Object.entries(contract).some(([key,value])=>key!=='routing' && !isDeepStrictEqual(row[key],value))) {
      result.gaps.push({kind:'stale-record',id:row.id});
    }
  }
  return result;
}

// Compare recorded work to current job inputs without running a validator or writing a draft.
export function chapterCompleteness(root, id, role, {section, offset=0}={}) {
  const dir = ownerDirectory(root, id);
  const readBytes = name=>fs.readFileSync(path.join(dir,name+'.json'));
  const read = name=>JSON.parse(readBytes(name));
  const initial = readBytes('job');
  const job = JSON.parse(initial);
  const sourceBytes = readBytes('source'), extractionBytes = readBytes('extraction');
  const source = JSON.parse(sourceBytes), extraction = JSON.parse(extractionBytes);
  const units = contentUnits(source);
  validateUnitIds(units);
  const result = {revision:job.revision, status:job.status, approvalGranted:false,
    scope:'Recorded coverage and current input checks only. Independently check for omissions, source fidelity, and canonical accuracy.'};
  const sections = {};
  if (role === 'owner') {
    sections.sourceUnits = coverage(units.map(unit=>unit.id), job.coveredUnits);
    const fields = units.filter(unit=>unit.zh.trim()).flatMap(unit=>['en','literal'].map(field=>[unit,field]));
    const key = ([unit,field])=>unit.id+'/'+(field==='en'?'idiomatic':field);
    sections.englishFields = coverage(fields.map(key), fields.filter(([unit,field])=>unit[field].trim()).map(key));
    const validationPath = path.join(dir,'native-validation.json');
    const validation = fs.existsSync(validationPath) ? read('native-validation') : null;
    const current = validation?.sourceSha256===digest(sourceBytes) && validation.extractionSha256===digest(extractionBytes);
    result.nativeExtraction = {
      status:!validation?'missing':!current?'stale':validation.passed?'passed':'failed',
      action:current && validation.passed ? undefined : 'Run chapter_validate, or chapter_refresh_input after English changes.',
      errorCount:current && !validation.passed ? validation.errors?.length : undefined,
      errorArtifact:current && !validation.passed ? 'draft:native-validation' : undefined,
    };
    result.recordWith = {sourceUnits:'chapter_coverage',englishFields:'chapter_repair_batch'};
  } else {
    const packetId = kind=>job.reviewPacketArtifacts?.find(entry=>entry.kind===kind)?.id;
    const identityId = packetId('native-identity-inventory-and-reviewer-recording-contract');
    const dateId = packetId('native-date-packet');
    result.inventories = {identity:identityId??null, chronology:dateId??null};
    const identity = read('identity-review'), date = read('date-report');
    if (identityId) {
      const {inventory} = readChapterIdentityInventory(root,dir,job,identityId,source,extraction);
      for (const field of chapterIdentityCheckFields) {
        sections['identity.'+field] = identityCoverage(chapterIdentityContracts(inventory,field),identity,field);
      }
    }
    if (dateId) {
      const pin = job.artifacts.find(item=>item.id===dateId);
      if (!pin) throw Error('Current date packet is missing from the sealed artifact index');
      const file = path.resolve(root,pin.file);
      if (path.dirname(file)!==dir || fs.realpathSync(file)!==file) throw Error('Date packet must be sealed in this chapter job');
      const bytes = fs.readFileSync(file);
      if (bytes.length!==pin.bytes || digest(bytes)!==pin.sha256) throw Error('Sealed date packet changed');
      const packet = JSON.parse(bytes);
      const sourceSnapshot = units.map(({id,zh,en,literal,blockIndex})=>({id,zh,en,literal,blockIndex}));
      if (packet.book!==job.book || packet.chapter!==job.chapter ||
          packet.sourceHash!==digest(JSON.stringify(sourceSnapshot)) || packet.extractionHash!==digest(JSON.stringify(extraction))) {
        throw Error('Date packet does not match the current chapter source and extraction');
      }
      result.dateReportInputs = !date.sourceHash || !date.extractionHash ? 'missing' :
        date.sourceHash===packet.sourceHash && date.extractionHash===packet.extractionHash ? 'current' : 'stale';
      sections['date.reviewedUnits'] = reviewCoverage(packet.units.map(row=>row.id),date,'reviewedUnits',true);
      sections['date.itemChecks'] = reviewCoverage(packet.items.map(row=>row.id),date,'itemChecks');
      sections['date.personChecks'] = reviewCoverage(packet.people.map(row=>row.id),date,'personChecks');
    }
    result.recordWith = {identity:'chapter_identity_append', date:'chapter_patch or chapter_append on date-report'};
    result.currentBlockingFindings = job.findings.slice(job.reviewFindingStart??0).filter(finding=>
      finding.role==='reviewer' && ['repair-required','research-hold'].includes(finding.disposition)).length;
    result.missingReportAttribution = Object.entries({'identity-review':identity,'date-report':date,'input-seal':read('input-seal')})
      .filter(([,report])=>!job.reviewAgentId || report.reviewer?.agentId!==job.reviewAgentId).map(([name])=>name);
    result.reviewValidationRecorded = Object.keys(read('review-validation')).length>0;
    if (!identityId || !dateId) result.inventoryAction = 'Ask the host to check the missing inventory for a full review. Focused rechecks can use their sealed work order.';
  }
  if (!readBytes('job').equals(initial) || !readBytes('source').equals(sourceBytes) || !readBytes('extraction').equals(extractionBytes)) {
    throw Error('Chapter changed during the completeness check. Retry on the current revision.');
  }
  if (section!==undefined && !Object.hasOwn(sections,section)) throw Error('Unknown completeness section');
  if (!Number.isSafeInteger(offset) || offset<0 || (section===undefined && offset>0)) throw Error('Use a valid offset with a named section');
  result.sections = Object.fromEntries(Object.entries(sections).map(([name,{gaps,...counts}])=>
    [name,{...counts, gapCount:gaps.length, examples:gaps.slice(0,2)}]));
  if (section!==undefined) {
    const gaps = sections[section].gaps;
    const pageSize = 24;
    result.details = {section,offset,gaps:gaps.slice(offset,offset+pageSize),nextOffset:offset+pageSize<gaps.length?offset+pageSize:null};
  }
  return result;
}
