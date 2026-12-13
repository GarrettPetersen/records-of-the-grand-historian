#!/usr/bin/env node
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import path from 'node:path';
import {parseArgs} from 'node:util';
import {buildPeopleExtractionPacket} from './build-people-extraction-packet.mjs';
import {combinedDatePacket} from './lib/people-combined-curation-review.mjs';
import {DATA_DIR, REPO_ROOT, readJson} from './lib/people-content.mjs';
import {validateDateAuditScope} from './lib/people-date-audit.mjs';
import {applyDateRepairProposal} from './lib/people-date-workflow.mjs';
import {composeHeldChronologyReview, heldChronologyPreflightHash, prepareHeldChronologyReview} from './lib/people-held-chronology.mjs';
import {gitIdentitySnapshot} from './lib/people-pinned-identity-source.mjs';
import {validateCompactPeopleExtraction} from './validate-people-extraction.mjs';

const {values,positionals}=parseArgs({options:{
  book:{type:'string'},chapter:{type:'string'},revision:{type:'string'},proposal:{type:'string'},
  review:{type:'string'},capture:{type:'string'},author:{type:'string',multiple:true},
}});
const {book,chapter,revision,proposal,review,capture,author:authorAgentIds=[]}=values;
assert(!positionals.length && book && chapter && revision && Boolean(review)===Boolean(capture) && (!review || authorAgentIds.length),
  'Usage: --book BOOK --chapter NNN --revision FULL_SHA [--proposal DATE_REPAIR_JSON] [--review REVIEW_JSON --capture CAPTURE_JSON --author AGENT_ID ...]');
validateDateAuditScope(book,chapter);

const snapshot=gitIdentitySnapshot(REPO_ROOT,revision);
const scope=book+'/'+chapter;
const source=snapshot.json('data/'+scope+'.json');
const previousExtraction=snapshot.json('data/people/extractions/'+scope+'.json');
const historicalReportBytes=snapshot.read('data/people/date-audits/'+scope+'.json');
const dateRepairProposal=proposal ? readJson(proposal) : undefined;
const previous=combinedDatePacket(book,chapter,source,previousExtraction);
const currentExtraction=proposal ? applyDateRepairProposal(previousExtraction,dateRepairProposal,previous) : previousExtraction;
const current=combinedDatePacket(book,chapter,source,currentExtraction);
validateCompactPeopleExtraction(currentExtraction,buildPeopleExtractionPacket(book,chapter,{chapterData:source}),{strictAliasDispositions:true});
const reviewBytes=review ? readFileSync(review) : null;
const references=[...JSON.parse(historicalReportBytes).references,...(reviewBytes ? JSON.parse(reviewBytes).additionalReferences ?? [] : [])];
for(const reference of references){
  if(reference.kind!=='chapter') continue;
  validateDateAuditScope(reference.book,reference.chapter);
  const file=reference.book+'/'+reference.chapter+'.json';
  assert.deepEqual(readFileSync(path.join(DATA_DIR,file)),snapshot.read('data/'+file), 'Host reference differs from pinned source: '+file);
}

const input={previous,current,previousExtraction,currentExtraction,historicalReportBytes,dateRepairProposal,authorAgentIds};
const preflight=prepareHeldChronologyReview(input);
const result=reviewBytes ? composeHeldChronologyReview(input,reviewBytes,readJson(capture)) :
  {...preflight,preflightSha256:heldChronologyPreflightHash(preflight)};
process.stdout.write(JSON.stringify({...result,sourceRevision:revision},null,2)+'\n');
