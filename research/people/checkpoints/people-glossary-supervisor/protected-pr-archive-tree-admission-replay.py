import copy
import json
import subprocess
import sys
from pathlib import Path
from verify_pr_archive_tree import verify_pr_archive_tree

root = Path(sys.argv[1])
def load(name):
    return json.loads((root / 'authenticated' / (name + '.json')).read_bytes())
data = {
    'repo': 'GarrettPetersen/records-of-the-grand-historian',
    'master': load('master'), 'pull': load('pr'),
    'producer_run': load('run'), 'producer_jobs': load('jobs'),
    'checked_commit': load('checked'), 'accepted_commit': load('merged'),
}
base, head = data['pull']['base']['sha'], data['pull']['head']['sha']
policy_paths = ['.github/workflows/master-build-gate.yml',
                '.github/scripts/consume-verified-pages-output.py',
                '.github/scripts/draft-verified-pages-archive.py']
data['workflow_inputs_unchanged'] = not subprocess.check_output([
    'git', 'diff', '--name-only', base, head, '--', *policy_paths])
data['provenance'] = {
    'repository': data['repo'], 'head': head, 'base': base,
    'checkout': data['checked_commit']['sha'], 'tree': data['checked_commit']['tree']['sha'],
    'pullRequest': data['pull']['number'], 'run': data['producer_run']['id'],
    'attempt': data['producer_run']['run_attempt'], 'releaseAuthorized': False,
    **{field: 'sha256:' + 'a' * 64 for field in
       ('dependencyManifest', 'producerLockfile', 'bundleManifestSha256', 'websiteProofSha256')},
}

def rejects(candidate, phrase):
    try:
        verify_pr_archive_tree(**candidate)
    except ValueError as err:
        assert phrase in str(err), str(err)
    else:
        raise AssertionError('Unexpectedly accepted: ' + phrase)

# The live historical producer had no PR archive step. Require its rejection
# with the real API evidence even though both Git trees are identical.
rejects(data, 'Render and seal a PR-origin archive')
historical_rejected = True
fixture = copy.deepcopy(data)
fixture['producer_jobs']['jobs'][0]['steps'] += [
    {'name': step, 'conclusion': 'success'} for step in (
        'Render and seal a PR-origin archive',
        'Upload the isolated PR website archive',
        'Upload the isolated PR provenance')]
proof = verify_pr_archive_tree(**fixture)
assert proof['releaseAuthorized'] is False
assert proof['archiveContentsVerified'] is False
assert proof['chapterContinuityVerified'] is False

cases = [
    ('master moved', lambda x: x['master']['commit'].update(sha='0' * 40), 'protected master'),
    ('wrong merged SHA', lambda x: x['pull'].update(merge_commit_sha='0' * 40), 'exact master merge'),
    ('unmerged PR', lambda x: x['pull'].update(merged=False), 'exact master merge'),
    ('wrong PR number', lambda x: x['provenance'].update(pullRequest=1), 'exact master merge'),
    ('fork', lambda x: x['pull']['head']['repo'].update(full_name='other/repo'), 'exact master merge'),
    ('other master tree', lambda x: x['accepted_commit']['tree'].update(sha='0' * 40), 'Archive checked tree'),
    ('stale attempt', lambda x: x['producer_run'].update(run_attempt=2), 'exact successful protected PR attempt'),
    ('changed workflow', lambda x: x.update(workflow_inputs_unchanged=False), 'workflow or trusted tooling'),
    ('job finished after merge', lambda x: x['producer_jobs']['jobs'][0].update(completed_at='2099-01-01T00:00:00Z'),
      'after the merge'),
    ('changed checksum', lambda x: x['provenance'].update(bundleManifestSha256='invalid'), 'byte seal'),
    ('wrong checkout parent', lambda x: x['checked_commit']['parents'][0].update(sha='0' * 40), 'parents disagree'),
]
for _, mutate, failure in cases:
    candidate = copy.deepcopy(fixture)
    mutate(candidate)
    rejects(candidate, failure)

print(json.dumps({'scope':'Liaoshi 117 protected release', 'fixtureTreeParity':proof,
                  'actualProducerWithoutArchiveRejected':historical_rejected,
                  'fixtureOnlyArchiveSteps':True,'negativeFixtures':len(cases)},indent=2))
