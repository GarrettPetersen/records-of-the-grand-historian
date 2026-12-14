import {McpServer,createMcpHandler} from '@modelcontextprotocol/server';
import {toNodeHandler} from '@modelcontextprotocol/node';
import * as z from 'zod/v4';
import fs from 'node:fs';
import path from 'node:path';
import {authenticateChapterRole,chapterOperation,ownerDirectory,digest} from './people-chapter-owner.mjs';
import {peopleLookup} from './people-lookup-client.mjs';
import {contentUnits} from './people-content.mjs';
import {chapterIdentityCheckFields,prepareChapterIdentityAppend} from './people-chapter-identity-draft.mjs';

import {chapterCompleteness} from './people-chapter-completeness.mjs';

const identityJudgment = z.strictObject({
 id:z.string(),
 verdict:z.enum(['supported','incorrect','research-blocked']),
 reason:z.string(),
 evidence:z.array(z.strictObject({unit:z.string(),quote:z.string()})).min(1),
});
const sealedIdentityJudgment = identityJudgment.extend({inventory:z.string().min(1)});

// Retained clients may only have the original chapter_append tool in their catalog.
function prepareAppend(root,id,role,args){
 if(args.target!=='identity-review'||
    !args.records.some(row=>row&&typeof row==='object'&&Object.hasOwn(row,'inventory')))return args;
 const field=args.pointer.match(/^\/([^/]+)$/)?.[1];
 if(!chapterIdentityCheckFields.includes(field))throw new Error('Sealed identity judgments require a top-level native identity array');
 const records=z.array(sealedIdentityJudgment).parse(args.records);
 const inventory=records[0].inventory;
 if(!records.every(row=>row.inventory===inventory))throw new Error('Use one sealed identity inventory per batch');
 const judgments=records.map(({inventory:_inventory,...judgment})=>judgment);
 return prepareChapterIdentityAppend(root,id,role,{revision:args.revision,inventory,field,expectedLength:args.expectedLength,judgments});
}

export function chapterMcpHandler(root,id,role,token){
 authenticateChapterRole(root,id,role,token);
 const server=()=>{
  const mcp=new McpServer({name:'24histories-chapter-owner',version:'1.0.0'},{instructions:'Own your sealed chapter end to end. Read manifest and recover prior work. Use chapter_append, chapter_replace or chapter_remove for batches of records in the same draft array. Use chapter_patch for an isolated field and chapter_repair for a source-backed English replacement. Never clone or create a worktree. Publication is host-owned and approvals require independent review.'});
  const run=(op,args)=>{try{return{content:[{type:'text',text:JSON.stringify(chapterOperation(root,id,role,op,args))}]};}catch(error){return{isError:true,content:[{type:'text',text:error.message}]};}};
  mcp.registerTool('chapter_manifest',{description:'Read scope, revision, recovery artifact index, covered units and blockers. Page artifacts with nextArtifactOffset. No approval implied.',inputSchema:z.object({artifactOffset:z.number().int().nonnegative().optional()})},args=>run('manifest',args));
  mcp.registerTool('chapter_read',{description:'Read sealed artifact or draft:TARGET. Optional JSON pointer retrieves a subtree. Use pointers for up to 16 exact paths from one snapshot. Batch text contains JSON {pointer,value} rows capped at 16,000 bytes. Set metadataOnly to get its revision and full arrayLength with no row text. Page evidence with nextOffset. Max 16000 characters.',inputSchema:z.object({artifact:z.string(),pointer:z.string().optional(),pointers:z.array(z.string()).min(1).max(16).optional(),offset:z.number().int().nonnegative().optional(),metadataOnly:z.boolean().optional()})},args=>run('read',args));
  mcp.registerTool('chapter_patch',{description:'Record one isolated exact-before draft patch. For draft arrays, use chapter_append, chapter_replace or chapter_remove to record up to 32 records per call. Owner targets extraction/materialization/editorial-proposals; independent reviewer targets editorial/identity-review/date-report/review-validation/input-seal. Retained editorial history is preserved, not recreated or owner-approved. No canonical writes.',inputSchema:z.object({revision:z.number().int(),target:z.string(),pointer:z.string(),before:z.unknown().optional(),after:z.unknown(),add:z.boolean().optional()})},args=>run('patch',args));
  mcp.registerTool('chapter_repair',{description:'Record one complete source-backed English replacement and explicit confidence. The host compiles final per-field deltas into native repair/proposal records before review. Check both English fields and repetitions. No canonical writes.',inputSchema:z.object({revision:z.number().int(),unitId:z.string(),field:z.enum(['idiomatic','literal']),before:z.string(),after:z.string(),reason:z.string(),confidence:z.enum(['high','medium','low'])})},args=>run('repair',args));
  mcp.registerTool('chapter_coverage',{description:'Record units actually reviewed in Chinese and both English fields. Existing source review can be reused only after checking its pins.',inputSchema:z.object({revision:z.number().int(),unitIds:z.array(z.string()),bothEnglishFields:z.literal(true)})},args=>run('coverage',args));
  mcp.registerTool('chapter_finding',{description:'Save a precise finding. Independent reviewer: use repair-required for concrete corrections, research-hold for genuinely unresolved evidence, note otherwise. Preserve prior progress.',inputSchema:z.object({revision:z.number().int(),text:z.string(),disposition:z.enum(['note','repair-required','research-hold']).optional()})},args=>run('finding',args));
  mcp.registerTool('chapter_finish',{description:'Before submitting, run chapter_completeness on the current draft, address gaps in your work order, and use source-based judgment even when it reports zero gaps. This call requests host validation and independent review. It grants no approval and publishes nothing.',inputSchema:z.object({revision:z.number().int()})},args=>run('finish',args));
  mcp.registerTool('chapter_completeness',{
   description:'Read-only completeness check before submission or on resume. Shows outstanding recorded source/English coverage and validation freshness for owners, and gaps against sealed identity and chronology inventories for reviewers. Omit arguments for counts and examples. Supply section and offset to page exact gaps. No semantic approval.',
   inputSchema:z.object({section:z.string().max(80).optional(),offset:z.number().int().nonnegative().optional()}),
  },args=>{
   try{
    const result=chapterCompleteness(root,id,role,args);
    chapterOperation(root,id,role,'completeness',{revision:result.revision});
    return{content:[{type:'text',text:JSON.stringify(result)}]};
   }
   catch(error){return{isError:true,content:[{type:'text',text:error.message}]};}
  });
  mcp.registerTool('chapter_validate',{description:'Run the production extraction validator on the current source/candidate draft. Returns compact errors and a complete paged report. Does not approve dates, identity or publication.',inputSchema:z.object({})},args=>run('validate',args));
  const lookup=async route=>{try{const result=await peopleLookup(route,{...process.env,PEOPLE_LOOKUP_URL:'https://24histories-people-lookup.garrett-m-petersen.workers.dev'});const job=JSON.parse(fs.readFileSync(path.join(ownerDirectory(root,id),'job.json')));if(result.registry!==job.lookupGeneration)throw Error('Lookup generation changed; host reconciliation required');return{content:[{type:'text',text:JSON.stringify(result)}]};}catch(e){return{isError:true,content:[{type:'text',text:e.message}]};}};
  mcp.registerTool('people_search',{description:'Search pinned canonical-person aliases; truncated or empty results do not establish uniqueness.',inputSchema:z.object({name:z.string().max(160)})},args=>lookup('/v1/search?'+new URLSearchParams({q:args.name})));
  mcp.registerTool('people_dossier',{description:'Read canonical dossier header or source evidence for one exact local member.',inputSchema:z.object({id:z.string().regex(/^per_[A-Za-z0-9]+$/),member:z.string().optional()})},args=>lookup('/v1/people/'+args.id+(args.member?'?'+new URLSearchParams({member:args.member}):'')));
  mcp.registerTool('chapter_remove',{description:'Atomically remove 1–32 existing draft array rows using exact-before values, unique indices, current revision and expectedLength. No holes or partial writes; other rows retain order. Same role and independent review gates. No approval or canonical writes.',inputSchema:z.object({revision:z.number().int(),target:z.string(),pointer:z.string(),expectedLength:z.number().int().nonnegative(),removals:z.array(z.object({index:z.number().int().nonnegative(),before:z.unknown()})).min(1).max(32)})},args=>run('remove',args));
  mcp.registerTool('chapter_replace',{description:'Atomically replace 1–32 existing draft array rows with explicit exact-before values. Uses current revision and expectedLength; any stale row rejects the whole batch. Same role permissions and native review gates. No appends, generated judgments, approval or canonical writes.',inputSchema:z.object({revision:z.number().int(),target:z.string(),pointer:z.string(),expectedLength:z.number().int().nonnegative(),replacements:z.array(z.object({index:z.number().int().nonnegative(),before:z.unknown(),after:z.unknown()})).min(1).max(32)})},args=>run('replace',args));
  mcp.registerTool('chapter_append',{description:'Append 1–32 records with the exact revision and expectedLength. For a native identity array, each independent judgment may supply inventory, id, verdict, reason and evidence so the host can fill the sealed contract fields. No approval is granted.',inputSchema:z.object({revision:z.number().int(),target:z.string(),pointer:z.string(),expectedLength:z.number().int().nonnegative(),records:z.array(z.unknown()).min(1).max(32)})},args=>{
   try{return run('append',prepareAppend(root,id,role,args));}
   catch(error){return{isError:true,content:[{type:'text',text:error.message}]};}
  });
  mcp.registerTool('chapter_identity_append',{
   description:'Independent reviewer only. Append identity judgments to an initialized top-level native array. Provide the current sealed inventory ID and each record ID, verdict, source-specific reason, and verbatim Chinese evidence. The host fills exact contract fields. No approval is granted.',
   inputSchema:z.object({revision:z.number().int(),inventory:z.string(),field:z.enum(chapterIdentityCheckFields),expectedLength:z.number().int().nonnegative(),
    judgments:z.array(identityJudgment).min(1).max(32)})
  },args=>{
   try{return run('append',prepareChapterIdentityAppend(root,id,role,args));}
   catch(error){return{isError:true,content:[{type:'text',text:error.message}]};}
  });
  mcp.registerTool('people_source_units',{description:'Retrieve up to eight exact primary-source units named by dossier evidence, e.g. songshu:007:s0055. Returns Chinese and both English fields, with source-file hash. No inference or approval.',inputSchema:z.object({references:z.array(z.string().max(128)).min(1).max(8)})},args=>{
   try{
    const sources=new Map(),units=[];
    for(const ref of args.references){
     const match=/^([a-z0-9_-]+):(\d{3}):([^\s/:]+)$/.exec(ref);if(!match)throw Error('Use exact book:chapter:unit references');
     const key=match[1]+'/'+match[2];
     if(!sources.has(key)){
      const file=path.join(root,'data',match[1],match[2]+'.json');if(fs.realpathSync(file)!==file||fs.statSync(file).size>4*1024*1024)throw Error('Primary source needs a bounded sealed host packet');
      const bytes=fs.readFileSync(file);sources.set(key,{sha256:digest(bytes),units:contentUnits(JSON.parse(bytes))});
     }
     const source=sources.get(key),unit=source.units.find(u=>u.id===match[3]);if(!unit)throw Error('Primary source unit not found: '+ref);
     units.push({reference:ref,sourceFileSha256:source.sha256,zh:unit.zh,en:unit.en,literal:unit.literal,rawUnit:unit.source});
    }
    const text=JSON.stringify({evidenceOnly:true,units});if(Buffer.byteLength(text)>64000)throw Error('Primary evidence response exceeds 64 KiB; request fewer units');return{content:[{type:'text',text}]};
   }catch(error){return{isError:true,content:[{type:'text',text:error.message}]};}
  });
  return mcp;
 };
 return toNodeHandler(createMcpHandler(server,{legacy:'stateless',responseMode:'json'}));
}

export function chapterBootstrap(root,id,role,key){
 const dir=ownerDirectory(root,id),file=path.join(dir,role+'-bootstrap.json');
 const ticket=JSON.parse(fs.readFileSync(file,'utf8'));
 if(ticket.key!==key||Date.parse(ticket.expiresAt)<Date.now())throw Error('Bootstrap expired or unauthorized');
 // Node's synchronous consume precedes network writes: a second request cannot redeem it.
 fs.unlinkSync(file);
 const token=fs.readFileSync(path.join(dir,role+'-token'),'utf8');
 return{token,url:`https://grokbot-mcp.24histories.com/chapter-mcp/${id}/${role}`};
}
