import hashlib
import io
import json
import os
from pathlib import Path,PurePosixPath
import subprocess
import zipfile

ROOT=Path(os.environ['TMPDIR'])
COHORT=Path('data/people/generated/chapter-owners/coordinator-six-retained-identity-20261207')
REPO='repos/GarrettPetersen/records-of-the-grand-historian'
RUNS={47779378577:('4085f0c38781754c3465c106b8127defdfd1fef3',('shiji/050','beiqishu/036')),
      47779813172:('208ac9c60506d7b85b93864b5625789b16020245',('liangshu/008','liaoshi/101','xintangshu/012','songshu/096'))}
LIMIT=25*1024*1024


def github(path,json_value=True):
    checked=subprocess.check_output(['gh','api',f'{REPO}/{path}'],timeout=40)
    assert len(checked)<LIMIT
    return json.loads(checked) if json_value else checked


def sha(raw):
    return hashlib.sha256(raw).hexdigest()


def unprefix(value):
    return value.removeprefix('sha256:')


def verify_plan(archive,prefix,scope):
    original=json.loads((COHORT/'retained-owner-handoffs'/scope.replace('/','-')/'preparation-receipt.json').read_bytes())
    read=lambda name:archive.read(prefix+name)
    rebuilt=json.loads(read('preparation-receipt.json'))
    assert all(original[key]==rebuilt[key] for key in ('scope','inputs','sourceRevision','planFingerprint','sourcePacketSha256','transportSha256'))
    plan=json.loads(read('plan.json'))
    original_packet=read('source-review-packet.json'); packet=json.loads(original_packet)
    assert packet['plan']==plan and plan['fingerprint']==rebuilt['planFingerprint'] and plan['scope']==original['scope']
    assert sha(original_packet)==unprefix(original['sourcePacketSha256'])
    assert sha(read('transport-packet.json'))==unprefix(original['transportSha256'])
    indices=[]
    for part in original.get('reviewParts',[]):
        raw=read(part['file']); decoded=json.loads(raw)
        assert len(raw)==part['bytes'] and sha(raw)==unprefix(part['sha256'])
        assert decoded['sourcePacketSha256']==rebuilt['sourcePacketSha256']
        seen=[row['caseId'] for row in decoded['reviewCases']]; assert seen==part['caseIds']; indices.extend(seen)
    ids=[row['id'] for row in plan['cases']]
    assert len(ids)==len(set(ids)) and (not indices or indices==ids)
    return {'scope':scope,'sourceRevision':original['sourceRevision'],'planFingerprint':plan['fingerprint'],'sourcePacketSha256':rebuilt['sourcePacketSha256'],'cases':len(ids),'parts':len(indices) and len(original['reviewParts']) or 1,'reviewerInputsReconstructed':True,'nativeReuseGranted':False}


def run_audit(run_id,revision,scopes):
    info=github(f'actions/runs/{run_id}')
    assert info['id']==run_id and info['head_sha']==revision and info['run_attempt']==1
    if info['status']!='completed':return {'workflowRun':run_id,'status':info['status'],'scopes':[]}
    assert info['conclusion']=='success',info['conclusion']
    listed=github(f'actions/runs/{run_id}/artifacts?per_page=20')
    jobs=github(f'actions/runs/{run_id}/jobs?per_page=20')['jobs']
    archive_options=listed['artifacts']; reviewed=[]
    for item in archive_options:
        assert item['workflow_run']['id']==run_id and item['workflow_run']['head_sha']==revision and not item['expired']
        group=item['name'].startswith('four-retained-')
        targets=list(scopes) if group else [scope for scope in scopes if item['name'].startswith(scope.replace('/','-')+'-')]
        assert targets and 0<item['size_in_bytes']<LIMIT
        assert any(job['conclusion']=='success' and job['started_at']<=item['created_at']<=job['completed_at'] for job in jobs)
        data=github(f'actions/artifacts/{item["id"]}/zip',False)
        assert len(data)==item['size_in_bytes'] and sha(data)==unprefix(item['digest'])
        with zipfile.ZipFile(io.BytesIO(data)) as archive:
            members=[f for f in archive.infolist() if not f.is_dir()]
            expected={f.filename for f in members}; assert len(expected)==len(members) and sum(f.file_size for f in members)<LIMIT
            assert all(not PurePosixPath(f).is_absolute() and '..' not in PurePosixPath(f).parts for f in expected)
            sums={}
            for line in archive.read('SHA256SUMS').decode().splitlines():
                checksum,file=line.split(); file=file.removeprefix('./')
                assert file not in sums
                sums[file]=checksum
            assert set(sums)==expected-{'SHA256SUMS'} and all(sha(archive.read(file))==checksum for file,checksum in sums.items())
            for scope in targets:
                row=verify_plan(archive,scope.replace('/','-')+'/' if group else '',scope)
                row.update({'artifactId':item['id'],'artifactDigest':item['digest']})
                reviewed.append(row)
    assert {row['scope'] for row in reviewed}==set(scopes) and len(reviewed)==len(scopes)
    return {'workflowRun':run_id,'status':'completed','scopes':reviewed}


report={'runs':[run_audit(key,*value) for key,value in RUNS.items()]}
(ROOT/'retained-reconstructed-historical-plans-audit.json').write_text(json.dumps(report,indent=2)+'\n')
print(json.dumps(report,indent=2))
