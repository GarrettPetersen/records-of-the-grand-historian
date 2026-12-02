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
import {peopleDigest} from '../../scripts/lib/people-identity-seal.mjs';

if (process.env.TARGET !== 'jiuwudaishi062-display-only') throw new Error('Unexpected preflight mode');
const matcher=loadProperNounMatcher(),cache=new Map(),reports=[];
const out=process.env.RUNNER_TEMP;
for(const [book,chapter,expected] of [['jiuwudaishi','062',92]]){
  const scope={book,chapter};
  const read=file=>JSON.parse(fs.readFileSync(file,'utf8'));
  const bundle=read(`data/people/identity-reviews/${book}/${chapter}.json`);
  const own=loadValidatedPeopleChapter(book,chapter,{properNounMatcher:matcher});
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
  const projected=projectQualifiedPeopleProduct({localPeople:own.localPeople,chapters:[own]},seed,[cert],{ebookBook:book});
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
    fileByPersonId:new Map(catalog.people.map(person=>[person.id,glossaryFile])),certificate:{kind:'ebook-display-bounded-render-preflight'}};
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
  const p012=localPersonMap.get('jiuwudaishi:062:p012');
  assert(p012);
  const unit=own.packet.units.find(u=>u.id==='s0054');
  const zh=load(renderUnitWithPeople({unitId:unit.id,text:unit.zh,language:'zh',chineseWordSpans:false,chapterContext}));
  const exact=zh('a[data-person-id]').filter((i,e)=>zh(e).attr('data-person-id')===p012&&zh(e).text()==='遷');
  assert.equal(exact.length,1,'Preserve only the source-owned Meng Qian occurrence in s0054');
  reports.push({scope,inputs,reviewedCases:cert.retained.length,profileRenderWithEbookDisplay:profileCounts,
    scopedChapterLinks:linked,people:catalog.people.length,ebookGlossary:peopleDigest(gloss)});
  console.log(JSON.stringify(reports.at(-1)));
}
fs.writeFileSync(path.join(out,'jiuwudaishi062-product-preflight.json'),JSON.stringify({revision:process.env.TARGET,
  kind:'ebook-display-bounded-render-preflight',productionUrlsVerified:false,dataQualified:false,livePublished:false,reports},null,2)+'\n',{flag:'wx'});
