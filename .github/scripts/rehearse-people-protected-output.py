#!/usr/bin/env python3
'''Read-only rehearsal of archive verification using an already released, authenticated master bundle.'''
import base64
import hashlib
import io
import json
import os
import runpy
import subprocess
import sys
import tarfile
import tempfile
import time
import zipfile
from pathlib import Path

consumer = runpy.run_path('.github/scripts/consume-verified-pages-output.py')
require = consumer['require']
repo = os.environ['GITHUB_REPOSITORY']
old_master = 'd58a7a6610ce337577ee73b234c407c84efeeb18'
pr_checkout = 'b7751a21cfdd4fe0868b701e883672ff673e7fee'
pr_run, previous_master_run = 47798834902, 47805288306
archive_id, pr_contribution_id, master_contribution_id = 16055996441, 16051818860, 16055269992
scope_path = 'liangshu-008/qualification-and-contribution.json'
def api(route):
    return consumer['read_github'](repo, route)

require(os.environ.get('GITHUB_ACTIONS') == 'true' and os.environ.get('RUNNER_ENVIRONMENT') == 'github-hosted',
        'Rehearsal must remain on GitHub-hosted CI')
require(len(sys.argv) == 2, 'Provide the hosted receipt path')

# The two historic builds used identical tracked inputs. Only the historic
# master run packaged its website. No PR-produced archive is promoted here.
master = api(f'actions/runs/{previous_master_run}')
consumer['verify_workflow_run'](master, repo, old_master)
pr = api(f'actions/runs/{pr_run}')
require(pr['repository']['full_name'] == repo and pr['head_repository']['full_name'] == repo
        and pr['event'] == 'pull_request' and pr['path'] == master['path']
        and pr['status'] == 'completed' and pr['conclusion'] == 'success', 'Unexpected protected PR provenance')
pr_commit = api(f'git/commits/{pr_checkout}')
master_commit = api(f'git/commits/{old_master}')
require(pr['head_sha'] in {p['sha'] for p in pr_commit['parents']}
        and pr_commit['tree']['sha'] == master_commit['tree']['sha'], 'Historic checked-out PR tree differs')
for code in ('.github/scripts/consume-verified-pages-output.py','scripts/lib/people-release-web-proof.mjs',
             'scripts/lib/people-content.mjs','functions/lib/people-shards.js'):
    pinned = api(f'contents/{code}?ref={old_master}')
    require(Path(code).read_bytes() == base64.b64decode(pinned['content']), f'Rehearsal verifier code differs: {code}')

def verification_asset(asset_id, run):
    meta = api(f'actions/artifacts/{asset_id}')
    require(meta['id'] == asset_id and not meta['expired']
            and meta['workflow_run']['id'] == run['id']
            and meta['workflow_run']['head_sha'] == run['head_sha'], 'Unexpected artifact origin')
    return meta

def contribute(asset, run):
    meta = verification_asset(asset, run)
    require(meta['name'] == 'changed-people-chapter-contributions' and meta['size_in_bytes'] < 2 * 1024**2,
             'Unexpected contribution artifact')
    body = subprocess.check_output(['gh','api',f'repos/{repo}/actions/artifacts/{asset}/zip'])
    require(len(body) == meta['size_in_bytes'] and 'sha256:' + hashlib.sha256(body).hexdigest() == meta['digest'],
            'Contribution download checksum mismatch')
    with zipfile.ZipFile(io.BytesIO(body)) as z:
        require(0 < z.getinfo(scope_path).file_size < 1024**2, 'Contribution receipt exceeds its size budget')
        return json.loads(z.read(scope_path))

pr_record = contribute(pr_contribution_id, pr)
master_record = contribute(master_contribution_id, master)
for key in ('scope', 'inputs', 'qualifiedGateEvidence', 'personTargets', 'mentionTargets', 'identityInputs', 'ebookContribution'):
    require(pr_record[key] == master_record[key], f'Protected contribution changed: {key}')
require(pr_record['ebookContribution']['verified'] is True
        and pr_record['ebookContribution']['wholeBookCertified'] is False, 'Expected verified private chapter contribution')
require(pr_record['websiteContribution']['pages'] == master_record['websiteContribution']['pages'], 'Profile page seals changed')
asset = verification_asset(archive_id, master)
attempt = master['run_attempt']
require(asset['name'] == f'verified-master-pages-{old_master}-{previous_master_run}-{attempt}'
        and 0 < asset['size_in_bytes'] < consumer['ARTIFACT_LIMIT'] + 1024**2, 'Unexpected master Pages archive')
with tempfile.TemporaryDirectory(dir=os.environ['RUNNER_TEMP']) as tmp:
    stage = Path(tmp)
    downloaded, verified = stage/'asset.zip', stage/'verified'
    started = time.monotonic()
    with downloaded.open('xb') as out:
        subprocess.run(['gh','api',f'repos/{repo}/actions/artifacts/{archive_id}/zip'],stdout=out,check=True)
    download_seconds = time.monotonic() - started
    require(downloaded.stat().st_size == asset['size_in_bytes']
            and 'sha256:' + consumer['digest_file'](downloaded) == asset['digest'], 'Archive ZIP checksum mismatch')
    started = time.monotonic()
    proof = consumer['verify_zip'](downloaded,verified,old_master)
    verify_seconds = time.monotonic() - started
    node_input = stage/'contribution.json'
    node_input.write_text(json.dumps(master_record))
    expected = set(json.loads(subprocess.check_output(['node','--input-type=module','-e', '''
import fs from 'node:fs';
import { personPageShardName } from './functions/lib/people-shards.js';
const { personTargets }=JSON.parse(fs.readFileSync(process.argv[1]));
console.log(JSON.stringify(personTargets.map(({slug})=>'public/data/people/pages/'+personPageShardName(slug)+'.json')));
''',str(node_input)])))
    status_path = 'public/data/people/site-status.json'
    expected.add(status_path)
    require(len(expected) <= len(master_record['personTargets'])+1, 'Unexpected requested shard inventory')
    selected=stage/'selected'
    started = time.monotonic()
    found=set()
    # The complete archive passed the production path, type and quota checks.
    # Materialize only the certified status and the release's needed shards.
    with tarfile.open(verified/consumer['ARCHIVE'],'r|gz') as archive:
        for entry in archive:
            if entry.name not in expected: continue
            target=selected/entry.name
            target.parent.mkdir(parents=True,exist_ok=True)
            with archive.extractfile(entry) as stream:
                target.write_bytes(stream.read(25*1024*1024+1))
            found.add(entry.name)
    require(found==expected,'Missing expected native website shards')
    subprocess.run(['node','--input-type=module','-e', '''
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { readChapterWebsiteProof } from './scripts/lib/people-release-web-proof.mjs';
const d=JSON.parse(fs.readFileSync(process.argv[1]));
const actual=readChapterWebsiteProof({ outputRoot:process.argv[2],identityInputs:d.identityInputs,
  gateEvidence:d.qualifiedGateEvidence[0],personTargets:d.personTargets });
assert.deepEqual(actual,d.websiteContribution);
''',str(node_input),str(selected/'public')],check=True)
    profile_replay_seconds=time.monotonic()-started

    def certified_gates(metadata):
        publication,certificate=metadata['publication'],metadata['certificate']
        require(metadata['published'] is True and metadata['preview'] is False
                and publication['mode']=='certified-scope'
                and certificate['kind']=='certified-website-people','Expected certified public chapters')
        indexed={}
        for row in certificate['gates']:
            scope=(row['book'],row['chapter'])
            require(scope not in indexed and type(row['personCount']) is int and row['personCount']>=0,
                    'Invalid or duplicate chapter count')
            indexed[scope]=row['personCount']
        require(len(indexed)==publication['qualifiedChapters']
                and sum(total>0 for total in indexed.values())==publication['publishedNonemptyChapters'],
                'Certified chapter inventory disagrees with publication totals')
        return indexed

    status=json.loads((selected/status_path).read_bytes())
    live=json.loads(subprocess.check_output(['curl','--proto','=https','--fail','--silent','--show-error',
         '--max-time','20','--max-filesize','8388608','--header','Cache-Control: no-cache',
         'https://24histories.com/data/people/site-status.json']))
    before,after=certified_gates(live),certified_gates(status)
    require(before.keys()<=after.keys() and all(not count or after[key] for key,count in before.items()),
            'Historic archive cannot retain the current live chapter inventory')
    continuity={'liveProjection':live['certificate']['projection'],'retainedQualifiedChapters':len(before),
                'candidateQualifiedChapters':len(after)}

record={'rehearsalOnly':True,'deploymentAuthorized':False,'sourceCommit':old_master,'sameProtectedPrCheckoutTree':pr_commit['tree']['sha'],
        'protectedPrCheckout':pr_checkout,'protectedPrRun':pr_run,'historicMasterRun':previous_master_run,
        'archive':archive_id,'archiveDigest':asset['digest'],'archiveBytes':asset['size_in_bytes'],
        'downloadSeconds':round(download_seconds,3),'archiveVerifierSeconds':round(verify_seconds,3),
        'profileReplaySeconds':round(profile_replay_seconds,3),'scope':master_record['scope'],
        'verifiedProfileHtmlSeals':len(master_record['websiteContribution']['pages']),
        'matchingRecordedPrivateEbookContribution':True,'freshEbookRenderRun':False,
        'qualifiedGateContinuity':continuity,'proof':proof}
Path(sys.argv[1]).write_text(json.dumps(record,indent=2)+'\n')
print(json.dumps(record))
