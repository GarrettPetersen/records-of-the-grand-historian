import hashlib
from io import BytesIO
import json
import os
from pathlib import Path, PurePosixPath
import subprocess
from zipfile import ZipFile

root=Path(os.environ['TMPDIR']); expected=json.loads((root/'expiring-registry-ten-chapter-replay-plan.json').read_bytes())
repo='repos/GarrettPetersen/records-of-the-grand-historian'; run=47785013381; head='703324e2ae495b747f3ec6a6d4b52c156620bde1'
name='ten-retained-original-native-dossier-review-evidence'; bound=64*1024*1024

def gh(path, as_json=True):
    raw=subprocess.check_output(['gh','api',f'{repo}/{path}'],timeout=35)
    if not 0<len(raw)<bound: raise ValueError('Scoped hosted download exceeded the archive bound')
    return json.loads(raw) if as_json else raw

def sha(raw): return hashlib.sha256(raw).hexdigest()

job_run=gh(f'actions/runs/{run}')
assert job_run['head_sha']==head and job_run['run_attempt']==1 and job_run['event']=='workflow_dispatch'
if job_run['status']!='completed':
    print(json.dumps({'run':run,'status':job_run['status']})); raise SystemExit(75)
assert job_run['conclusion']=='success',job_run['conclusion']
artifacts=gh(f'actions/runs/{run}/artifacts?per_page=20')['artifacts']; assets=[r for r in artifacts if r['name']==name and not r['expired']]
assert len(assets)==1; info=assets[0]
assert info['workflow_run']['id']==run and info['workflow_run']['head_sha']==head
assert 0<info['size_in_bytes']<bound
raw=gh(f'actions/artifacts/{info["id"]}/zip',False)
assert len(raw)==info['size_in_bytes'] and 'sha256:'+sha(raw)==info['digest']
report=[]
with ZipFile(BytesIO(raw)) as archive:
    entries=[r for r in archive.infolist() if not r.is_dir()]
    names={e.filename for e in entries}
    assert len(names)==len(entries) and sum(entry.file_size for entry in entries)<bound
    assert all(not PurePosixPath(n).is_absolute() and '..' not in PurePosixPath(n).parts for n in names)
    seals={}
    for row in archive.read('SHA256SUMS').decode().splitlines():
        digest,path=row.split('  ',1); path=path.removeprefix('./'); assert path not in seals; seals[path]=digest
    assert set(seals)==names-{'SHA256SUMS'} and all(sha(archive.read(n))==seals[n] for n in seals)
    for assignment in expected['assignments']:
        scope,book,chapter=(assignment[k] for k in ('scope','book','chapter')); base=scope+'/'
        recovered=json.loads(archive.read(base+'preparation-receipt.json')); plan=json.loads(archive.read(base+'plan.json'))
        assert recovered['sourceRevision']==expected['historicalSourceRevision'] and recovered['planFingerprint']==plan['fingerprint']==assignment['plan']
        assert recovered['scope']==plan['scope']=={'book':book,'chapter':chapter}
        packet=json.loads(archive.read(base+'source-review-packet.json'))
        assert packet['plan']==plan and len(plan['cases'])==assignment['caseCount']
        assert all(seals[base+file]==digest for file,digest in assignment['files'].items())
        case_ids={row['id'] for row in plan['cases']}
        assert set(assignment['existingHoldCaseIds'])<=case_ids
        parts=[path for path in assignment['files'] if path.startswith('transport-part-')]
        if parts:
            owned=[row['caseId'] for path in sorted(parts) for row in json.loads(archive.read(base+path))['reviewCases']]
            assert len(owned)==len(case_ids) and set(owned)==case_ids
        report.append({'scope':book+'/'+chapter,'caseCount':len(case_ids),'planFingerprint':plan['fingerprint'],
                       'sourcePacketSha256':seals[base+'source-review-packet.json'],'originalTransportParts':len(parts) or 1,
                       'recordedHolds':len(assignment['existingHoldCaseIds']),'exactReplay':True})
result={'workflowRun':run,'wrapper':head,'artifactId':info['id'],'artifactDigest':info['digest'],'archivedRegistryArtifact':expected['archivedRegistryArtifact'],'scopes':report,
        'originalCases':sum(r['caseCount'] for r in report),'originalHolds':sum(r['recordedHolds'] for r in report),'nativeReuseApproved':False}
assert len(report)==10 and result['originalCases']==426 and result['originalHolds']==6
(root/'ten-archived-registry-replay-audit.json').write_text(json.dumps(result,indent=2)+'\n')
print(json.dumps({k:v for k,v in result.items() if k!='scopes'},indent=2))
