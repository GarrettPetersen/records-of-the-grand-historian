import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

export function reconcile(scope,evidence,history,expectedReviewed) {
  const base=process.env.SOURCE, name=scope.book+scope.chapter;
  const registry=path.resolve('data/people/generated/identity-dossiers',base);
  const current=path.join(evidence,'current'), reconciled=path.join(evidence,'reconciled');
  const output=path.join(process.env.RUNNER_TEMP,'retained-native',name);
  fs.mkdirSync(output,{recursive:true});
  const native=(file,...args)=>execFileSync(process.execPath,[file,...args],{stdio:'inherit'});
  native('scripts/prepare-people-chapter-identity.mjs','--book',scope.book,'--chapter',scope.chapter,'--source-revision',base,
    '--registry',registry,'--out',current);
  native('scripts/reconcile-people-identity-reviews-worker.mjs','--current-plan',path.join(current,'plan.json'),'--source-revision',base,
    '--history',history,'--registry',registry,'--out',reconciled);
  const receipt=JSON.parse(fs.readFileSync(path.join(reconciled,'reconciliation-receipt.json')));
  for (const file of ['reconciliation-receipt.json','composition.json'])
    fs.copyFileSync(path.join(reconciled,file),path.join(output,file));
  if(receipt.allCasesCovered){
    assert.equal(receipt.reviewedCases,expectedReviewed);
    const file=scope.chapter+'.json', accepted=path.join(evidence,file);
    native('scripts/record-people-chapter-identity-worker.mjs','--composition',path.join(reconciled,'composition.json'),
      '--source-revision',base,'--registry',registry,'--out',accepted);
    fs.copyFileSync(accepted,path.join(output,file));
  }
}
