import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { assertDossierPrimaryWitness, DossierWitnessError } from './scripts/lib/people-identity-dossiers.mjs';
import { localNameKeys } from './scripts/lib/people-resolution.mjs';
import { pinnedIdentityChapterContext } from './scripts/lib/people-pinned-identity-source.mjs';
import { loadProperNounMatcher } from './scripts/lib/people-candidates.mjs';

const root='data/people/generated/chapter-owners/coordinator-six-retained-identity-20261207';
const temp=process.env.TMPDIR;
const audit=JSON.parse(readFileSync(join(temp,'six-retained-case-local-native-reconciliation.json')));
const read=file=>JSON.parse(readFileSync(join(root,file)));
const unique=list=>[...new Set(list)];
const output=[];
const scopedCache=new Map();
const native=pinnedIdentityChapterContext(process.cwd(),audit.master);
const properNounMatcher=loadProperNounMatcher();
function expandedPeople(book,chapter,people){
  const scope=`${book}:${chapter}`;
  if(!scopedCache.has(scope))scopedCache.set(scope,native.load(book,chapter,{properNounMatcher,strictAliasDispositions:false}).localPeople);
  return new Map([...scopedCache.get(scope),...people]);
}
for(const chapter of audit.rows){
  const stem=chapter.scope.replace('/','-');
  const original=read(`native-reuse-${stem}.json`);
  const base=`verified-evidence/${stem}`;
  const packetBytes=readFileSync(join(root,base,'source-review-packet.json'));
  const receipt=read(`${base}/preparation-receipt.json`);
  const packet=JSON.parse(packetBytes);
  const sourcePacketDigest=createHash('sha256').update(packetBytes).digest('hex');
  if(sourcePacketDigest!==receipt.sourcePacketSha256||original.plan.fingerprint!==packet.plan.fingerprint){
    throw Error(`Changed scoped packet for ${chapter.scope}`);
  }
  const view=read(`${base}/accepted-scope-view.json`);
  const canonical=new Map(Object.entries(view.localPersonMap));
  const people=new Map(packet.people.map(p=>[p.localId,p]));
  const sourceUnits=new Map(packet.units.map(u=>[`${u.book}:${u.chapter}:${u.id}`,u.zh]));
  const unitRows=new Map(packet.units.map(u=>[`${u.book}:${u.chapter}:${u.id}`,u]));
  const candidates=new Map(packet.plan.cases.map(c=>[c.id,c]));
  const prior=new Map();
  for(const component of original.components) for(const row of JSON.parse(component.reportText).reviews) prior.set(row.caseId,row);
  const witnessesByCase=new Map();
  for(const failure of original.quoteFailures){
    if(!witnessesByCase.has(failure.caseId))witnessesByCase.set(failure.caseId,[]);
    witnessesByCase.get(failure.caseId).push(failure.witness);
  }
  const witnessCaseIds=new Set(chapter.invalidated.filter(row=>row.reason.startsWith('Invalid primary Chinese identity evidence:')).map(row=>row.caseId));
  const cases=[];
  for(const caseId of chapter.stillNeedsReview){
    const item=candidates.get(caseId), old=prior.get(caseId);
    if(!item||!old)throw Error(`Missing case evidence ${caseId}`);
    const failures=witnessesByCase.get(caseId)??[];
    const nameEvidence=new Map();
    const [sourceBook,sourceChapter]=chapter.scope.split('/');
    const fullPeople=expandedPeople(sourceBook,sourceChapter,people);
    const context=new Map();
    const offers=[];
    for(const localId of unique([...item.localPeople,item.canonicalMembership.anchorLocalId])){
      const person=people.get(localId);
      if(!person)throw Error(`Missing scoped person ${localId}`);
      const {book,chapter}=person;
      const prefix=`${book}:${chapter}:`;
      const rejectedUnits=new Set(failures.filter(row=>row.localId===localId).map(row=>row.unitId));
      const units=unique([...rejectedUnits,...person.claims.flatMap(c=>c.evidence.map(key=>key.slice(prefix.length)))]);
      const inText=person.mentions.flatMap(m=>(m.spans.zh??[]).map(span=>({unitId:m.unit.id,quote:span.exact})));
      const possible=[...old.sourceWitnesses.filter(row=>row.localId===localId),
        ...inText.filter(row=>rejectedUnits.has(row.unitId)),...inText,
        ...units.flatMap(unitId=>{const quote=sourceUnits.get(prefix+unitId);return quote&&quote.length<=360?[{unitId,quote}]:[];})];
      const seen=new Set(), accepted=[];
      for(const {unitId,quote} of possible){
        const signature=JSON.stringify([unitId,quote]);
        if(seen.has(signature))continue;
        seen.add(signature);
        const witness={localId,book,chapter,unitId,quote};
        try{assertDossierPrimaryWitness(witness,person,sourceUnits,localNameKeys,nameEvidence,fullPeople,canonical);}
        catch(error){if(!(error instanceof DossierWitnessError))throw error;continue;}
        accepted.push(witness);
        const unitKey=prefix+unitId;
        const unit=unitRows.get(unitKey);
        context.set(unitKey,{book,chapter,unitId,zh:unit.zh});
        if(accepted.length===2)break;
      }
      offers.push({localId,preferredName:person.preferredNameSuggestion,acceptedNativeWitnessOptions:accepted});
    }
    cases.push({caseId,reason:witnessCaseIds.has(caseId)?'prior-primary-witness-rejected':old.verdict==='hold'?'retained-hold':'assignment-contract-changed',
      canonicalPersonId:item.canonicalPersonId,canonicalMembership:item.canonicalMembership,
      priorVerdict:old.verdict,priorReviewReason:old.reason,rejectedWitnesses:failures,offers,primaryContext:[...context.values()],
      everyRequiredPersonHasOffer:offers.every(person=>person.acceptedNativeWitnessOptions.length>0),independentReviewStillRequired:true});
  }
  const result={scope:chapter.scope,sourcePacketSha256:sourcePacketDigest,planFingerprint:packet.plan.fingerprint,cases,
    noApprovalsGranted:true,requiresReview:'The independent reviewer chooses a primary witness for every required person, confirms the full assignment, and explains the decision from source. For actual holds, preserve the original decision until its normal source and same-reviewer resolution succeeds.'};
  writeFileSync(join(temp,`retained-witness-offers-${stem}.json`),JSON.stringify(result,null,2)+'\n');
  output.push({scope:chapter.scope,cases:cases.length,priorWitnessCases:cases.filter(row=>row.reason==='prior-primary-witness-rejected').length,
    readyWitnessCaseOffers:cases.filter(row=>row.reason==='prior-primary-witness-rejected'&&row.everyRequiredPersonHasOffer).length,
    allCasesWithOffers:cases.filter(row=>row.everyRequiredPersonHasOffer).length,missing:cases.flatMap(row=>row.offers.filter(p=>!p.acceptedNativeWitnessOptions.length).map(p=>({caseId:row.caseId,localId:p.localId}))),
    sourcePacketSha256:sourcePacketDigest});
}
const result={master:audit.master,scopes:output,approvalGranted:false};
writeFileSync(join(temp,'retained-witness-offer-preflight-summary.json'),JSON.stringify(result,null,2)+'\n');
console.log(JSON.stringify(result,null,2));
