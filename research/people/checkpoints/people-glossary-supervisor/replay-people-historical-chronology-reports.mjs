import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { createHash } from 'node:crypto';

const [indexFile, outputFile, root, runtime] = process.argv.slice(2);
const index = JSON.parse(readFileSync(indexFile));
const repo = process.env.PEOPLE_REPO_ROOT;
if (repo !== root) throw new Error('A pinned shared source root is required');
const git = (...args) => execFileSync('git', ['-C',root,...args], { encoding:'utf8',maxBuffer:6*1024*1024 });
const base=index.frontierBase;
if (git('rev-parse','HEAD').trim()!==base) throw new Error('Shared master changed before the audit');
const trackedChanges = () => git('status','--porcelain','--','data').trimEnd();
const status = trackedChanges();
const dirty=new Set(status.split('\n').filter(Boolean).map(line=>line.slice(3)));
const pinned = module => import(pathToFileURL(runtime+'/scripts/'+module+'.mjs'));
const { buildDateAuditPacket, validateNewDateAuditReport, dateAuditReferencesCurrent }=await pinned('lib/people-date-audit');
const { validateSharedDeathWitnesses }=await import(pathToFileURL(root+'/scripts/screen-people-shared-death-witnesses.mjs'));
if (git('status','--porcelain','--','scripts/screen-people-shared-death-witnesses.mjs').trim() ||
    git('diff','--name-only',base,'--','scripts/screen-people-shared-death-witnesses.mjs').trim()) {
  throw new Error('Shared death-witness validator differs from the pinned base');
}
const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const rows = [];
let seenScope = null;
let current;
for(const lookup of index.auditedRecords) {
  const scope=lookup.scope;
  const [book,chapter]=scope.split('/');
  if(seenScope!==scope) {
    seenScope=scope;
    current=null;
    const extractionFile='data/people/extractions/'+scope+'.json';
    try{
      if (dirty.has('data/'+scope+'.json') || dirty.has(extractionFile)) throw new Error('Unpublished source or extraction edits exist');
      const extraction=JSON.parse(readFileSync(root+'/'+extractionFile));
      const packet=buildDateAuditPacket(book,chapter,{extraction});
      current={packet,extraction};
    }catch(error){rows.push({scope,scopeHold:error.message});}
  }
  if(!current) continue;
  const {packet,extraction}=current;
  if(lookup.sourceHash!==packet.sourceHash || lookup.extractionHash!==packet.extractionHash){
    rows.push({scope,blob:lookup.blob,matchesCurrentInput:false,sourceSame:lookup.sourceHash===packet.sourceHash,extractionSame:lookup.extractionHash===packet.extractionHash});
    continue;
  }
  const raw=git('cat-file','blob',lookup.blob);
  if(digest(raw)!==lookup.reportSha256) throw new Error('Historical report digest changed');
  const report=JSON.parse(raw);
  let passes=true,error=null;
  try {
    validateNewDateAuditReport(report,packet);
    for(const ref of report.references??[]) if(ref.kind!=='external' && dirty.has('data/'+ref.book+'/'+ref.chapter+'.json')) {
      throw new Error('A referenced chapter has unpublished host edits');
    }
    if(!dateAuditReferencesCurrent(report)) throw new Error('Independent date reference changed or quotation is unsupported');
    validateSharedDeathWitnesses(extraction,report);
  } catch(failure){passes=false;error=failure.message;}
  rows.push({...lookup,matchesCurrentInput:true,passesCurrentGate:passes,reason:error,
    extractorAgentId:packet.extractor?.agentId??null,fullProviderIndependenceProven:false});
}
if(git('rev-parse','HEAD').trim()!==base || trackedChanges()!==status) throw new Error('Shared source state moved during the audit');
const report={base,refsScanned:index.refsScanned,recordsScanned:index.recordsScanned,auditedRecords:index.auditedRecords.length,
    exactCurrentGatePasses:rows.filter(x=>x.passesCurrentGate).length,publicationApprovalGranted:false,rows};
writeFileSync(outputFile,JSON.stringify(report,null,2)+'\n');
console.log(JSON.stringify({refsScanned:report.refsScanned,recordsScanned:report.recordsScanned,
    exactMatches:rows.filter(r=>r.matchesCurrentInput).length,passes:rows.filter(r=>r.passesCurrentGate).map(r=>({scope:r.scope,blob:r.blob,availableFrom:r.availableFrom[0]}))},null,2));
