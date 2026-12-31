import assert from 'node:assert/strict';
import {test} from 'node:test';
import {checkContinuousOwnerPageCoverage,checkContinuousOwnerPageRead} from './lib/people-chapter-owner-page-scope.mjs';

const job=coveredUnits=>({coveredUnits,dispatch:{owner:{pageScope:{artifact:'scope-a',denyBulkArtifacts:['full-packet'],pages:[['s01','s02'],['s03']]}}}});

test('the owner can read only the current source page until coverage advances',()=>{
 const draft=job([]);
 checkContinuousOwnerPageRead(draft,{artifact:'scope-a',pointers:['/vocabulary','/pages/0']});
 checkContinuousOwnerPageRead(draft,{artifact:'scope-a',pointer:'/pages',metadataOnly:true});
 assert.throws(()=>checkContinuousOwnerPageRead(draft,{artifact:'scope-a',pointers:['/pages/0','/pages/1']}),/active source page/);
 assert.throws(()=>checkContinuousOwnerPageRead(draft,{artifact:'scope-a',pointer:'/pages'}),/active source page/);
 assert.throws(()=>checkContinuousOwnerPageRead(draft,{artifact:'scope-a'}),/active source page/);
 assert.throws(()=>checkContinuousOwnerPageRead(draft,{artifact:'full-packet'}),/bounded JSON pointers/);
 checkContinuousOwnerPageRead(draft,{artifact:'full-packet',pointer:'/context/reigns'});
 checkContinuousOwnerPageCoverage(draft,['s01','s02']);
 draft.coveredUnits.push('s01','s02');
 checkContinuousOwnerPageRead(draft,{artifact:'scope-a',pointer:'/pages/1'});
 assert.throws(()=>checkContinuousOwnerPageCoverage(draft,['s02','s03']),/exact source unit IDs/);
 checkContinuousOwnerPageCoverage(draft,['s03']);
});

test('assignments without a continuous page scope retain their existing tools',()=>{
 checkContinuousOwnerPageRead({dispatch:{owner:{}}},{artifact:'scope-a',pointer:'/pages/1'});
 checkContinuousOwnerPageCoverage({dispatch:{owner:{}}},['s03']);
});
