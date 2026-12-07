import {execFileSync} from 'node:child_process';
import {readFileSync,writeFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {join} from 'node:path';
import {loadProperNounMatcher} from './scripts/lib/people-candidates.mjs';
import {pinnedIdentityChapterContext} from './scripts/lib/people-pinned-identity-source.mjs';
import {assertDossierPrimaryWitness,DossierWitnessError} from './scripts/lib/people-identity-dossiers.mjs';
import {localNameKeys} from './scripts/lib/people-resolution.mjs';
const tmp=process.env.TMPDIR;
const plan=JSON.parse(readFileSync(join(tmp,'second-registry-35-chapter-replay-plan.json')));
const provider=JSON.parse(readFileSync(join(tmp,'second-registry-provider-authorship-census.json')));
const dateAudit=JSON.parse(readFileSync(join(tmp,'historical-frontier-protected-date-gate.json')));
const scopes=new Set(dateAudit.rows.filter(r=>r.passesPinnedDateGate&&r.group==='recoveredThirtyFive')
  .map(r=>r.scope).filter(scope=>provider.scopes.some(p=>p.scope===scope&&p.allReportPathsBound)));
if(scopes.size!==12)throw Error('Expected 12 scopes passing both chronology and authorship screens');
const matcher=loadProperNounMatcher();
const source=pinnedIdentityChapterContext(process.cwd(),dateAudit.base);
const repo='repos/GarrettPetersen/records-of-the-grand-historian';
const sha=b=>createHash('sha256').update(b).digest('hex');
const cache=new Map();
function chapter(book,num){
  const key=`${book}:${num}`;
  if(!cache.has(key)){
    const native=source.load(book,num,{properNounMatcher:matcher,strictAliasDispositions:false});
    cache.set(key,{people:native.localPeople,units:new Map(native.packet.units.map(u=>[`${key}:${u.id}`,u.zh]))});
  }
  return cache.get(key);
}
const output=[];
for(const owner of plan.assignments){
  const scope=`${owner.book}/${owner.chapter}`;
  if(!scopes.has(scope))continue;
  const reviewed=[];
  for(const artifact of owner.independentReports){
    const raw=execFileSync('gh',['api','-H','Accept: application/vnd.github.raw+json',`${repo}/contents/${artifact.path}?ref=${artifact.revision}`],{timeout:18000,maxBuffer:2*1024*1024});
    if(sha(raw)!==artifact.sha256)throw Error(`Archived report bytes changed for ${scope}`);
    const report=JSON.parse(raw);
    reviewed.push(...report.reviews);
  }
  if(reviewed.length!==owner.caseCount||new Set(reviewed.map(r=>r.caseId)).size!==owner.caseCount)throw Error(`Historical coverage changed for ${scope}`);
  const findings=[];
  for(const row of reviewed){
    if(row.verdict==='hold')continue;
    if(!Array.isArray(row.sourceWitnesses)||!row.sourceWitnesses.length){findings.push({caseId:row.caseId,reason:'missing primary witnesses'});continue;}
    const invalid=[];
    for(const witness of row.sourceWitnesses){
      let current;
      try{current=chapter(witness.book,witness.chapter);}
      catch(error){invalid.push({witness,reason:'Current witness chapter unavailable for bounded native preflight',detail:String(error.message).split('\n')[0]});continue;}
      const person=current.people.get(witness.localId);
      if(!person){invalid.push({witness,reason:'Exact source person unavailable on current master'});continue;}
      try{assertDossierPrimaryWitness(witness,person,current.units,localNameKeys,new Map(),current.people,null);}
      catch(error){if(!(error instanceof DossierWitnessError))throw error;invalid.push({witness,reason:error.message});}
    }
    if(invalid.length)findings.push({caseId:row.caseId,invalid});
  }
  output.push({scope,reviewedCases:reviewed.length,preservedOriginalHolds:owner.existingHoldCaseIds.length,
    casesRequiringCurrentWitnessOrAliasCheck:findings.length,findings});
}
const result={master:dateAudit.base,scopes:output,validatedSourceChapterCount:cache.size,
  scopeOfCheck:'Native Chinese witness/source-person verification without the current global canonical membership map. An existing canonical alias can still satisfy a flagged witness under full native composition. Case membership, publication and independent approval are outside this preflight.',nativeReuseGranted:false};
writeFileSync(join(tmp,'twelve-date-eligible-historical-primary-witness-preflight.json'),JSON.stringify(result,null,2)+'\n');
console.log(JSON.stringify(output.map(({findings,...row})=>row),null,2));
