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
import {renderEbookGlossaryShard,ebookPersonAnchor,buildEbookPeople,ebookPersonHref} from '../../scripts/lib/ebook-people-render.mjs';
import {planEbookContentDocuments} from '../../scripts/lib/ebook-content-layout.mjs';
import {dateAuditStatus,buildDateAuditPacket,validateNewDateAuditReport,dateAuditReferencesCurrent} from '../../scripts/lib/people-date-audit.mjs';
import {assertChapterGates} from '../../scripts/lib/people-qualified-scope.mjs';
import {peopleDigest} from '../../scripts/lib/people-identity-seal.mjs';

const matcher=loadProperNounMatcher(),cache=new Map(),reports=[];
const out=process.env.RUNNER_TEMP;
for(const [book,chapter,expectedCases] of [['jinshu','056',154]]){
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
  assert.equal(cert.retained.length,expectedCases);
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

  const ebook=buildEbookPeople(context,{book,chapters:[chapter]});
  assert(ebook.ready&&ebook.people.length===154);
  assert.equal(own.localPeople.size,154);
  const ebookChapter=ebook.chapterContexts.get(chapter);
  const expected=[["p010","zh","楚","s0267",1],["p097","zh","濟","s0280",2],["p016","en","Sun Tong","s0291",1],["p017","en","Sun Chuo","s0301",1],["p099","zh","山濤","s0304",1],["p017","en","Chuo","s0307",2],["p104","zh","鑿齒","s0317",1],["p107","zh","溫","s0360",1],["p107","zh","溫","s0362",1],["p017","zh","興公","s0364",1],["p017","zh","綽","s0364",1],["p017","zh","綽","s0366",2],["p017","zh","綽","s0367",1],["p017","zh","綽","s0380",1],["p017","zh","綽","s0382",1],["p001","zh","江統","s0370",1],["p004","zh","虨","s0374",1],["p005","zh","惇","s0375",1],["p010","zh","孫楚","s0377",1],["p092","zh","苞","s0379",1],["p001","zh","應元","s0383",1],["p010","zh","子荊","s0383",1],["p017","en","Xinggong","s0364",1]];
  const select=(personId,selector,doc)=>doc(selector+'[data-person-id="'+personId+'"]').toArray().map(a=>doc(a).text());
  function render(unitId,language,selected){
    const unit=own.packet.units.find(u=>u.id===unitId);
    assert(unit);
    return load(renderUnitWithPeople({unitId,text:unit[language],language,chineseWordSpans:false,
      chapterContext:selected,hrefForPerson:({personId})=>ebookPersonHref(ebook,personId)}));
  }
  for (const [local,language,label,unitId,count] of expected) for(const selected of [chapterContext,ebookChapter]){
    const personId=localPersonMap.get('jinshu:056:'+local);
    assert(personId);
    assert(select(personId,'a',render(unitId,language,selected)).filter(text=>text===label).length>=count,
      'Missing restored mention '+[local,language,label,unitId].join(' '));
  }
  const xiJian=localPersonMap.get('jinshu:056:p073');
  for(const [lang,correct,excluded] of [['en','Xi Jian',['Gaoping','worthy and excellent']],['zh','郗鑒',['高平','賢良']]]){
    for(const selected of [chapterContext,ebookChapter]){
      const labels=select(xiJian,'a',render('s0181',lang,selected));
      assert(labels.includes(correct));
      assert(!excluded.some(label=>labels.includes(label)));
    }
  }
  const proof={restoredOccurrenceCount:expected.reduce((sum,entry)=>sum+entry[4],0),xiJianPlaceAndCategoryLinkRemoved:true};
  reports.push({scope,inputs,reviewedCases:cert.retained.length,people:catalog.people.length,
    reviewedLocalPeople:own.localPeople.size,profileBacklinks:profileCounts,scopedChapterLinks:linked,
    ebookExpectedEnglishLinks:ebook.expectedMentionLinks,ebookGlossary:peopleDigest(gloss),nestedLinkVerification:proof});
  console.log(JSON.stringify(reports.at(-1)));
}
fs.writeFileSync(path.join(out,'jinshu056-product-preflight.json'),JSON.stringify({revision:process.env.TARGET,
  kind:'bounded-render-preflight',productionUrlsVerified:false,dataQualified:false,livePublished:false,reports},null,2)+'\n',{flag:'wx'});
