import assert from 'node:assert/strict';
import { once } from 'node:events';
import fs from 'node:fs';
import { createServer } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { chapterMcpHandler } from './lib/people-chapter-mcp.mjs';
import { digest, ownerDirectory } from './lib/people-chapter-owner.mjs';
import { prepareChapterIdentityAppend } from './lib/people-chapter-identity-draft.mjs';
import { contentUnits } from './lib/people-content.mjs';

for (const tool of ['chapter_identity_append', 'chapter_append']) test(`${tool} writes exact identity contract metadata from the current sealed inventory`, async t => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'chapter-identity-draft-')));
  t.after(() => fs.rmSync(root, { recursive:true, force:true }));
  const id = 'jinshu-074-0123456789ab', dir = ownerDirectory(root, id);
  fs.mkdirSync(dir, { recursive:true });
  const write = (name, data) => fs.writeFileSync(path.join(dir, name + '.json'), JSON.stringify(data));
  const source = {content:[{type:'paragraph',sentences:[{id:'s0001',zh:'桓彝',translations:[{lang:'en',idiomatic:'Huan Yi',literal:'Huan Yi'}]}]}]};
  const extraction = {schemaVersion:2,claims:[]};
  const units = contentUnits(source).map(({ id, zh, en, literal, blockIndex }) => ({ id, zh, en, literal, blockIndex }));
  const contract = {id:'s0001',sourceHash:digest('桓彝'),englishHash:digest('Huan Yi'),literalHash:digest('Huan Yi'),mentions:['jinshu:074:m0001']};
  const inventory = {kind:'scope-limited-source-grouped-native-identity-inventory',scope:'jinshu/074',
    sourceHash:digest(JSON.stringify(units)),extractionHash:digest(JSON.stringify(extraction)),
    pages:[[{unitChecks:[{...contract,routing:{evidenceUnits:['s0001']}}]}]],counts:{unitChecks:1}};
  const inventoryBytes = JSON.stringify(inventory);
  write('source', source);
  write('extraction', extraction);
  write('inventory', inventory);
  write('identity-review', {unitChecks:[]});
  const pin = {id:'native-identity-inventory',file:path.relative(root,path.join(dir,'inventory.json')),
    bytes:Buffer.byteLength(inventoryBytes),sha256:digest(inventoryBytes),use:'chapter-only-source-grouped-current-native-skeletons-not-approval'};
  write('job', {book:'jinshu',chapter:'074',revision:8,status:'reviewing',artifacts:[pin]});
  const token = 'c'.repeat(64);
  fs.writeFileSync(path.join(dir,'reviewer-token'),token);

  const judgment = {id:'s0001',verdict:'supported',reason:'The heading names Huan Yi and both English fields retain his name.',evidence:[{unit:'s0001',quote:'桓彝'}]};
  const args = {revision:8,inventory:pin.id,field:'unitChecks',expectedLength:0,judgments:[judgment]};
  const prepare = (overrides, role='reviewer') => prepareChapterIdentityAppend(root,id,role,{...args,...overrides});
  assert.throws(()=>prepare({},'owner'),/Only the independent reviewer/);
  assert.throws(()=>prepare({revision:7}),/current independent review revision/);
  assert.throws(()=>prepare({expectedLength:1}),/expectedLength 0 at revision 8/);
  assert.throws(()=>prepare({judgments:[judgment,judgment]}),/already exists for s0001/);
  assert.throws(()=>prepare({judgments:[{...judgment,id:'s0002'}]}),/Unknown identity contract/);
  assert.throws(()=>prepare({judgments:[{...judgment,reason:'Placeholder'}]}),/substantive source reasoning/);
  assert.throws(()=>prepare({judgments:[{...judgment,evidence:[{unit:'s0001',quote:'桓異'}]}]}),/match source unit s0001 verbatim/);
  write('inventory', {...inventory,count:2});
  assert.throws(()=>prepare({}),/Sealed identity inventory changed/);
  write('inventory', inventory);
  write('extraction', {...extraction,claims:[{}]});
  assert.throws(()=>prepare({}),/current chapter source and extraction/);
  write('extraction', extraction);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir,'identity-review.json'))),{unitChecks:[]});
  assert.equal(fs.existsSync(path.join(dir,'operations.jsonl')),false);

  const server = createServer(chapterMcpHandler(root,id,'reviewer',token)).listen(0,'127.0.0.1');
  t.after(() => server.close());
  await once(server,'listening');
  const call = async arguments_ => {
    const response = await fetch('http://127.0.0.1:' + server.address().port, {
      method:'POST',
      headers:{'content-type':'application/json',accept:'application/json, text/event-stream'},
      body:JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/call',params:{name:tool,arguments:arguments_}}),
    });
    assert.equal(response.status,200);
    const text = await response.text(), line = text.split('\n').find(row=>row.startsWith('data:'));
    return JSON.parse(line ? line.slice(5) : text).result;
  };
  const marked = {inventory:pin.id,...judgment};
  const retained = {revision:8,target:'identity-review',pointer:'/unitChecks',expectedLength:0,records:[marked]};
  if (tool === 'chapter_append') {
    for (const invalid of [
      {...retained,pointer:'/unitChecks/0'},
      {...retained,records:[marked,judgment]},
      {...retained,records:[marked,{...marked,inventory:'different-inventory'}]},
      {...retained,records:[{...marked,mentions:[]}]},
      {...retained,records:[{...marked,evidence:[{unit:'s0001',quote:'桓異'}]}]},
    ]) assert.equal((await call(invalid)).isError,true);
    assert.equal(fs.existsSync(path.join(dir,'operations.jsonl')),false);
  }
  const result = await call(tool === 'chapter_append' ? retained : args);
  assert.equal(result.isError,undefined);
  assert.deepEqual(JSON.parse(result.content[0].text),{saved:true,revision:9,status:'reviewing',approvalGranted:false});
  const [stored] = JSON.parse(fs.readFileSync(path.join(dir,'identity-review.json'))).unitChecks;
  assert.deepEqual(stored,{...contract,...judgment});
  const operation = JSON.parse(fs.readFileSync(path.join(dir,'operations.jsonl'),'utf8'));
  assert.equal(operation.operation,'append');
  assert.equal(operation.role,'reviewer');
  assert.deepEqual(operation.args.records,[stored]);
  assert.throws(()=>prepare({revision:9,expectedLength:1}),/already exists for s0001/);
  if (tool === 'chapter_append') {
    write('date-report',{reviewedUnits:[]});
    const ordinary = await call({revision:9,target:'date-report',pointer:'/reviewedUnits',expectedLength:0,records:['s0001']});
    assert.equal(ordinary.isError,undefined);
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir,'date-report.json'))),{reviewedUnits:['s0001']});
  }
});
