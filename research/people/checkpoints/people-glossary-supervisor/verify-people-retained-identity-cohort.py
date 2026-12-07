import hashlib
import io
import itertools
import json
import os
from pathlib import Path, PurePosixPath
import subprocess
import sys
import zipfile

ROOT = Path(os.environ['TMPDIR'])
REPO = 'repos/GarrettPetersen/records-of-the-grand-historian'
RUN = 47776930400
SOURCE = '2e7469a6eca340ec4c7ec2d95f17041a44bf56ea'
REVISION = '4e26ce74d6eda3baed11b70a997bd99835ea9c7e'
LIMIT = 24 * 1024 * 1024


def digest(data):
    return 'sha256:' + hashlib.sha256(data).hexdigest()


def github(path, limit=1024*1024):
    result = subprocess.check_output(['gh', 'api', f'{REPO}/{path}'], timeout=35)
    assert len(result) <= limit
    return result


def scope_of(value):
    return value['book'] + '/' + value['chapter']


def overlap(scopes):
    reports = []
    for left, right in itertools.combinations(scopes, 2):
        a, b = scopes[left], scopes[right]
        shared_anchors = a['anchors'] & b['anchors']
        direct = a['canonical'] & b['canonical']
        protects = (a['targetPeople'] & b['protectedPeople']) | (b['targetPeople'] & a['protectedPeople'])
        possible = ((a['candidates'] & b['canonical']) | (b['candidates'] & a['canonical'])) - direct
        if any((direct, shared_anchors, protects, possible)):
            reports.append({'scopes':[left,right], 'sharedPrimaryDossiers':sorted(direct),
                            'sharedSourceAnchors':sorted(shared_anchors), 'crossScopeProtectedPeople':sorted(protects),
                            'crossScopeCandidateDossiers':sorted(possible), 'requireFocusedRecheckOnChangedEvidence':True})
    return reports


def verify_artifact():
    preflight = json.loads((ROOT/'people-retained-parallel-native-preflight.json').read_bytes())
    expected = {row['scope']:row for row in preflight['results']}
    assert preflight['masterRevision'] == SOURCE and len(expected) == len(preflight['results']) == 6
    run = json.loads(github(f'actions/runs/{RUN}'))
    assert run['id'] == RUN and run['head_sha'] == REVISION and run['event'] == 'workflow_dispatch'
    assert run['status'] == 'completed' and run['conclusion'] == 'success'
    listing = json.loads(github(f'actions/runs/{RUN}/artifacts?per_page=25'))
    assets = [row for row in listing['artifacts'] if row['name'] == 'six-retained-current-native-identity-packets' and not row['expired']]
    assert len(assets) == 1
    artifact = assets[0]
    assert artifact['workflow_run']['id'] == RUN and artifact['workflow_run']['head_sha'] == REVISION
    assert 0 < artifact['size_in_bytes'] <= LIMIT
    data = github(f'actions/artifacts/{artifact["id"]}/zip', LIMIT)
    assert len(data) == artifact['size_in_bytes'] and digest(data) == artifact['digest']
    with zipfile.ZipFile(io.BytesIO(data)) as archive:
        files = {record.filename for record in archive.infolist() if not record.is_dir()}
        assert len(files) == sum(not record.is_dir() for record in archive.infolist())
        assert sum(record.file_size for record in archive.infolist()) < LIMIT
        assert all(not PurePosixPath(file).is_absolute() and '..' not in PurePosixPath(file).parts for file in files)
        seals = {}
        for line in archive.read('SHA256SUMS').decode().splitlines():
            sha, file = line.split('  ', 1)
            assert file.startswith('./') and file[2:] not in seals
            seals[file[2:]] = 'sha256:' + sha
        assert set(seals) == files - {'SHA256SUMS'}
        for file, seal in seals.items():
            assert digest(archive.read(file)) == seal, file
        batch = json.loads(archive.read('batch-index.json'))
        assert batch['sourceParent'] == SOURCE and batch['registryRevision'] == REVISION
        notes = {row['scope']:row for row in batch['notes']}
        assert set(expected) == set(notes) and len(batch['notes']) == len(expected)
        manifest = json.loads(archive.read('registry-manifest.json'))
        assert manifest['provenance']['revision'] == REVISION
        rows = []
        footprints = {}
        for scope, prior in expected.items():
            prefix = scope.replace('/', '-') + '/'
            def content(file):
                return json.loads(archive.read(prefix + file))
            plan = content('plan.json')
            receipt = content('preparation-receipt.json')
            view = content('accepted-scope-view.json')
            packet = content('source-review-packet.json')
            assert all(scope_of(v['scope']) == scope for v in (plan, receipt, view, packet))
            assert view['registryRevision'] == REVISION and view['sourceParent'] == SOURCE
            assert plan == packet['plan'] and plan['fingerprint'] == receipt['planFingerprint'] == view['plan'] == notes[scope]['pin']
            assert seals[prefix+'source-review-packet.json'] == 'sha256:' + receipt['sourcePacketSha256']
            assert receipt['sourcePacketSha256'] == view['packetSeal']
            assert seals[prefix+'transport-packet.json'] == 'sha256:' + receipt['transportSha256']
            assert plan['inputs'] == receipt['inputs']
            refs = dict(zip(('source','extraction','dateAudit','editorial'), ('data/','data/people/extractions/','data/people/date-audits/','data/people/editorial-decisions/')))
            assert all(plan['inputs'][key] == prior['pins'][path+scope+'.json'] for key,path in refs.items())
            assert receipt['independentReviewCompleted'] is False and plan['grantsNewMerges'] is False
            assert not plan['publicFactsQualified'] and not receipt['published']
            assert len(set(packet['authorAgentIds'])) == prior['extractionAuthors']
            assert len(plan['cases']) == notes[scope]['actualCases']
            cases = {row['id'] for row in plan['cases']}
            assert len(cases) == len(plan['cases'])
            full_transport = content('transport-packet.json')
            target_units = [u for u in full_transport['units'] if scope_of(u) == scope]
            assert target_units
            duplicated_primary_bytes = 0
            parts = receipt.get('reviewParts', [])
            if parts:
                assert {case for part in parts for case in part['caseIds']} == cases
                assert sum(len(part['caseIds']) for part in parts) == len(cases)
                for part in parts:
                    name = prefix + part['file']
                    assert 'sha256:' + part['sha256'] == seals[name] and part['bytes'] == len(archive.read(name))
                    part_body = json.loads(archive.read(name))
                    assert [u for u in part_body['units'] if scope_of(u) == scope] == target_units
                primary_bytes = len(json.dumps(target_units,ensure_ascii=False,separators=(',',':')).encode())
                duplicated_primary_bytes = (len(parts) - 1) * primary_bytes
            footprints[scope] = {'canonical':{row['canonicalPersonId'] for row in plan['cases']},
                                 'anchors':{row['canonicalMembership']['anchorLocalId'] for row in plan['cases']},
                                 'targetPeople':{id for row in plan['cases'] for id in row['localPeople']},
                                 'protectedPeople':{id for row in plan['cases'] for id in row['canonicalMembership']['protectedLocalPeople']},
                                 'candidates':{c['id'] for row in plan['cases'] for c in row['candidateDossiers']}}
            rows.append({'scope':scope,'caseCount':len(cases),'reviewParts':len(parts) or 1,
                         'fullTransportBytes':receipt['transportBytes'],'totalPreparedPartBytes':sum(part['bytes'] for part in parts) if parts else receipt['transportBytes'],
                         'repeatedTargetSourceBytes':duplicated_primary_bytes,'proofSealed':True})
    result = {'workflowRun':RUN,'sourceRevision':SOURCE,'registryRevision':REVISION,'artifactId':artifact['id'],
              'artifactDigest':artifact['digest'],'scopes':rows,'totalCases':sum(row['caseCount'] for row in rows),
              'sourceRegistryIndexBytes':manifest['metadata']['bytes'],'dependencyOverlaps':overlap(footprints),
              'newIdentityApprovals':0,'claimMutation':False}
    totals = {key: sum(row[key] for row in rows) for key in ('reviewParts','fullTransportBytes','totalPreparedPartBytes','repeatedTargetSourceBytes')}
    totals['partitionOverheadBytes'] = totals['totalPreparedPartBytes'] - totals['fullTransportBytes']
    totals['modelInputUsageVerified'] = False
    result['transportTotals'] = totals
    (ROOT/'six-retained-packet-admission-audit.json').write_text(json.dumps(result,ensure_ascii=False,indent=2)+'\n')
    print(json.dumps(result,ensure_ascii=False))


if __name__ == '__main__':
    if '--self-test' in sys.argv:
        first={'canonical':{'P1'}, 'anchors':{'A'}, 'targetPeople':{'L1'}, 'protectedPeople':{'A'}, 'candidates':{'P2'}}
        second={'canonical':{'P2'}, 'anchors':{'B'}, 'targetPeople':{'L2'}, 'protectedPeople':{'L1'}, 'candidates':{'P1'}}
        third={'canonical':{'P3'}, 'anchors':{'C'}, 'targetPeople':{'L3'}, 'protectedPeople':{'C'}, 'candidates':{'P4'}}
        result=overlap({'x/001':first,'y/002':second,'z/003':third})
        assert len(result)==1 and result[0]['crossScopeCandidateDossiers']==['P1','P2'] and result[0]['crossScopeProtectedPeople']==['L1']
        assert result[0]['sharedPrimaryDossiers']==[]
        print('Scoped canonical and candidate overlap extraction passed')
    else:
        verify_artifact()
