import hashlib
import io
import json
import os
import re
import subprocess
import zipfile
from pathlib import Path

RUN = 47998558470
REVISION = '9ca85c660779e7f826591e38b824adbfe1f2f258'
SOURCE = '6d3f2a231e0d4277de4467123520e45ef7f67a3f'
PRIOR_SOURCE = '3d0448ed4cc204fc13f19252874861c9ff6efceb'
MANIFEST = '243bb833c82cbfd4163b3ea35a6c27b4fb82a5fd'
ARTIFACT = 'six-retained-native-identity-packets-tooling-rebind-20261208'
LIMIT = 64 * 1024 * 1024
ARCHIVE_LIMIT = 16 * 1024 * 1024
ROOT = 'repos/{owner}/{repo}/'
WORKFLOW = '.github/workflows/people-registry-build.yml'
OWNER = 'GarrettPetersen/records-of-the-grand-historian'


def gh(resource, *args):
    return subprocess.check_output(['gh', 'api', *args, ROOT + resource], timeout=45)


def api(resource):
    return json.loads(gh(resource))


def sha(data):
    return 'sha256:' + hashlib.sha256(data).hexdigest()


def verify():
    run = api(f'actions/runs/{RUN}')
    assert (run['path'], run['event'], run['head_sha']) == (WORKFLOW, 'workflow_dispatch', REVISION)
    assert run['repository']['full_name'] == run['head_repository']['full_name'] == OWNER
    assert (run['run_attempt'], run['status'], run['conclusion']) == (1, 'completed', 'success')
    commit = api(f'git/commits/{REVISION}')
    assert [p['sha'] for p in commit['parents']] == [SOURCE]
    diff = api(f'compare/{SOURCE}...{REVISION}')
    assert [f['filename'] for f in diff['files']] == [WORKFLOW]
    job, = api(f'actions/runs/{RUN}/attempts/1/jobs')['jobs']
    assert job['name'] == 'prepare' and job['conclusion'] == 'success'
    upload, = [s for s in job['steps'] if s['name'] == 'Run actions/upload-artifact@v4']
    assert upload['conclusion'] == 'success'
    artifact, = [a for a in api(f'actions/runs/{RUN}/artifacts')['artifacts'] if a['name'] == ARTIFACT]
    assert not artifact['expired'] and 0 < artifact['size_in_bytes'] < ARCHIVE_LIMIT
    assert artifact['workflow_run']['id'] == RUN and artifact['workflow_run']['head_sha'] == REVISION
    assert artifact['workflow_run']['head_repository_id'] == artifact['workflow_run']['repository_id'] == run['repository']['id']
    assert upload['started_at'] <= artifact['created_at'] <= artifact['updated_at'] <= upload['completed_at']
    raw = gh(f"actions/artifacts/{artifact['id']}/zip")
    assert len(raw) == artifact['size_in_bytes'] and sha(raw) == artifact['digest']
    manifest_path = 'research/people/checkpoints/people-glossary-supervisor/six-retained-handoffs-hosted-packet-recovery-inputs-20261208.json'
    expected = json.loads(gh(f'contents/{manifest_path}?ref={MANIFEST}', '-H', 'Accept: application/vnd.github.raw+json'))
    assert expected['sourceParent'] == PRIOR_SOURCE
    assignments = {a['scope']: a for a in expected['assignments']}
    with zipfile.ZipFile(io.BytesIO(raw)) as z:
        entries = [e for e in z.infolist() if not e.is_dir()]
        assert len(entries) <= 200 and sum(e.file_size for e in entries) < LIMIT
        assert len(entries) == len({e.filename for e in entries})
        folders = '|'.join(re.escape(scope.replace('/', '-')) for scope in assignments)
        allowed = re.compile(rf'(?:SHA256SUMS|batch-index[.]json|registry-manifest[.]json|(?:{folders})/[a-z0-9-]+[.]json)')
        assert all(allowed.fullmatch(e.filename) for e in entries)
        files = {e.filename: z.read(e) for e in entries}
    sums = {}
    for line in files.pop('SHA256SUMS').decode('ascii').splitlines():
        digest, file = line.split('  ./', 1)
        assert file not in sums
        sums[file] = 'sha256:' + digest
    assert sums == {f: sha(b) for f, b in files.items()}
    previous = gh('actions/artifacts/16138862467/zip')
    assert len(previous)==6352528 and sha(previous)=='sha256:1b243c3fd9a13c76a642a46e0c576884c234ae9e2faae41310e01103953adcde'
    with zipfile.ZipFile(io.BytesIO(previous)) as z:
        prior_files = {e.filename:z.read(e) for e in z.infolist() if not e.is_dir()}
    prior_batch = json.loads(prior_files['batch-index.json'])
    assert prior_batch['sourceParent'] == PRIOR_SOURCE
    batch = json.loads(files['batch-index.json'])
    assert batch['sourceParent'] == SOURCE and batch['registryRevision'] == REVISION and batch['manifests'] == [MANIFEST]
    assert batch['contentRevisionChanged'] is False and batch['reviewApproved'] is False
    blocked = batch['blocked']
    outcomes = [row['scope'] for row in batch['notes'] + blocked]
    assert len(outcomes) == len(assignments) and set(outcomes) == set(assignments)
    for row in blocked:
        a = assignments[row['scope']]
        assert row['reason'] == 'case-exceeds-native-transport-maximum'
        assert re.fullmatch(r'sha256:[a-f0-9]{64}', row['caseId']) and row['maxBytes'] == 768*1024
        assert row['sourcePins'] == a['pins'] and row['ownerJobId'] == a['ownerJobId']
        assert not any(f.startswith(row['scope'].replace('/', '-') + '/') for f in files)
    native = []
    for row in batch['notes']:
        scope = row['scope']
        a = assignments[scope]
        names = {k: json.loads(files[f'{scope.replace("/", "-")}/{f}.json']) for k, f in
                 [('packet','source-review-packet'),('plan','plan'),('transport','transport-packet'),
                  ('receipt','preparation-receipt'),('view','accepted-scope-view')]}
        p, receipt, plan, view = (names[k] for k in ('packet','receipt','plan','view'))
        parts = receipt.get('reviewParts', [])
        prefix = scope.replace('/', '-') + '/'
        names['reviewParts'] = [json.loads(files[prefix + s['file']]) for s in parts]
        assert plan == p['plan'] and p['scope'] == receipt['scope'] == view['scope']
        assert plan['fingerprint'] == receipt['planFingerprint'] == row['pin'] == view['plan']
        assert view['sourceParent'] == SOURCE and view['registryRevision'] == REVISION
        assert p['registryProvenance']['revision'] == REVISION and view['packetSeal'] == receipt['sourcePacketSha256']
        assert len(plan['cases']) == row['actualCases'] and row['parts'] == (len(parts) or 1)
        assert row['transportMaxBytes'] in (256*1024,384*1024,512*1024,768*1024)
        assert row['transportMaxBytes'] == receipt['transportPolicy']['maxBytes']
        assert len({m for c in plan['cases'] for m in c['localPeople']}) == row['sourcePeople'] == a['localPeople']
        assert a['ownerJobId'] == row['ownerJobId']
        assert set(row['excludedReviewerAgentIds']) == set(p['authorAgentIds']) | {a['ownerAgentId']}
        for tag, path in [('source',f'data/{scope}.json'),('extraction',f'data/people/extractions/{scope}.json'),
                          ('editorial',f'data/people/editorial-decisions/{scope}.json'),('dateAudit',f'data/people/date-audits/{scope}.json')]:
            pin = a['pins'][path]
            assert receipt['inputs'][tag] == pin == sha(subprocess.check_output(['git','show',f'{SOURCE}:{path}']))
        assert receipt['generatedPairs'] == 0 and not any(receipt[k] for k in ('independentReviewCompleted','dataQualified','published'))
        scope_units = {}
        repeated_unit_bytes = 0
        views = names['reviewParts'] or [names['transport']]
        for part in views:
            assert len(part['reviewCases']) > 0
            for unit in part['units']:
                if f"{unit['book']}/{unit['chapter']}" != scope:
                    continue
                key = unit['id']
                encoded = json.dumps(unit, ensure_ascii=False, separators=(',',':')).encode()
                if key in scope_units:
                    assert scope_units[key] == encoded
                    repeated_unit_bytes += len(encoded)
                else:
                    scope_units[key] = encoded
        part_bytes = sum(s['bytes'] for s in parts) if parts else receipt['transportBytes']
        row['reviewTransportBytes'] = part_bytes
        row['repeatedTargetUnitBytes'] = repeated_unit_bytes
        row['fullSourcePacketBytes'] = receipt['packetBytes']
        prior_plan = json.loads(prior_files[prefix+'plan.json'])
        prior_packet = json.loads(prior_files[prefix+'source-review-packet.json'])
        prior_view = json.loads(prior_files[prefix+'accepted-scope-view.json'])
        prior_receipt = json.loads(prior_files[prefix+'preparation-receipt.json'])
        assert prior_receipt['inputs']==receipt['inputs']
        def changed(a,b):
            return sorted(k for k in a.keys()|b.keys() if a.get(k)!=b.get(k))
        prior_parts=[json.loads(prior_files[prefix+item['file']]) for item in prior_receipt.get('reviewParts',[])]
        def cases(p):
            return {r['id']:r for r in p['cases']}
        old_cases,new_cases=cases(prior_plan),cases(plan)
        row['comparison']={
            'planExact':prior_plan==plan,
            'sourcePacketChangedFields':changed(prior_packet,p),
            'acceptedViewChangedFields':changed(prior_view,view),
            'samePartCaseOrder':[[c['caseId'] for c in x['reviewCases']] for x in prior_parts]==[[c['caseId'] for c in x['reviewCases']] for x in names['reviewParts']],
            'addedCases':sorted(new_cases.keys()-old_cases.keys()),'removedCases':sorted(old_cases.keys()-new_cases.keys()),
            'changedSameIdCases':sorted(k for k in new_cases.keys()&old_cases.keys() if new_cases[k]!=old_cases[k]),
        }
        native.append(names)
    js = """
import fs from 'node:fs';
import { validatePreparedIdentityReviewArtifacts } from './scripts/prepare-people-chapter-identity.mjs';
for (const scope of JSON.parse(fs.readFileSync(0,'utf8'))) validatePreparedIdentityReviewArtifacts(scope);
"""
    loader = str(Path(os.environ['TMPDIR'])/'people-jinshu056-pinned-loader.mjs')
    subprocess.run(['node','--import',loader,'--input-type=module','-e',js], input=json.dumps(native).encode(),
                   env=dict(os.environ, PILOT_REVISION=SOURCE), check=True, timeout=45)
    return {'run':RUN,'attempt':1,'source':SOURCE,'workflowRevision':REVISION,'artifactId':artifact['id'],
            'artifactSha256':sha(raw),'bytes':len(raw),'uncompressedBytes':sum(len(v) for v in files.values()),'verifiedNativeScopes':len(native),
            'totalCases':sum(r['actualCases'] for r in batch['notes']),'chapters':batch['notes'],'blocked':blocked,
            'canonicalIndependentApprovalGranted':False,'deployed':False}


if __name__ == '__main__':
    print(json.dumps(verify(), indent=2))
