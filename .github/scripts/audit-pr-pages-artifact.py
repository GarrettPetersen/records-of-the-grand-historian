#!/usr/bin/env python3
"""Verify one isolated protected PR archive without granting release authority."""
import hashlib
import json
import os
import re
import runpy
import subprocess
import sys
import tarfile
import tempfile
import time
import zipfile
from pathlib import Path

consumer = runpy.run_path('.github/scripts/consume-verified-pages-output.py')
require, digest_file = consumer['require'], consumer['digest_file']
repo = os.environ['GITHUB_REPOSITORY']
temp = Path(os.environ['RUNNER_TEMP'])
pr = json.loads(Path(os.environ['GITHUB_EVENT_PATH']).read_bytes())['pull_request']
revision = os.environ['GITHUB_SHA']
run_id, attempt = map(int, [os.environ['GITHUB_RUN_ID'], os.environ['GITHUB_RUN_ATTEMPT']])
status_path = 'public/data/people/site-status.json'


def git(*args):
    return subprocess.check_output(['git', *args], text=True).strip()


def sha(data):
    return 'sha256:' + hashlib.sha256(data).hexdigest()


def api(route):
    return consumer['read_github'](repo, route)


def provenance():
    require(os.environ.get('GITHUB_ACTIONS') == 'true' and os.environ.get('RUNNER_ENVIRONMENT') == 'github-hosted'
            and os.environ['GITHUB_EVENT_NAME'] == 'pull_request' and pr['head']['repo']['full_name'] == repo
            and pr['head']['ref'] == 'codex/people-pr-archive-origin-pilot-20261207' and pr['base']['ref'] == 'master',
            'Expected the isolated PR rehearsal')
    require(git('rev-parse', 'HEAD') == revision, 'Checkout differs from the protected PR revision')
    parents = re.findall(r'^parent ([0-9a-f]{40})$', git('cat-file', 'commit', revision).split('\n\n', 1)[0], re.M)
    require(parents == [pr['base']['sha'], pr['head']['sha']], 'Unexpected protected PR merge parents')
    return {'version': 2, 'repository': repo, 'pullRequest': pr['number'], 'head': pr['head']['sha'],
            'base': pr['base']['sha'], 'checkout': revision, 'tree': git('rev-parse', 'HEAD^{tree}'),
            'run': run_id, 'attempt': attempt,
            'dependencyManifest': sha(subprocess.check_output(['git', 'show', f'{revision}:package.json'])),
            'nodeVersion': subprocess.check_output(['node', '--version'], text=True).strip(), 'releaseAuthorized': False}


def verify_chapter_receipt(receipt):
    require(receipt['scope'] == {'book': 'xintangshu', 'chapter': '012'}
            and receipt['dataQualified'] is True and receipt['livePublished'] is False
            and receipt['ebookContribution']['verified'] is True
            and receipt['ebookContribution']['wholeBookCertified'] is False, 'Wrong native chapter receipt')
    inputs = {'source': 'data/xintangshu/012.json', 'extraction': 'data/people/extractions/xintangshu/012.json',
              'editorial': 'data/people/editorial-decisions/xintangshu/012.json', 'dateAudit': 'data/people/date-audits/xintangshu/012.json'}
    for key, file in inputs.items():
        require(sha(subprocess.check_output(['git', 'show', f'{revision}:{file}'])) == receipt['inputs'][key],
                f'Native chapter input differs: {key}')
    identity_bytes = subprocess.check_output(['git','show',f'{revision}:data/people/identity-reviews/xintangshu/012.json'])
    identity_digest = subprocess.check_output(['node','--input-type=module','-e', '''
import fs from 'node:fs';
import {peopleDigest} from './scripts/lib/people-identity-seal.mjs';
console.log(peopleDigest(JSON.parse(fs.readFileSync(0))));
'''],input=identity_bytes).decode().strip()
    require(receipt['qualifiedGateEvidence'][0]['identityReview']==identity_digest,
            'Captured canonical identity evidence differs from the checkout')



def seal(out, expected):
    bundle = temp / 'pr-rehearsal-pages'
    receipt = (temp / 'pr-rehearsal-kdp' / 'qualification-and-contribution.json').read_bytes()
    data = json.loads(receipt)
    verify_chapter_receipt(data)
    require(data['websiteContribution']['projection'] == json.loads((bundle / 'proof.json').read_bytes())['projection'],
            'Contribution evidence differs from the built website')
    out.mkdir()
    # npm install creates this file on the native build runner. The consumer
    # authenticates the producer artifact and independently pins package.json.
    record = {**expected, 'producerLockfile': sha(Path('package-lock.json').read_bytes()),
              'chapterReceiptSha256': sha(receipt),
              'bundleManifestSha256': sha((bundle / 'SHA256SUMS').read_bytes()),
              'websiteProofSha256': sha((bundle / 'proof.json').read_bytes())}
    (out / 'provenance.json').write_text(json.dumps(record, indent=2) + '\n')
    (out / 'chapter-receipt.json').write_bytes(receipt)


def verify_producer():
    run = api(f'actions/runs/{run_id}')
    require(run['path'] == '.github/workflows/master-build-gate.yml' and run['event'] == 'pull_request'
            and run['head_sha'] == pr['head']['sha'] and run['run_attempt'] == attempt
            and run['repository']['full_name'] == repo and run['head_repository']['full_name'] == repo, 'Wrong workflow run')
    jobs = api(f'actions/runs/{run_id}/attempts/{attempt}/jobs')['jobs']
    producer = [j for j in jobs if j['name'] == 'master-build' and j['conclusion'] == 'success']
    require(len(producer) == 1, 'Expected one successful native producer')
    steps = {row['name']: row['conclusion'] for row in producer[0]['steps']}
    for name in ('Build and validate the full site', 'Render and seal a PR-origin archive',
                 'Upload the isolated PR website archive', 'Upload the isolated PR provenance'):
        require(steps.get(name) == 'success', f'Missing successful producer step: {name}')


def download(family, destination, limit):
    name = f'{family}-{revision}-{attempt}'
    entries = api(f'actions/runs/{run_id}/artifacts?name={name}&per_page=100')['artifacts']
    matching = [x for x in entries if x['name'] == name and not x['expired']]
    require(len(matching) == 1, 'Expected a unique archive from this attempt')
    meta = matching[0]
    require(0 < meta['size_in_bytes'] < limit and meta['workflow_run']['id'] == run_id
            and meta['workflow_run']['head_sha'] == pr['head']['sha'], 'Wrong archive origin or size')
    with destination.open('xb') as file:
        subprocess.run(['gh', 'api', f'repos/{repo}/actions/artifacts/{meta["id"]}/zip'], stdout=file, check=True)
    require(destination.stat().st_size == meta['size_in_bytes'] and 'sha256:' + digest_file(destination) == meta['digest'],
            'Artifact size or digest mismatch')
    return meta


def attest(record, expected):
    for key, value in expected.items():
        require(record.get(key) == value, f'Archive provenance mismatch: {key}')
    lockfile = record.get('producerLockfile')
    require(isinstance(lockfile, str) and re.fullmatch(r'sha256:[0-9a-f]{64}', lockfile),
            'Missing producer dependency lockfile fingerprint')


def certified_gates(status):
    p, c = status['publication'], status['certificate']
    require(status['published'] is True and status['preview'] is False and p['mode'] == 'certified-scope'
            and c['kind'] == 'certified-website-people', 'Expected certified production gates')
    gates = {}
    for row in c['gates']:
        key = (row['book'], row['chapter'])
        require(key not in gates and type(row['personCount']) is int and row['personCount'] >= 0, 'Invalid chapter gate')
        gates[key] = row['personCount']
    require(len(gates) == p['qualifiedChapters'] and sum(x > 0 for x in gates.values()) == p['publishedNonemptyChapters'],
            'Incomplete certified chapter inventory')
    return gates


def replay_profile_proof(archive, stage, receipt):
    receipt_file = stage / 'receipt.json'
    receipt_file.write_bytes(receipt)
    files = set(json.loads(subprocess.check_output(['node', '--input-type=module', '-e', '''
import fs from 'node:fs';
import {personPageShardName} from './functions/lib/people-shards.js';
const {personTargets}=JSON.parse(fs.readFileSync(process.argv[1]));
console.log(JSON.stringify(personTargets.map(x=>'public/data/people/pages/'+personPageShardName(x.slug)+'.json')));
''', str(receipt_file)])))
    files.add(status_path)
    found = set()
    selected = stage / 'selected'
    with tarfile.open(archive, 'r|gz') as tar:
        for entry in tar:
            if entry.name not in files:
                continue
            file = selected / entry.name
            file.parent.mkdir(parents=True, exist_ok=True)
            with tar.extractfile(entry) as stream:
                file.write_bytes(stream.read(25 * 1024**2 + 1))
            found.add(entry.name)
    require(found == files, 'Archive lacks verified profile shards')
    subprocess.run(['node', '--input-type=module', '-e', '''
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {readChapterWebsiteProof} from './scripts/lib/people-release-web-proof.mjs';
const r=JSON.parse(fs.readFileSync(process.argv[1]));
assert.deepEqual(readChapterWebsiteProof({outputRoot:process.argv[2],identityInputs:r.identityInputs,
  gateEvidence:r.qualifiedGateEvidence[0],personTargets:r.personTargets}),r.websiteContribution);
''', str(receipt_file), str(selected / 'public')], check=True)
    return json.loads((selected / status_path).read_bytes())


def consume(out, expected):
    verify_producer()
    with tempfile.TemporaryDirectory(dir=temp) as folder:
        stage = Path(folder)
        started = time.monotonic()
        proof_zip, pages_zip = stage / 'provenance.zip', stage / 'pages.zip'
        meta_proof = download('pr-pages-rehearsal-proof', proof_zip, 2 * 1024**2)
        with zipfile.ZipFile(proof_zip) as z:
            require(set(z.namelist()) == {'provenance.json', 'chapter-receipt.json'} and len(z.namelist()) == 2
                    and sum(i.file_size for i in z.infolist()) < 2 * 1024**2, 'Unexpected provenance inventory')
            record, receipt = json.loads(z.read('provenance.json')), z.read('chapter-receipt.json')
        attest(record, expected)
        try:
            attest({**record, 'tree': '0' * 40}, expected)
        except ValueError:
            pass
        else:
            raise ValueError('Changed source tree was accepted')
        require(sha(receipt) == record['chapterReceiptSha256'], 'Private contribution fingerprint differs')
        data = json.loads(receipt)
        verify_chapter_receipt(data)
        meta_pages = download('pr-pages-rehearsal', pages_zip, consumer['ARTIFACT_LIMIT'] + 1024**2)
        verified = stage / 'verified'
        proof = consumer['verify_zip'](pages_zip, verified, revision)
        require(sha((verified / 'SHA256SUMS').read_bytes()) == record['bundleManifestSha256']
                and sha((verified / 'proof.json').read_bytes()) == record['websiteProofSha256'],
                'Pages archive was not bound to provenance')
        status = replay_profile_proof(verified / consumer['ARCHIVE'], stage, receipt)
        live = json.loads(subprocess.check_output(['curl', '--proto', '=https', '--fail', '--silent', '--show-error',
                          '--max-time', '20', '--max-filesize', '8388608', '--header', 'Cache-Control: no-cache',
                          'https://24histories.com/data/people/site-status.json']))
        before, after = certified_gates(live), certified_gates(status)
        require(before.keys() <= after.keys() and all(not count or after[key] for key, count in before.items()),
                'Rehearsal archive regresses the live people inventory')
        result = {**record, 'prOriginArchiveDigest': meta_pages['digest'], 'prOriginArchiveId': meta_pages['id'],
                  'proofArtifact': meta_proof['id'], 'archiveBytes': meta_pages['size_in_bytes'], 'profileSeals': data['people'],
                  'liveChaptersPreserved': len(before), 'archiveQualifiedChapters': len(after),
                  'privateEbookProof': data['ebookContribution'], 'privateEbookRerenderAtProtectedProducer': True,
                  'privateEbookRerenderAtConsumer': False, 'rehearsalOnly': True,
                  'verificationSeconds': round(time.monotonic() - started, 3), 'projection': proof['projection']}
    out.write_text(json.dumps(result, indent=2) + '\n')
    print(json.dumps(result))


require(len(sys.argv) == 3 and sys.argv[1] in {'seal', 'consume'}, 'Use seal or consume with a new hosted output path')
out = Path(sys.argv[2])
require(out.is_absolute() and out.parent.resolve() == temp.resolve() and not out.exists(), 'Expected a new hosted output path')
(seal if sys.argv[1] == 'seal' else consume)(out, provenance())
