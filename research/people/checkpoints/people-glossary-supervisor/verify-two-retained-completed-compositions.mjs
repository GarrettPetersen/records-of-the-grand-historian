import assert from 'node:assert/strict';
import {readFileSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
import {loadProperNounMatcher} from './scripts/lib/people-candidates.mjs';
import {validateIdentityProofComposition} from './scripts/lib/people-identity-proof-composition.mjs';
import {pinnedIdentityChapterContext} from './scripts/lib/people-pinned-identity-source.mjs';
import {assertChapterGates} from './scripts/lib/people-qualified-scope.mjs';
const root='data/people/generated/chapter-owners/coordinator-six-retained-identity-20261207';
const completed=JSON.parse(readFileSync(join(root,'pr5808-focused-follow-up/two-completed-native-readiness.json')));
const context=pinnedIdentityChapterContext(process.cwd(),'2e7469a6eca340ec4c7ec2d95f17041a44bf56ea');
const matcher=loadProperNounMatcher();
const scopeCache=new Map();
const load=(book,chapter)=>{const key=`${book}:${chapter}`; if(!scopeCache.has(key))scopeCache.set(key,context.load(book,chapter,{properNounMatcher:matcher,strictAliasDispositions:false}));return scopeCache.get(key);};
const results=[];
for(const record of completed){
 const [book,chapter]=record.scope.split('/');
 const stem=record.scope.replace('/','-');
 const raw=readFileSync(record.proof.path);
 assert.equal('sha256:'+createHash('sha256').update(raw).digest('hex'),record.proof.sha256);
 const bundle=JSON.parse(raw);
 const current=getView(stem);
 assert.equal(bundle.plan.fingerprint,current.plan);
 const needed=new Set([`${book}:${chapter}`]);
 for(const component of bundle.components) for(const {localId} of component.receipt.sourcePeople) needed.add(localId.split(':').slice(0,2).join(':'));
 const sourceChapters=new Map([...needed].map(key=>[key,load(...key.split(':'))]));
 const own=sourceChapters.get(`${book}:${chapter}`);
 assertChapterGates(own.extraction,context.config.promptVersion,context.dates(book,chapter),context.editorial(book,chapter));
 const view={localPersonMap:new Map(Object.entries(current.localPersonMap)),canonicalByKnownId:new Map(Object.entries(current.canonicalByKnownId))};
 const exact=validateIdentityProofComposition(view,sourceChapters,{book,chapter},bundle,context.inputs(book,chapter));
 assert.equal(exact.retained.length,record.identityCases);
 assert.equal(exact.publicationApproval,false);
 results.push({scope:record.scope,qualifyingIdentityCases:exact.retained.length,reviewedUncertainty:exact.ambiguity.length,publicationApproved:false,proofSha256:record.proof.sha256});
}
function getView(stem){return JSON.parse(readFileSync(join(root,'verified-evidence',stem,'accepted-scope-view.json')));}
const result={master:'2e7469a6eca340ec4c7ec2d95f17041a44bf56ea',validatedWithCandidatePatch:5808,results};
writeFileSync(join(process.env.TMPDIR,'two-retained-independent-native-composition-audit.json'),JSON.stringify(result,null,2)+'\n');
console.log(JSON.stringify(result,null,2));
