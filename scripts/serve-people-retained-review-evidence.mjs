import assert from 'node:assert/strict';
import {createHash,timingSafeEqual} from 'node:crypto';
import {createServer} from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import {McpServer,WebStandardStreamableHTTPServerTransport} from '@modelcontextprotocol/server';
import {toNodeHandler} from '@modelcontextprotocol/node';
import * as z from 'zod/v4';
import {validatePreparedIdentityReviewArtifacts} from './prepare-people-chapter-identity.mjs';

const [artifactDirectory, tokenFile, addressFile, expectedScope, sourceRevision, expectedPacketSha, auditFile, ...extra] = process.argv.slice(2);
assert(!extra.length && artifactDirectory && tokenFile && addressFile && auditFile,
  'Pass the sealed directory, private token file, fresh address file, scope, source revision, packet hash and fresh audit file');
assert.match(expectedScope ?? '', /^[a-z0-9_-]+\/[0-9]{3}$/u);
assert.match(sourceRevision ?? '', /^[a-f0-9]{40}$/u);
assert.match(expectedPacketSha ?? '', /^[a-f0-9]{64}$/u);
const [book,chapter] = expectedScope.split('/');
const scope = {book,chapter};
const tokenStat = fs.lstatSync(tokenFile);
assert(tokenStat.isFile() && (tokenStat.mode & 0o077) === 0, 'Expected a regular private token file');
const token = fs.readFileSync(tokenFile,'utf8').trim();
assert.match(token,/^[0-9a-f]{64}$/u);
const authorization = Buffer.from('Bearer '+token);
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const partDir = fs.realpathSync(artifactDirectory);
function read(name) {
  assert.match(name,/^(?:[a-z-]+|transport-part-[0-9]{3})\.json$/u);
  const file=path.join(partDir,name);
  assert.equal(fs.realpathSync(file),file);
  assert(fs.lstatSync(file).isFile(),'Expected a regular sealed artifact');
  return fs.readFileSync(file);
}
const receipt = JSON.parse(read('preparation-receipt.json'));
const sealed = read('source-review-packet.json');
const packet = JSON.parse(sealed);
assert.deepEqual(packet.scope,scope);
assert.deepEqual(receipt.scope,scope);
assert.equal(packet.plan.fingerprint,receipt.planFingerprint);
assert.equal(sha(sealed),expectedPacketSha);
assert.equal(receipt.sourcePacketSha256,expectedPacketSha);
assert.equal(receipt.sourceRevision,sourceRevision);
assert.equal(packet.registryReuse.sourceRevision,sourceRevision);
const commonBytes = read('transport-packet.json');
const common = JSON.parse(commonBytes);
const reviewParts = (receipt.reviewParts ?? []).map((row,index)=>{
  assert.equal(row.file,'transport-part-'+String(index+1).padStart(3,'0')+'.json');
  const bytes=read(row.file), part=JSON.parse(bytes);
  assert.equal(sha(bytes),row.sha256);
  assert.equal(bytes.length,row.bytes);
  assert.deepEqual(part.scope,scope);
  assert.equal(part.sourcePacketSha256,expectedPacketSha);
  assert.equal(part.planFingerprint,receipt.planFingerprint);
  assert.deepEqual(part.reviewCases.map(item=>item.caseId),row.caseIds);
  return part;
});
const verified = validatePreparedIdentityReviewArtifacts({packet,transport:common,receipt,reviewParts});
assert(sealed.equals(verified.sourceBytes)&&commonBytes.equals(verified.transportBytes));
const parts = reviewParts.length ? reviewParts : [common];
assert.deepEqual(parts.flatMap(part=>part.reviewCases.map(row=>row.caseId)),packet.plan.cases.map(row=>row.id));
const lookup = new Map(common.reviewCases.map(row=>[row.caseId,row]));
assert.equal(lookup.size,packet.plan.cases.length);
const scopeIs = unit => unit.book===scope.book&&unit.chapter===scope.chapter;
const asBilingual = ({book,chapter,id,zh,en,literal})=>({book,chapter,id,zh,en,literal});
const chapterUnits = packet.units.filter(scopeIs).map(asBilingual);
assert.deepEqual(common.units.filter(scopeIs).map(asBilingual),chapterUnits,
  'Common transport must include every sealed target unit in source order');
fs.writeFileSync(auditFile,JSON.stringify({event:'opened',scope,sourceRevision,plan:receipt.planFingerprint})+'\n',{flag:'wx',mode:0o600});
const evidenceKey = unit => unit.book+':'+unit.chapter+':'+unit.id;
const pages=(rows,offset,limit)=>{
  assert(offset<=rows.length,'Offset exceeds sealed evidence');
  return {total:rows.length,offset,rows:rows.slice(offset,offset+limit),nextOffset:offset+limit<rows.length?offset+limit:null};
};
const pageArgs={offset:z.number().int().nonnegative().default(0),limit:z.number().int().min(1).max(10).default(6)};
const caseId=z.string().regex(/^sha256:[0-9a-f]{64}$/u);

function registered() {
  const server = new McpServer({name:'retained-identity-evidence',version:'1.0.0'},
    {instructions:'Read-only sealed evidence for one chapter. Review native identifier membership separately from cross-record uncertainty. Verify exact primary quotations. This server records no approval.'});
  const serve = (tool,value) => {
    const json=JSON.stringify(value);
    assert(Buffer.byteLength(json)<=65536,'This page exceeds 64 KiB. Request fewer rows.');
    fs.appendFileSync(auditFile,JSON.stringify({tool,bytes:Buffer.byteLength(json)})+'\n');
    return {content:[{type:'text',text:json}]};
  };
  server.registerTool('review_manifest',{description:'Read the exact review contract, parts and output schema.',inputSchema:z.object({})},()=>serve('review_manifest',{
    scope,revision:receipt.sourceRevision,sourcePacketSha256:receipt.sourcePacketSha256,planFingerprint:receipt.planFingerprint,
    authorAgentIds:packet.authorAgentIds,parts:parts.map((part,index)=>({number:index+1,cases:part.reviewCases.length})),
    chapterUnits:chapterUnits.length,reportSchema:packet.requiredReport,instructions:packet.instructions
  }));
  server.registerTool('review_cases',{description:'Page explicit case ownership and proposed decisions for one part.',inputSchema:z.object({
    part:z.number().int().min(1).max(parts.length),...pageArgs})},({part,offset,limit})=>serve('review_cases',pages(parts[part-1].reviewCases,offset,limit)));
  server.registerTool('chapter_units',{description:'Page every exact unit of the subject chapter in Chinese and both English fields.',
    inputSchema:z.object(pageArgs)},({offset,limit})=>serve('chapter_units',pages(chapterUnits,offset,limit)));
  server.registerTool('case_people',{description:'Page the local records and exact canonical anchor for one owned case.',inputSchema:z.object({
    caseId,...pageArgs,limit:z.number().int().min(1).max(3).default(3)})},({caseId,offset,limit})=>{
    const hit=lookup.get(caseId); assert(hit,'Unknown exact case ID');
    const ids=new Set([...hit.localPeople,hit.canonicalMembership.anchorLocalId]);
    return serve('case_people',pages(common.people.filter(row=>ids.has(row.localId)),offset,limit));
  });
  server.registerTool('case_primary_units',{description:'Page exact canonical-anchor passages, or use includeChapter to retrieve specific target text already available through chapter_units.',
    inputSchema:z.object({caseId,...pageArgs,includeChapter:z.boolean().default(false),references:z.array(z.string().max(100)).max(10).optional()})},({caseId,offset,limit,includeChapter,references})=>{
    const hit=lookup.get(caseId); assert(hit,'Unknown exact case ID');
    const ids=new Set([...hit.localPeople,hit.canonicalMembership.anchorLocalId]);
    const wanted=new Set();
    for(const person of common.people.filter(row=>ids.has(row.localId))){
      const prefix=person.localId.split(':').slice(0,2).join(':')+':';
      for(const claim of person.claims)for(const key of claim[4])wanted.add(key.includes(':')?key:prefix+key);
      for(const mention of person.mentions)wanted.add(mention[1].includes(':')?mention[1]:prefix+mention[1]);
    }
    const found=common.units.filter(unit=>wanted.has(evidenceKey(unit)));
    assert.equal(found.length,wanted.size,'A required primary passage is missing');
    if(references)assert(references.every(key=>wanted.has(key)), 'A requested unit is outside this case evidence');
    const requested=references?new Set(references):null;
    const selected=found.filter(unit=>requested?requested.has(evidenceKey(unit)):includeChapter||!scopeIs(unit));
    return serve('case_primary_units',pages(selected,offset,limit));
  });
  server.registerTool('case_candidates',{description:'Read bounded candidate dossier headers. An empty or truncated list grants no identity conclusion.',
    inputSchema:z.object({caseId})},({caseId})=>{
    const hit=lookup.get(caseId); assert(hit,'Unknown exact case ID');
    const ids=new Set(hit.candidateDossiers);
    return serve('case_candidates',common.candidateDossiers.filter(row=>ids.has(row.id)));
  });
  return server;
}
const handler=toNodeHandler({fetch:async request=>{
  const app=registered();
  const transport=new WebStandardStreamableHTTPServerTransport({sessionIdGenerator:undefined,enableJsonResponse:true});
  await app.connect(transport);
  try { return await transport.handleRequest(request); }
  finally { await transport.close(); await app.close(); }
}});
const server = createServer((request,response)=>{
  const value=Buffer.from(request.headers.authorization??'');
  if(request.method!=='POST'||request.url!=='/mcp'||
      value.length!==authorization.length||!timingSafeEqual(value,authorization)){
    response.writeHead(404,{'cache-control':'no-store'}).end();
    return;
  }
  response.setHeader('cache-control','no-store');
  void handler(request,response);
});
server.requestTimeout=15000;
server.headersTimeout=10000;
server.keepAliveTimeout=3000;
server.listen(0,'127.0.0.1',()=>{
  fs.writeFileSync(addressFile,JSON.stringify({pid:process.pid,port:server.address().port,
    version:receipt.planFingerprint,scope,openedAt:new Date().toISOString()})+'\n',{flag:'wx',mode:0o600});
});
const expire=setTimeout(()=>server.close(),2*60*60*1000);
expire.unref();
process.on('SIGTERM',()=>{clearTimeout(expire);server.close();});
