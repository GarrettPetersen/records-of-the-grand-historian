import hashlib
import json
import os
from pathlib import Path
import subprocess
from zipfile import ZipFile

TEMP = Path(os.environ['TMPDIR'])
REPO = 'repos/GarrettPetersen/records-of-the-grand-historian'
RUN = 47763712937
WRAPPER = '9410f24704f399d35c51c117c4d212380d72eb42'
CHAPTERS = {
    '039': (146443936611, 16034589003, '110c2f92a0e7994af8d9218f76c80ccd72b98d5c', 57),
    '134': (146443936258, 16035851091, 'a8b5bf79f39c400f8adb2360f03d6aa6fa2f20d9', 122),
}


def api(path, raw=False):
    output = subprocess.check_output(['gh', 'api', '-H', 'Accept: application/vnd.github.raw+json', f'{REPO}/{path}'])
    return output if raw else json.loads(output)


def sha(content):
    return hashlib.sha256(content).hexdigest()


run = api(f'actions/runs/{RUN}')
assert (run['status'], run['conclusion'], run['run_attempt'], run['head_sha']) == ('completed', 'success', 1, WRAPPER)
proofs = []
for chapter, (job_id, artifact_id, source_revision, cases) in CHAPTERS.items():
    job = api(f'actions/jobs/{job_id}')
    artifact = api(f'actions/artifacts/{artifact_id}')
    assert (job['run_id'], job['run_attempt'], job['head_sha'], job['conclusion']) == (RUN, 1, WRAPPER, 'success')
    assert chapter in job['name'] and artifact['name'] == f'jinshi-{chapter}-historical-native-review-evidence'
    assert artifact['workflow_run']['id'] == RUN and artifact['workflow_run']['head_sha'] == WRAPPER
    assert job['started_at'] <= artifact['created_at'] <= job['completed_at']
    archive_file = TEMP / f'jinshi{chapter}-exact-historical-native-{RUN}.zip'
    archive = archive_file.read_bytes()
    assert len(archive) == artifact['size_in_bytes'] < 1024 * 1024
    assert f'sha256:{sha(archive)}' == artifact['digest']
    with ZipFile(archive_file) as zipped:
        expected = {'SHA256SUMS', 'plan.json', 'preparation-receipt.json', 'source-review-packet.json',
                    'transport-packet.json', 'transport-part-001.json', 'transport-part-002.json'}
        assert len(zipped.infolist()) == len(expected) and set(zipped.namelist()) == expected
        assert sum(entry.file_size for entry in zipped.infolist()) < 8 * 1024 * 1024
        raw = {name: zipped.read(name) for name in expected}
    manifest = dict(line.split()[::-1] for line in raw.pop('SHA256SUMS').decode().splitlines())
    assert manifest == {name: sha(content) for name, content in raw.items()}
    retained = json.loads((TEMP / f'historical-identity-reader-jinshi{chapter}.json').read_bytes())
    scope = f'jinshi/{chapter}'
    pinned = api(f'contents/data/people/identity-reviews/{scope}.json?ref={retained["proofRevision"]}', raw=True)
    proof = json.loads(pinned)
    receipt = json.loads(raw['preparation-receipt.json'])
    plan = json.loads(raw['plan.json'])
    packet = json.loads(raw['source-review-packet.json'])
    assert packet['plan'] == plan
    assert plan['fingerprint'] == proof['plan']['fingerprint'] == receipt['planFingerprint']
    assert plan['cases'] == proof['plan']['cases'] and len(plan['cases']) == cases
    assert receipt['scope'] == packet['scope'] == proof['scope'] == {'book': 'jinshi', 'chapter': chapter}
    assert receipt['sourceRevision'] == source_revision
    packet_sha = manifest['source-review-packet.json']
    assert receipt['sourcePacketSha256'] == packet_sha
    assert receipt['transportSha256'] == manifest['transport-packet.json']
    for index, old in enumerate(proof['receipt']['reviewParts'], start=1):
        name = f'transport-part-{index:03d}.json'
        part = json.loads(raw[name])
        assert old['packetSha256'] == part['sourcePacketSha256'] == packet_sha
        assert old['transportSha256'] == manifest[name] == receipt['reviewParts'][index - 1]['sha256']
        ids = [row['caseId'] for row in part['reviewCases']]
        assert len(ids) == len(old['caseIds']) and set(ids) == set(old['caseIds'])
    proofs.append({'scope': scope, 'sourceRevision': source_revision, 'publishedOrStagedProofRevision': retained['proofRevision'],
                   'proofFileSha256': sha(pinned), 'caseCount': cases, 'planFingerprint': plan['fingerprint'],
                   'artifactId': artifact_id, 'jobId': job_id, 'archiveDigest': artifact['digest'],
                   'members': manifest, 'exactHistoricalPacketAndTransportVerified': True,
                   'currentNativeApproval': False})
print(json.dumps({'workflowRun': RUN, 'attempt': 1, 'workflowRevision': WRAPPER, 'proofs': proofs}, indent=2))
