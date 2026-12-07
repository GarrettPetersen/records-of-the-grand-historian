import hashlib
import json
from pathlib import Path
import subprocess
import sys


def git(*args):
    return subprocess.check_output(['git', *args], timeout=25)


def digest(raw):
    return 'sha256:' + hashlib.sha256(raw).hexdigest()


root = Path(sys.argv[1])
candidate = json.loads((root / 'v5-protected-release-candidate.json').read_bytes())
base, revision = candidate['base'], candidate['revision']
assert git('rev-list', '--parents', '-n1', revision).decode().split() == [revision, base]
assert git('rev-parse', revision + '^{tree}').decode().strip() == candidate['tree']
paths = set(git('diff', '--name-only', '-z', base, revision).decode().strip('\0').split('\0'))
assert len(paths) == len(candidate['files']) == 7
assert paths == {entry['path'] for entry in candidate['files']}
for entry in candidate['files']:
    assert digest(git('show', f'{revision}:{entry["path"]}')) == entry['sha256']

historical_039 = json.loads(git('show', f'{base}:data/people/identity-reviews/jinshi/039.json'))
old_039_rows = {row['caseId']: row for row in historical_039['report']['reviews']}
results = []
for chapter in ('039', '134'):
    identity_path = f'data/people/identity-reviews/jinshi/{chapter}.json'
    raw_proof = git('show', f'{revision}:{identity_path}')
    assert raw_proof == (root / f'v5-final-native-identity-proof-{chapter}.json').read_bytes()
    proof = json.loads(raw_proof)
    native = json.loads((root / f'v5-final-native-identity-certification-{chapter}.json').read_bytes())
    expected_counts = {'039': (57, 57, 56, 1), '134': (118, 125, 38, 80)}[chapter]
    plan = proof['plan']
    assert proof['kind'] == 'chapter-identity-review-composition'
    assert proof['scope'] == plan['scope'] == native['scope'] == {'book': 'jinshi', 'chapter': chapter}
    assert native['plan'] == plan and native['proofSha256'] == digest(raw_proof)
    assert native['result']['selections'] == proof['selections'] and not native['result']['remainingCaseIds']
    input_paths = {'source': f'data/jinshi/{chapter}.json',
                   'extraction': f'data/people/extractions/jinshi/{chapter}.json',
                   'editorial': f'data/people/editorial-decisions/jinshi/{chapter}.json',
                   'dateAudit': f'data/people/date-audits/jinshi/{chapter}.json'}
    assert set(plan['inputs']) == set(input_paths)
    for kind, path in input_paths.items():
        assert digest(git('show', f'{revision}:{path}')) == plan['inputs'][kind]

    current_cases = {row['id']: row for row in plan['cases']}
    components = {row['id']: row for row in proof['components']}
    selected = {}
    component_runs = set()
    for group in proof['selections']:
        component = components[group['componentId']]
        raw_report = component['reportText'].encode()
        receipt = component['receipt']
        assert digest(raw_report) == 'sha256:' + receipt['reportSha256']
        report = json.loads(raw_report)
        assert report['planFingerprint'] == component['sourcePlanFingerprint']
        assert report['reviewer']['agentId'] == receipt['actualReviewerAgentId']
        assert receipt['actualReviewerAgentId'] not in receipt['authorAgentIds']
        rows = {row['caseId']: row for row in report['reviews']}
        assert len(rows) == len(report['reviews']) and set(rows) == set(receipt['reviewedCaseIds'])
        component_runs.add(receipt['runId'])
        for case_id in group['caseIds']:
            assert case_id in current_cases and case_id not in selected
            row = rows[case_id]
            assert row['verdict'] == 'approve' and row['canonicalPersonId'] == current_cases[case_id]['canonicalPersonId']
            selected[case_id] = row
    assert set(selected) == set(current_cases)
    covered = {local for row in plan['cases'] for local in row['localPeople']}
    cases, locals_, reused, fresh = expected_counts
    assert (len(selected), len(covered), native['result']['reused'], native['result']['freshCases']) == expected_counts
    unresolved = sum(row['unresolvedIdentity'] for row in selected.values())
    if chapter == '039':
        assert set(selected) == set(old_039_rows)
        assert all(old_039_rows[key]['canonicalPersonId'] == row['canonicalPersonId'] for key, row in selected.items())
        assert all(not old_039_rows[key]['unresolvedIdentity'] or row['unresolvedIdentity'] for key, row in selected.items())
        changed_rows = [key for key, row in selected.items() if row != old_039_rows[key]]
        assert changed_rows == ['sha256:99efe55b697b1eb91d331f12ad781dd3aa72bb37e1687f6df9b4596a9be270b3']
    else:
        assert len(native['inferred']) == 1
        link = native['inferred'][0]
        assert link['sourceQuote'] == '二帝' and link['unitId'] == 's0036' and set(link['languages']) == {'zh', 'en'}
        chosen = selected[link['reviewedCaseId']]
        assert chosen['unresolvedIdentity'] and current_cases[link['reviewedCaseId']]['localPeople'] == ['jinshi:134:p031']
    results.append({'scope': f'jinshi/{chapter}', 'proofSha256': digest(raw_proof), 'planFingerprint': plan['fingerprint'],
                    'caseCount': cases, 'coveredLocalPeople': locals_, 'unchangedHistoricalCases': reused,
                    'freshCases': fresh, 'unresolvedIdentityCases': unresolved, 'actualProviderRuns': len(component_runs),
                    'preservesPublishedAssignments': chapter == '039',
                    'requiredBilingualInferredWitness': native['inferred']})
print(json.dumps({'candidate': candidate, 'exactFileCoverageVerified': True, 'chapters': results,
                  'protectedSiteValidationVerified': False, 'liveVerified': False}, indent=2))
