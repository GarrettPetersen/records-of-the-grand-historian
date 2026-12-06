import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {chapterOperation, ownerDirectory} from './lib/people-chapter-owner.mjs';

test('date draft mutations require verbatim witnesses and rejected batches save no rows', t => {
 const root = fs.mkdtempSync(path.join(os.tmpdir(), 'date-write-test-'));
 t.after(() => fs.rmSync(root, {recursive:true, force:true}));
 const id = 'jinshu-074-0123456789ab';
 const dir = ownerDirectory(root,id);
 fs.mkdirSync(dir,{recursive:true});
 const put = (name, value) => fs.writeFileSync(path.join(dir, name + '.json'), JSON.stringify(value));
 put('job',{revision:0,status:'reviewing'});
 put('source',{content:[{type:'paragraph',sentences:[{id:'s0116',zh:'石虔以甯遠將軍。'}]}]});
 const wrong = id => ({id,evidence:[{unit:'s0116',quote:'以寧遠將軍'}]});
 const right = id => ({id,evidence:[{unit:'s0116',quote:'以甯遠將軍'}]});
 put('date-report',{itemChecks:[wrong('claim-58')]});
 const mutate = (op,args) => chapterOperation(root,id,'reviewer',op,{target:'date-report',revision:0,...args});
 const draft = () => JSON.parse(fs.readFileSync(path.join(dir,'date-report.json')));
 assert.throws(() => mutate('append',{pointer:'/itemChecks',expectedLength:1,records:[right('claim-102'),wrong('claim-103')]}),/claim-103.*s0116/);
 assert.deepEqual(draft().itemChecks,[wrong('claim-58')]);
 assert.equal(fs.existsSync(path.join(dir,'operations.jsonl')),false);
 assert.throws(() => mutate('patch',{pointer:'/itemChecks/-',add:true,after:{id:'claim-102',evidence:[]}}),/claim-102.*missing Chinese witness/);
 assert.throws(() => mutate('replace',{pointer:'/itemChecks',expectedLength:1,replacements:[{index:0,before:wrong('claim-58'),after:wrong('claim-58')}]}),/claim-58.*s0116/);
 const appended = mutate('append',{pointer:'/itemChecks',expectedLength:1,records:[right('claim-102')]});
 assert.equal(appended.revision,1);
 assert.throws(() => mutate('patch',{pointer:'/itemChecks/1/evidence/0/quote',before:'以甯遠將軍',after:'以寧遠將軍',revision:1}),/claim-102.*s0116/);
 const corrected = mutate('replace',{pointer:'/itemChecks',expectedLength:2,revision:1,replacements:[{index:0,before:wrong('claim-58'),after:right('claim-58')}]});
 assert.equal(corrected.revision,2);
 assert.deepEqual(draft().itemChecks,[right('claim-58'),right('claim-102')]);
 assert.equal(mutate('patch',{pointer:'/personChecks',add:true,after:[],revision:2}).revision,3);
 assert.throws(() => mutate('append',{pointer:'/personChecks',expectedLength:0,revision:3,
  records:[{id:'p019',evidence:[{unit:'s0117',quote:'以甯遠將軍'}]}]}),/p019.*s0117/);
 assert.deepEqual(draft().personChecks,[]);
 assert.equal(mutate('append',{pointer:'/personChecks',expectedLength:0,revision:3,
  records:[right('p019')]}).revision,4);
});
