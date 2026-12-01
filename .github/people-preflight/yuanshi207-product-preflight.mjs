import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {load} from 'cheerio';
import {loadValidatedPeopleChapter} from '../../scripts/lib/people-validated-chapter.mjs';
import {loadProperNounMatcher} from '../../scripts/lib/people-candidates.mjs';
import {loadCurrentIdentityEvidence} from '../../scripts/lib/people-identity-evidence.mjs';
import {chapterIdentityInputs,validateChapterIdentityBundle,applyReviewedIdentityUncertainty} from '../../scripts/lib/people-chapter-identity.mjs';
import {projectQualifiedPeopleProduct} from '../../scripts/lib/people-product-inputs.mjs';
import {chapterPeopleContext,indexNestedNameLinks,renderUnitWithPeople} from '../../scripts/lib/people-site.mjs';
import {generatePersonHtml} from '../../scripts/generate-people-pages.mjs';
import {renderEbookGlossaryShard,ebookPersonAnchor} from '../../scripts/lib/ebook-people-render.mjs';
import {planEbookContentDocuments} from '../../scripts/lib/ebook-content-layout.mjs';
import {dateAuditStatus,buildDateAuditPacket,validateNewDateAuditReport,dateAuditReferencesCurrent} from '../../scripts/lib/people-date-audit.mjs';
import {assertChapterGates} from '../../scripts/lib/people-qualified-scope.mjs';
import {peopleDigest} from '../../scripts/lib/people-identity-seal.mjs';

const matcher=loadProperNounMatcher(),cache=new Map(),reports=[];
const out=process.env.RUNNER_TEMP;
for(const [book,chapter,expected] of [['yuanshi','207',84]]){
  const scope={book,chapter};
  const read=file=>JSON.parse(fs.readFileSync(file,'utf8'));
  const bundle=read(`data/people/identity-reviews/${book}/${chapter}.json`);
  const own=loadValidatedPeopleChapter(book,chapter,{properNounMatcher:matcher});
  const date=read(`data/people/date-audits/${book}/${chapter}.json`);
  validateNewDateAuditReport(date,buildDateAuditPacket(book,chapter));
  assert(dateAuditReferencesCurrent(date));
  assertChapterGates(own.extraction,read('data/people/config.json').promptVersion,dateAuditStatus(book,chapter),read(`data/people/editorial-decisions/${book}/${chapter}.json`));
  const inputs=chapterIdentityInputs(book,chapter);
  assert.deepEqual(inputs,bundle.plan.inputs);
  const sources=loadCurrentIdentityEvidence(bundle,own,matcher,cache);
  const localPersonMap=new Map(),canonicalByKnownId=new Map();
  // Membership comes from the exact already native-recorded current plan.
  // This replay checks source and rendering; it does not choose production URLs.
  for(const row of bundle.plan.cases){
    canonicalByKnownId.set(row.canonicalPersonId,row.canonicalPersonId);
    for(const id of row.canonicalMembership.protectedLocalPeople){
      if(localPersonMap.has(id))assert.equal(localPersonMap.get(id),row.canonicalPersonId);
      localPersonMap.set(id,row.canonicalPersonId);
    }
  }
  const cert=validateChapterIdentityBundle({localPersonMap,canonicalByKnownId},sources,scope,bundle,inputs);
  assert.equal(cert.retained.length,expected);
  const scoped=new Map();
  for(const id of own.localPeople.keys()){
    const canonical=localPersonMap.get(id);
    assert(canonical);
    if(!scoped.has(canonical))scoped.set(canonical,[]);
    scoped.get(canonical).push(id);
  }
  const seed={currentPromptVersion:own.extraction.run.promptVersion,generatedAt:'2026-11-30T00:00:00Z',
    localPersonMap:Object.fromEntries(localPersonMap),people:[...scoped].map(([id,localPeople])=>
      ({id,slug:id.toLowerCase().replace('_','-'),localPeople,retiredIds:[]}))};
  const projected=projectQualifiedPeopleProduct({localPeople:own.localPeople,chapters:[own]},seed,[cert]);
  applyReviewedIdentityUncertainty(projected.catalog,[cert]);
  const {catalog,siteIndex}=projected;
  const peopleById=new Map(catalog.people.map(person=>[person.id,person]));
  const familyEdgesById=new Map(catalog.familyEdges.map(edge=>[edge.id,edge]));
  const context={active:true,preview:false,catalog,siteIndex,peopleById,familyEdgesById,nestedNameLinks:indexNestedNameLinks(catalog.people)};
  const chapterContext=chapterPeopleContext(context,book,chapter);
  assert(chapterContext);
  const data=read(`data/${book}/${chapter}.json`);
  const glossaryFile='glossary-001.xhtml';
  const layout=planEbookContentDocuments([{chapter,data}],{hasAbout:false,peopleActive:true,peopleShards:1});
  const state={book,people:catalog.people,chapterIds:new Set([chapter]),familyPeopleById:peopleById,
    fileByPersonId:new Map(catalog.people.map(person=>[person.id,glossaryFile])),certificate:{kind:'bounded-render-preflight'}};
  const gloss=renderEbookGlossaryShard({number:1,people:catalog.people},state,new Map([[chapter,data.meta.title?.en||chapter]]),layout,new Map([[chapter,data]]));
  const $=load(gloss,{xmlMode:true});
  assert.equal($('.glossary-entry').length,catalog.people.length);
  const profileCounts={zh:0,en:0};
  for(const person of catalog.people){
    const html=load(generatePersonHtml(person,context));
    assert.equal(html('h1').length,1);
    assert.equal($(`[id="${ebookPersonAnchor(person.id)}"]`).length,1);
    for(const reference of person.references){
      for(const lang of reference.languages){
        const href=`../${book}/${chapter}.html#${lang}-${reference.unitId}`;
        assert(html(`a.person-reference-${lang}[href="${href}"]`).length>0);
        profileCounts[lang]++;
      }
    }
  }
  const linked={zh:0,en:0};
  for(const unit of own.packet.units){
    for(const language of ['zh','en']){
      const html=load(renderUnitWithPeople({unitId:unit.id,text:unit[language],language,chineseWordSpans:false,chapterContext}));
      linked[language]+=html('a[data-person-id],a[data-nested-person-id]').length;
    }
  }
  const removed=['p010','p011','p013','p014','p015','p016','p018','p019','p020','p021','p022'];
  const retained=['p006','p009','p012','p017'];
  const deaths=own.raw.claims.filter(row=>row[1]==='death');
  assert(removed.every(id=>!deaths.some(c=>c[0]===id)),'Unsupported executions must be absent');
  for(const id of retained){
    const matches=deaths.filter(row=>row[0]===id);
    assert.equal(matches.length,1);
    assert(!matches[0][2].dateContext?.sourceDate?.text.includes('九月四日'));
  }
  assert.equal(own.raw.claims[282][2].dateContext.sourceDate.dayOfMonth,4);
  assert.equal(own.raw.claims[191][2].sourceDate.text,'伏誅');
  const asan=peopleById.get(localPersonMap.get('yuanshi:207:p015'));
  const asanHtml=load(generatePersonHtml(asan,context));
  assert(asanHtml('a.person-reference-zh[href="../yuanshi/207.html#zh-s0094"]').length>0);
  assert(asanHtml('a.person-reference-en[href="../yuanshi/207.html#en-s0094"]').length>0);
  assert(!asanHtml.text().includes('Executed with Tie Shi faction'));
  reports.push({scope,inputs,reviewedCases:cert.retained.length,profileBacklinks:profileCounts,
    scopedChapterLinks:linked,people:catalog.people.length,ebookGlossary:peopleDigest(gloss)});
  console.log(JSON.stringify(reports.at(-1)));
}
fs.writeFileSync(path.join(out,'yuanshi207-product-preflight.json'),JSON.stringify({revision:process.env.TARGET,
  kind:'bounded-render-preflight',productionUrlsVerified:false,dataQualified:false,livePublished:false,reports},null,2)+'\n',{flag:'wx'});
