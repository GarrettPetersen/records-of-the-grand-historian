import {applyExactArrayRemovals} from './people-chapter-array-edits.mjs';
import fs from 'node:fs';
import path from 'node:path';
import {createHash,randomBytes,timingSafeEqual} from 'node:crypto';
import {isDeepStrictEqual} from 'node:util';
import {spawnSync} from 'node:child_process';
import {contentUnits,exactSpanAt,setTranslationField,writeJsonAtomic} from './people-content.mjs';
import {formatSchemaErrors,getPeopleSchemaValidator} from './people-schema.mjs';

export const digest = bytes => 'sha256:'+createHash('sha256').update(bytes).digest('hex');
const need=(ok,message)=>{if(!ok)throw Error(message);};
const read=file=>JSON.parse(fs.readFileSync(file,'utf8'));
const roleTargets={owner:['extraction','materialization','editorial-proposals'],reviewer:['editorial','identity-review','date-report','review-validation','input-seal']};
export const ownerDirectory=(root,id)=>{need(/^[a-z0-9_-]+-\d{3}-[a-f0-9]{12}$/.test(id),'Invalid chapter job ID');return path.join(root,'data/people/generated/chapter-owners',id);};
const regular=file=>{const s=fs.lstatSync(file);need(s.isFile()&&!s.isSymbolicLink(),'Expected regular artifact');return s;};
export function pinChapterNativeRuntime(root,job,nativeRoot){
 job.nativeRoot=fs.realpathSync(nativeRoot);
 const files=['scripts/validate-people-extraction.mjs','scripts/build-people-extraction-packet.mjs','scripts/lib/people-compact.mjs','scripts/lib/people-combined-curation-review.mjs','scripts/lib/people-combined-footnote-review.mjs','scripts/lib/people-combined-curation.mjs','scripts/lib/people-editorial-decisions.mjs','scripts/lib/people-date-audit.mjs','scripts/lib/people-content.mjs','scripts/lib/people-candidates.mjs','scripts/publish-people-combined-curation.mjs',...fs.readdirSync(path.join(job.nativeRoot,'data/people/schema')).filter(n=>n.endsWith('.schema.json')).map(n=>'data/people/schema/'+n)];
 job.nativeSeals=files.map(file=>({file,sha256:digest(fs.readFileSync(path.join(job.nativeRoot,file)))}));
 job.artifacts=job.artifacts.filter(a=>!a.id.startsWith('native-'));
 for(const [index,pin] of job.nativeSeals.entries())job.artifacts.push({id:'native-'+index,file:path.relative(root,path.join(job.nativeRoot,pin.file)),bytes:fs.statSync(path.join(job.nativeRoot,pin.file)).size,sha256:pin.sha256,use:'pinned-production-contract'});
 return job;
}
export function prepareChapterOwner(root,{book,chapter,lane,worker,ledger,extra=[],freshSeed=null}){
 need(/^[a-z0-9_-]+$/.test(book)&&/^\d{3}$/.test(chapter),'Invalid chapter scope');
 need(['cursor-sdk','grokbot'].includes(lane)&&worker,'Explicit supported lane and stable worker required');
 const key=book+'/'+chapter,priorDate=ledger.dateAudits?.[key];
 need(!priorDate?.executorToken||Date.parse(priorDate.executorExpiresAt)<=Date.now(),'A live date executor owns this chapter');
 need(!ledger.chapterOwners?.[key]||ledger.chapterOwners[key].status==='published','Chapter already has an owner; resume it');
 const id=`${book}-${chapter}-${randomBytes(6).toString('hex')}`,dir=ownerDirectory(root,id);
 const source=path.join(root,`data/${book}/${chapter}.json`),extraction=path.join(root,`data/people/extractions/${book}/${chapter}.json`);
 const fresh=freshSeed!==null;
 need(fresh?!fs.existsSync(extraction):fs.existsSync(extraction),'Use an explicit fresh draft only when the canonical extraction is absent; otherwise resume existing work');
 if(fresh)need(freshSeed.schemaVersion===2&&freshSeed.book===book&&freshSeed.chapter===chapter&&freshSeed.people?.length===0&&freshSeed.claims?.length===0&&freshSeed.translationRepairs?.length===0,'Fresh seed must be an empty, unapproved private draft for this exact chapter');
 fs.mkdirSync(dir,{recursive:true,mode:0o700});
 const candidates=new Set(fresh?[source]:[source,extraction]),hostOnlyReferences=[];
 for(const kind of ['editorial-decisions','date-audits','chapter-identity','identity-certificates']){
  const file=path.join(root,`data/people/${kind}/${book}/${chapter}.json`);if(fs.existsSync(file))candidates.add(file);
 }
 const generated=path.join(root,'data/people/generated');
 const walk=directory=>{
  for(const item of fs.readdirSync(directory,{withFileTypes:true})){
   const file=path.join(directory,item.name);
   if(item.isSymbolicLink()||item.isDirectory()&&['node_modules','.git','public'].includes(item.name)){
    hostOnlyReferences.push({file:path.relative(root,file),reason:'Dependency/workspace reference; deliberately not followed or copied'});continue;
   }
   if(item.isDirectory())walk(file);else if(item.isFile()&&/\.(json|jsonl|md|txt|mjs)$/.test(item.name))candidates.add(file);
  }
 };
 for(const category of ['completion','date-workflow','chunk-extractions','rejected-chunk-extractions','editorial-review','independent-date-source-review','openrouter-extractions','grokbot','stale-source-extractions']){
  const parent=path.join(generated,category,book);if(!fs.existsSync(parent))continue;
  for(const item of fs.readdirSync(parent,{withFileTypes:true}))if(item.name===chapter||item.name.startsWith(chapter+'.')){
   const file=path.join(parent,item.name);if(item.isDirectory())walk(file);else if(item.isFile())candidates.add(file);
  }
 }
 for(const item of fs.readdirSync(generated,{withFileTypes:true}))if(item.name.includes(book+chapter)){
  const file=path.join(generated,item.name);if(item.isDirectory())walk(file);else if(item.isFile())candidates.add(file);
 }
 for(const file of extra){const resolved=fs.realpathSync(file);need(resolved.startsWith(root+path.sep),'Extra recovery must be inside the shared checkout');regular(resolved);candidates.add(resolved);}
 // Documentation/code contracts are bounded explicit inputs, never an entire checkout.
 for(const name of ['PEOPLE_CHAPTER_COMPLETION_RULES.md','PEOPLE_CHAPTER_OWNER_PROCESS.md','PEOPLE_SINGLE_OWNER_WORKFLOW.md','PEOPLE_DATE_AUDIT.md','scripts/publish-people-combined-curation.mjs','scripts/lib/people-combined-curation-review.mjs','scripts/lib/people-compact.mjs','data/people/schemas/people-extraction-compact.schema.json']){
  const file=path.join(root,name);if(fs.existsSync(file))candidates.add(file);
 }
 const artifacts=[...candidates].sort().flatMap((file,index)=>{
  const size=regular(file).size;
  if(size>16*1024*1024){hostOnlyReferences.push({file:path.relative(root,file),bytes:size,reason:'Oversized recovery: request bounded indexed host evidence, not a full-file download'});return[];}
  return[{id:'a'+String(index).padStart(4,'0'),file:path.relative(root,file),bytes:size,sha256:digest(fs.readFileSync(file)),
   use:file===source||file===extraction?'current-input':'recovery-evidence-not-approval'}];
 });
 const extractionState=path.join(generated,'extraction-state.json');
 const recovery={extraction:fs.existsSync(extractionState)?read(extractionState).chapters?.[key]??null:null,
  dateClaim:priorDate??null,extractionClaim:ledger.claims[key]??null,identityClaim:ledger.identityReviews?.[key]??null};
 // An absent accepted extraction does not mean an untouched chapter. Retained
 // chunks, reviews and conversations remain inputs to the same owner workflow.
 const recoveryArtifacts=artifacts.filter(a=>a.file.startsWith('data/people/')&&a.file!==path.relative(root,extraction));
 const hasRecovery=recoveryArtifacts.length>0||Object.values(recovery).some(value=>value!==null);
 writeJsonAtomic(path.join(dir,'recovery-state.json'),recovery);
 const snapshot=path.join(dir,'recovery-state.json');artifacts.push({id:'recovery-state',file:path.relative(root,snapshot),bytes:fs.statSync(snapshot).size,sha256:digest(fs.readFileSync(snapshot)),use:'recovery-evidence-not-approval'});
 const sourceValue=read(source),extractionValue=fresh?freshSeed:read(extraction);
 const authorIds=value=>[value?.agentId,value?.run?.agentId,...(value?.run?.chunks??[]).map(c=>c.agentId)].filter(Boolean);
 const partialAuthors=recoveryArtifacts.filter(a=>/generated\/(chunk-extractions|rejected-chunk-extractions|openrouter-extractions)\//.test(a.file)&&a.file.endsWith('.json')).flatMap(a=>authorIds(read(path.join(root,a.file))));
 const job={schemaVersion:1,id,book,chapter,lane,worker,status:'prepared',revision:0,createdAt:new Date().toISOString(),
  sourceSha256:digest(fs.readFileSync(source)),extractionSha256:fresh?null:digest(fs.readFileSync(extraction)),artifacts,hostOnlyReferences,
  ...(fresh?{canonicalExtractionAbsent:true,initialState:hasRecovery?'recovery-private-draft':'unstarted-private-draft',firstInstallApprovalGranted:false}:{}),
  unitIds:contentUnits(sourceValue).map(u=>u.id),coveredUnits:[],authors:[...new Set([...authorIds(extractionValue),...authorIds(recovery.extraction),...partialAuthors])],originalAuthorWorkerIds:ledger.claims[key]?.lane==='grokbot'?[ledger.claims[key].worker]:[],findings:[],repairs:[],
  priorDateClaim:priorDate??null,priorDateClaimHash:priorDate?digest(JSON.stringify(priorDate)):null,
  lookupGeneration:'snapshots/cb756c508e0265caad63cdac5c50b49c06d4ca2d2d19bb6e1ef9bde48db40aac'};
 writeJsonAtomic(path.join(dir,'source.json'),sourceValue);writeJsonAtomic(path.join(dir,'extraction.json'),extractionValue);
 for(const name of ['materialization','editorial-proposals','identity-review','date-report','review-validation','input-seal'])writeJsonAtomic(path.join(dir,name+'.json'),{});
 const existingEditorial=path.join(root,`data/people/editorial-decisions/${book}/${chapter}.json`);
 if(fs.existsSync(existingEditorial))fs.copyFileSync(existingEditorial,path.join(dir,'editorial.json'));else writeJsonAtomic(path.join(dir,'editorial.json'),{});
 job.editorialHistorySealed=true;
 for(const role of ['owner','reviewer'])fs.writeFileSync(path.join(dir,role+'-token'),randomBytes(32).toString('hex'),{flag:'wx',mode:0o600});
 writeJsonAtomic(path.join(dir,'job.json'),job);return job;
}
export function authenticateChapterRole(root,id,role,token){
 need(['owner','reviewer'].includes(role),'Invalid chapter role');
 const dir=ownerDirectory(root,id),expected=fs.readFileSync(path.join(dir,role+'-token'),'utf8');
 const actual=Buffer.from(token??''),wanted=Buffer.from(expected);
 need(actual.length===wanted.length&&timingSafeEqual(actual,wanted),'Invalid scoped chapter credential');
 return{dir,role};
}
function pointer(document,p){
 need(p===''||p.startsWith('/'),'Expected a JSON pointer');
 const keys=p===''?[]:p.slice(1).split('/').map(k=>k.replace(/~1/g,'/').replace(/~0/g,'~'));
 need(!keys.some(k=>['__proto__','prototype','constructor'].includes(k)),'Unsafe JSON pointer');
 let value=document;for(const key of keys){need(value!==null&&typeof value==='object'&&Object.hasOwn(value,key),'Unknown pointer '+p);value=value[key];}return{keys,value};
}
function draftWriteTarget(dir, role, target) {
 const allowed=roleTargets[role]??[];
 if(typeof target==='string'&&target.startsWith('draft:')&&allowed.includes(target.slice(6))){
  throw Error(`Use target "${target.slice(6)}" for mutations. The draft: prefix is only for chapter_read.`);
 }
 need(allowed.includes(target),`Role cannot write that artifact. Allowed mutation targets: ${allowed.join(', ')}`);
 return path.join(dir,target+'.json');
}
export function buildFreshSourcePage(packet, offset = 0) {
 const {units, preflight:{candidates}}=packet;
 need(Number.isSafeInteger(offset)&&offset>=0&&offset<units.length,'Invalid source unit offset');
 const candidatesByUnit=Map.groupBy(candidates,candidate=>candidate.unit);
 const page=[];
 let pageBytes=0;
 for(const unit of units.slice(offset,offset+16)){
  const rows=(candidatesByUnit.get(unit.id)??[]).map(
   ({id,language,exact,occurrence,startCodePoint,endCodePoint})=>[id,language,exact,occurrence,startCodePoint,endCodePoint]);
  const record={id:unit.id,zh:unit.zh,en:unit.en,literal:unit.literal,candidates:rows};
  const recordBytes=Buffer.byteLength(JSON.stringify(record))+1;
  if(pageBytes+recordBytes>14000)break;
  page.push(record);
  pageBytes+=recordBytes;
 }
 need(page.length,`Source unit ${units[offset].id} exceeds one compact page. Read /units/${offset} and its preflight records through the original fresh-extraction-packet artifact.`);
 const next=offset+page.length;
 return {offset,nextOffset:next<units.length?next:null,totalUnits:units.length,totalCandidates:candidates.length,
  candidateFields:['id','language','exact','occurrence','startCodePoint','endCodePoint'],units:page};
}
function draftMentionErrors(candidate, source, selectedRows) {
 if(candidate?.schemaVersion!==2||!Array.isArray(candidate.surfaces))return [];
 const units=new Map(contentUnits(source).map(unit=>[unit.id,unit]));
 const errors=[];
 const indices=selectedRows??candidate.surfaces.keys();
 for(const index of indices){
  const row=candidate.surfaces[index];
  if(!Array.isArray(row))continue;
  const [, ,language,exact,occurrences]=row;
  if(!['zh','en'].includes(language)||typeof exact!=='string'||!Array.isArray(occurrences))continue;
  for(const group of occurrences){
   if(!Array.isArray(group)||!Array.isArray(group[1]))continue;
   const [id,indices]=group;
   const unit=units.get(id);
   if(!unit){
    errors.push(`Draft mention /surfaces/${index} references unknown unit ${id}`);
    continue;
   }
   for(const occurrence of indices){
    try{exactSpanAt(unit[language],exact,occurrence);}
    catch{
     errors.push(`Draft mention /surfaces/${index} has no exact ${language} match at ${id} for ${JSON.stringify(exact.slice(0,120))} occurrence ${occurrence}`);
    }
   }
  }
 }
 return errors;
}
function requireValidDraftRows(dir,target,document,pointer,indices){
 if(path.basename(target)!=='extraction.json'||document.schemaVersion!==2)return;
 const match=/^\/(surfaces|candidateDispositions)(?:\/(0|[1-9]\d*)(?:\/|$)|$)/u.exec(pointer);
 if(!match)return;
 const [,collection,nestedIndex]=match;
 need(Array.isArray(document[collection]),'Expected a compact '+collection+' array');
 const rows=nestedIndex===undefined?(indices??document[collection].keys()):[Number(nestedIndex)];
 if(collection==='surfaces'){
  const errors=draftMentionErrors(document,read(path.join(dir,'source.json')),rows);
  need(errors.length===0,'Mention edit rejected. Occurrence is the zero-based match of the exact text within the unit. '+errors.slice(0,6).join('; '));
  return;
 }
 const validate=getPeopleSchemaValidator().getSchema('https://24histories.com/schema/people/compact-extraction-v2.json#/$defs/dispositionGroup');
 need(validate,'Missing native compact disposition schema');
 for(const index of rows){
  if(validate(document.candidateDispositions[index]))continue;
  const errors=formatSchemaErrors(validate.errors).slice(0,6).join('; ');
  throw Error('Invalid candidate disposition /candidateDispositions/'+index+'. Use /surfaces for named person links. '+errors);
 }
}
export function chapterOperation(root,id,role,operation,args={}){
 const dir=ownerDirectory(root,id),file=path.join(dir,'job.json'),job=read(file);
 const access=path.join(dir,'access.jsonl');
 need(!fs.existsSync(access)||fs.statSync(access).size<8*1024*1024,'Chapter access journal reached its bound; host reconciliation required');
 fs.appendFileSync(access,JSON.stringify({at:new Date().toISOString(),role,agentId:role==='owner'?job.ownerAgentId:job.reviewAgentId,operation,artifact:args.artifact,pointer:args.pointer,...(operation==='read'&&args.metadataOnly===true?{metadataOnly:true}:{})})+'\n',{mode:0o600});
 if(operation==='manifest')return{...job,repairs:undefined,repairOperations:job.repairs.length,repairDetails:'chapter_read artifact repair-log (paged)',artifacts:job.artifacts.slice(args.artifactOffset??0,(args.artifactOffset??0)+40),nextArtifactOffset:(args.artifactOffset??0)+40<job.artifacts.length?(args.artifactOffset??0)+40:null,priorDateClaim:undefined,authors:job.authors,artifactCount:job.artifacts.length,
  instructions:'Read current source and extraction, then RESUME/HANDOFF and partial reviews. Reuse all valid work. Recovery evidence is not approval. Use bounded artifact reads and small patch/repair/coverage/finding calls. For a new array record call chapter_patch with add:true, pointer:/claims/N (N=current array length, or /claims/-), after:ONE_RECORD and no before. Do not replace whole arrays to append. Terminal clients can call list_tools for exact argument schemas. Do not clone, create a worktree, build or edit Git. Host owns canonical publication. A finish call requests host validation; it does not grant approval.'};
 if(operation==='read'){
  let value,fileInfo,editorialComponentHashes;
  if(args.artifact==='repair-log'){
   value=job.repairs;const bytes=Buffer.from(JSON.stringify(value));fileInfo={file:null,bytes:bytes.length,sha256:digest(bytes),computedView:true};
  }else if(args.artifact?.startsWith('draft:')){
   const target=args.artifact.slice(6);need(['source','extraction','materialization','editorial','editorial-proposals','identity-review','date-report','review-validation','input-seal','native-validation'].includes(target),'Unknown draft');
   const file=path.join(dir,target+'.json'),bytes=fs.readFileSync(file);value=JSON.parse(bytes);fileInfo={file,bytes:bytes.length,sha256:digest(bytes)};
   if(target==='editorial'){
    const components=value.schemaVersion===3?[value]:value.schemaVersion===4&&Array.isArray(value.reviews)?value.reviews.map(review=>({schemaVersion:3,book:value.book,chapter:value.chapter,...review})):[];
    editorialComponentHashes=components.map((component,index)=>({index,documentHash:digest(JSON.stringify(component))}));
   }
  }else{
   const freshPage=args.artifact==='fresh-source-page';
   const artifact=freshPage?'fresh-extraction-packet':args.artifact;
   const item=job.artifacts.find(a=>a.id===artifact);need(item,'Unknown sealed artifact');
   const target=path.join(root,item.file);need(fs.realpathSync(target)===target,'Sealed artifact path changed');
   const bytes=fs.readFileSync(target);need(digest(bytes)===item.sha256,'Sealed input changed; host reconciliation required');
   const text=bytes.toString('utf8');value=/\.json$/.test(item.file)?JSON.parse(text):text;
   if(freshPage){
    need(args.pointer===undefined,'Use a unit offset for fresh-source-page');
    need(value.book===job.book&&value.chapter===job.chapter,'Fresh source packet scope changed');
    const packetMetadata={packetSha256:item.sha256,revision:job.revision};
    if(args.metadataOnly===true){
     need(args.offset===undefined,'Omit offset for a metadata-only read');
     return{...packetMetadata,totalUnits:value.units.length,totalCandidates:value.preflight.candidates.length};
    }
    return{...packetMetadata,...buildFreshSourcePage(value,args.offset??0)};
   }
   fileInfo={file:target,bytes:bytes.length,sha256:item.sha256};
  }
  if(args.pointer!==undefined)value=pointer(value,args.pointer).value;
  const metadata={...fileInfo,revision:job.revision,...(Array.isArray(value)?{arrayLength:value.length}:{})};
  if(args.metadataOnly===true){
   need(args.offset===undefined,'Omit offset for a metadata-only read');
   return metadata;
  }
  const text=typeof value==='string'?value:JSON.stringify(value,null,2),offset=args.offset??0;
  need(Number.isSafeInteger(offset)&&offset>=0&&offset<=text.length,'Invalid artifact offset');
  return{...metadata,...(editorialComponentHashes===undefined?{}:{editorialComponentHashes}),documentHash:digest(JSON.stringify(value)),text:text.slice(offset,offset+16000),offset,nextOffset:offset+16000<text.length?offset+16000:null,totalCharacters:text.length};
 }
 if(operation==='validate'){
  const guard=spawnSync(process.execPath,['scripts/check-local-disk.mjs'],{cwd:root,encoding:'utf8',env:{...process.env,PEOPLE_REPO_ROOT:root}});
  need(guard.status===0,'Resource guard failed; host remediation required: '+(guard.stdout||guard.stderr).slice(-5000));
  need(job.nativeRoot&&path.isAbsolute(job.nativeRoot)&&job.nativeSeals,'Host must pin the current production runtime; never validate modern recovery with the old checkout schema');
  for(const pin of job.nativeSeals)need(digest(fs.readFileSync(path.join(job.nativeRoot,pin.file)))===pin.sha256,'Pinned native runtime changed; host reconciliation required');
  const sourceBytes=fs.readFileSync(path.join(dir,'source.json'));
  const extractionBytes=fs.readFileSync(path.join(dir,'extraction.json'));
  const errors=draftMentionErrors(JSON.parse(extractionBytes),JSON.parse(sourceBytes));
  let report;
  if(errors.length){
   report={sourceSha256:digest(sourceBytes),extractionSha256:digest(extractionBytes),
    passed:false,nativeValidationRan:false,errors};
  }else{
   const code=`
import fs from 'node:fs';import path from 'node:path';import {createHash} from 'node:crypto';
import {buildPeopleExtractionPacket} from './scripts/build-people-extraction-packet.mjs';
import {validateCompactPeopleExtraction} from './scripts/validate-people-extraction.mjs';
import {buildCompactInput} from './scripts/lib/people-compact.mjs';
import {loadProperNounMatcher} from './scripts/lib/people-candidates.mjs';
const d=process.env.PEOPLE_CHAPTER_JOB_DIR,j=JSON.parse(fs.readFileSync(path.join(d,'job.json')));
const sourceBytes=fs.readFileSync(path.join(d,'source.json')),candidateBytes=fs.readFileSync(path.join(d,'extraction.json'));
const source=JSON.parse(sourceBytes),candidate=JSON.parse(candidateBytes);
const hash=bytes=>'sha256:'+createHash('sha256').update(bytes).digest('hex');
const packet=buildPeopleExtractionPacket(j.book,j.chapter,{chapterData:source,properNounMatcher:loadProperNounMatcher()});
const report={sourceSha256:hash(sourceBytes),extractionSha256:hash(candidateBytes),packetInput:packet.input};
try{const result=validateCompactPeopleExtraction(candidate,packet,{dataDir:process.env.PEOPLE_CHAPTER_DATA_DIR,strictAliasDispositions:true});report.passed=true;report.stats=result.stats;}
catch(e){report.passed=false;report.errors=e.errors??[e.message];process.exitCode=1;}
if(!report.passed && candidate.schemaVersion===2){
 const expected=buildCompactInput(packet), actual=candidate.input;
 if(JSON.stringify(actual)!==JSON.stringify(expected)){
  const oldUnits=actual?.unitDigests;
  const aligned=Array.isArray(oldUnits)&&oldUnits.length===expected.unitDigests.length&&
    oldUnits.every((row,index)=>Array.isArray(row)&&row.length===2&&row[0]===expected.unitDigests[index][0]&&
      typeof row[1]==='string'&&row[1].length<=128);
  const scalars=Object.entries(expected).filter(([key])=>key!=='unitDigests');
  const replaceInput=!aligned||JSON.stringify(Object.keys(actual??{}))!==JSON.stringify(Object.keys(expected))||
    scalars.some(([key,value])=>typeof actual[key]!==typeof value||(typeof actual[key]==='string'&&actual[key].length>128));
  const scalarChanges=replaceInput?[]:scalars.filter(([key,value])=>actual[key]!==value)
    .map(([key,after])=>({pointer:'/input/'+key,before:actual[key],after}));
  const unitChanges=!replaceInput?expected.unitDigests.flatMap((after,index)=>JSON.stringify(oldUnits[index])===JSON.stringify(after)?[]:
    [{index,before:oldUnits[index],after}]):[];
  report.compactInputChanges={scalarChanges,unitChanges:unitChanges.slice(0,32),unitChangeCount:unitChanges.length,replaceInput};
  if(replaceInput||unitChanges.length>32){
   report.compactInputChanges.expectedInputPointer='/expectedCompactInput';
   report.expectedCompactInput=expected;
  }
 }
}
console.log(JSON.stringify(report));`;
   const result=spawnSync(process.execPath,['--max-old-space-size=512','--input-type=module','-'],{cwd:job.nativeRoot,input:code,encoding:'utf8',timeout:60000,maxBuffer:1024*1024,env:{...process.env,PEOPLE_REPO_ROOT:job.nativeRoot,PEOPLE_CHAPTER_JOB_DIR:dir,PEOPLE_CHAPTER_DATA_DIR:path.join(root,'data')}});
   need(!result.error,'Native validator execution failed: '+result.error?.message);
   need(result.stdout.trim(),'Native validator failed without a report: '+result.stderr.slice(-2000));
   report={...JSON.parse(result.stdout.trim()),nativeValidationRan:true};
  }
  need(report.sourceSha256===digest(fs.readFileSync(path.join(dir,'source.json')))&&report.extractionSha256===digest(fs.readFileSync(path.join(dir,'extraction.json'))),'Draft changed during native validation; validate the current revision');
  report.nativeRoot=job.nativeRoot;report.nativeSeals=job.nativeSeals;
  const priorReport=path.join(dir,'native-validation.json');
  if(fs.existsSync(priorReport)){const history=path.join(dir,'validation-history');fs.mkdirSync(history,{recursive:true});fs.renameSync(priorReport,path.join(history,Date.now()+'-'+digest(fs.readFileSync(priorReport)).slice(7,19)+'.json'));}
  writeJsonAtomic(priorReport,report);
  return JSON.stringify(report).length<16000?report:{passed:report.passed,nativeValidationRan:report.nativeValidationRan,errors:report.errors?.slice(0,10),fullReport:'draft:native-validation',compactInputChanges:report.compactInputChanges,packetInput:{...report.packetInput,unitDigests:undefined}};
 }
 need(Number.isSafeInteger(args.revision)&&args.revision===job.revision,'Stale draft revision; get manifest and reconcile');
 const journal=path.join(dir,'operations.jsonl');
 need(Buffer.byteLength(JSON.stringify(args))<=64000,'Chapter mutation exceeds 64,000 bytes. For array edits, split the batch and use the updated revision for each call.');
 need(!fs.existsSync(journal)||fs.statSync(journal).size<16*1024*1024,'Chapter mutation journal reached 16 MiB; host inspection required');
 need(!(role==='owner'&&['ready-for-review','reviewing'].includes(job.status)),'Finished owner candidate is frozen pending host reconciliation');
 need(!(role==='reviewer'&&job.status!=='reviewing'),'Reviewer writes require an active independent review phase');
 need(['prepared','working','ready-for-review','reviewing'].includes(job.status),'Job is held or finished');
 if(operation==='remove'){
  const target=draftWriteTarget(dir,role,args.target),document=read(target),array=pointer(document,args.pointer).value;
  applyExactArrayRemovals(array,args.expectedLength,args.removals);
  writeJsonAtomic(target,document);
 }else if(operation==='replace'){

  need(Array.isArray(args.replacements)&&args.replacements.length>0&&args.replacements.length<=32,'Replace between one and 32 exact-before records');
  const target=draftWriteTarget(dir,role,args.target),document=read(target),array=pointer(document,args.pointer).value;
  need(Array.isArray(array),'Replacement target must be an array');
  need(array.length===args.expectedLength,`Replacement array length changed. Use expectedLength ${array.length} at revision ${job.revision} after checking the current rows.`);
  const seen=new Set();
  for(const r of args.replacements){
   need(r&&isDeepStrictEqual(Object.keys(r).sort(),['after','before','index']),'Use exact replacement fields');
   need(Number.isSafeInteger(r.index)&&r.index>=0&&r.index<array.length&&!seen.has(r.index),'Invalid or duplicate replacement index');seen.add(r.index);
   need(isDeepStrictEqual(array[r.index],r.before),'Replacement exact-before mismatch');
   need(Buffer.byteLength(JSON.stringify(r.after))<=48000,'Replacement too large');
  }
  for(const r of args.replacements)array[r.index]=r.after;
  requireValidDraftRows(dir,target,document,args.pointer,args.replacements.map(r=>r.index));
  need(Buffer.byteLength(JSON.stringify(document))<=16*1024*1024,'Chapter draft exceeded 16 MiB');writeJsonAtomic(target,document);
 }else if(operation==='append'){

  need(Array.isArray(args.records)&&args.records.length>0&&args.records.length<=32,'Append between one and 32 reviewed records');
  const target=draftWriteTarget(dir,role,args.target),document=read(target),array=pointer(document,args.pointer).value;
  need(Array.isArray(array),'Append target must be an array');
  need(array.length===args.expectedLength,`Append array length changed. Use expectedLength ${array.length} at revision ${job.revision} after checking the current rows.`);
  array.push(...args.records);
  requireValidDraftRows(dir,target,document,args.pointer,args.records.map((_,index)=>args.expectedLength+index));
  need(Buffer.byteLength(JSON.stringify(document))<=16*1024*1024,'Chapter draft exceeded 16 MiB');writeJsonAtomic(target,document);
 }else if(operation==='patch'){
  const target=draftWriteTarget(dir,role,args.target),document=read(target),keys=args.pointer===''?[]:args.pointer.slice(1).split('/').map(k=>k.replace(/~1/g,'/').replace(/~0/g,'~'));
  need(args.pointer?.startsWith('/')&&keys.length>0&&!keys.some(k=>['__proto__','prototype','constructor'].includes(k)),'Use a safe non-root JSON pointer');
  let parent=document;for(const key of keys.slice(0,-1)){need(parent&&Object.hasOwn(parent,key),'Unknown patch parent');parent=parent[key];}
  let key=keys.at(-1);need(parent&&typeof parent==='object','Invalid patch parent');
  if(args.add===true&&Array.isArray(parent)&&key==='-')key=String(parent.length);
  if(args.add===true){need(!Object.hasOwn(parent,key),'Add would replace existing data');if(Array.isArray(parent))need(key===String(parent.length),'Only append to an array');}
  else need(Object.hasOwn(parent,key)&&isDeepStrictEqual(parent[key],args.before),'Patch exact-before mismatch');
  need(Buffer.byteLength(JSON.stringify(args.after))<=48000,'Patch too large; submit individual records');
  parent[key]=args.after;
  const writePointer=key!==keys.at(-1)?args.pointer.slice(0,-1)+key:args.pointer;
  requireValidDraftRows(dir,target,document,writePointer);
  need(Buffer.byteLength(JSON.stringify(document))<=16*1024*1024,'Chapter draft exceeded 16 MiB; host must inspect');writeJsonAtomic(target,document);
 }else if(operation==='repair'){
  need(role==='owner','Reviewer cannot author a repair');
  need(args.reason?.trim()&&['idiomatic','literal'].includes(args.field),'Repair needs idiomatic/literal field and source reason');
  need(args.before!==args.after,'No English repair is needed when before and after are identical');
  need(args.confidence===undefined||['high','medium','low'].includes(args.confidence),'Unknown confidence');
  need(typeof args.after==='string'&&Buffer.byteLength(args.after)<=48000,'Repair must be a bounded complete English replacement');
  const source=read(path.join(dir,'source.json')),unit=contentUnits(source).find(u=>u.id===args.unitId);need(unit,'Unknown source unit');
  setTranslationField(source,unit,args.field,args.before,args.after);
  writeJsonAtomic(path.join(dir,'source.json'),source);job.repairs.push({unitId:args.unitId,field:args.field,before:args.before,after:args.after,reason:args.reason,confidence:args.confidence});
 }else if(operation==='coverage'){
  need(role==='owner'&&Array.isArray(args.unitIds)&&args.bothEnglishFields===true,'Owner must attest both English fields');
  need(args.unitIds.every(u=>job.unitIds.includes(u)),'Unknown covered unit');job.coveredUnits=[...new Set([...job.coveredUnits,...args.unitIds])];
 }else if(operation==='finding'){
  need(typeof args.text==='string'&&args.text.trim()&&args.text.length<=12000,'Bounded concrete finding required');
  need(args.disposition===undefined||['note','repair-required','research-hold'].includes(args.disposition),'Unknown finding disposition');
  job.findings.push({role,disposition:args.disposition??'note',text:args.text});
 }else if(operation==='finish'){
  need(role==='owner'?job.coveredUnits.length===job.unitIds.length:job.reviewAgentId&&job.reviewAgentId!==job.ownerAgentId,'Incomplete coverage or missing independent reviewer');
  if(role==='owner'){
   const validation=read(path.join(dir,'native-validation.json'));
   need(validation.passed&&validation.sourceSha256===digest(fs.readFileSync(path.join(dir,'source.json')))&&validation.extractionSha256===digest(fs.readFileSync(path.join(dir,'extraction.json'))),'Current candidate must pass native extraction validation');
  }
  job.status=role==='owner'?'ready-for-review':'review-returned';
 }else throw Error('Unknown chapter operation');
 job.revision++;if(job.status==='prepared')job.status='working';
 fs.appendFileSync(path.join(dir,'operations.jsonl'),JSON.stringify({at:new Date().toISOString(),role,operation,args,resultRevision:job.revision})+'\n',{mode:0o600});
 writeJsonAtomic(file,job);return{saved:true,revision:job.revision,status:job.status,approvalGranted:false};
}
