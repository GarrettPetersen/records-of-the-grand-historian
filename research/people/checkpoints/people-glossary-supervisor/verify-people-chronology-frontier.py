from collections import Counter
from hashlib import sha256
from io import BytesIO
import json
import os
from pathlib import Path
import re
import subprocess
from zipfile import ZipFile

repo = 'repos/GarrettPetersen/records-of-the-grand-historian'
run_id = 47794909618
head = '547fc243b75b31926d7c5d3f959a98577f357f04'
base = 'fe9ea1cbcc9e8372f1cd66304581d7a6935a514b'
tmp = Path(os.environ['TMPDIR'])


def gh(path, *, raw=False, accept=None):
    headers = ['-H', 'Accept: ' + accept] if accept else []
    value = subprocess.check_output(['gh', 'api', *headers, f'{repo}/{path}'], timeout=35)
    return value if raw else json.loads(value)


def classify(row):
    if row['chronologyGatePassed']:
        return 'passed'
    reason = row['reason']
    if reason.startswith('Date approval repeats one justification'):
        return 'repeated weak citation'
    if reason.startswith('Sole unnamed witness for multiple inferred deaths'):
        return 'shared inferred death witness'
    if 'stale' in reason.lower():
        return 'stale approval'
    if row['step'] == 'current references':
        return 'stale or unsupported cross-reference'
    return row['step']


def verify_report(report, pinned):
    assert report['base'] == pinned['base'] == base
    assert report['projection'] == pinned['projection']
    assert report['head'] == head and int(report['workflow']) == run_id
    assert report['inputsSha256'] == pinned['publishedStatusSha256']
    assert report['nativePublicationApprovalGranted'] is False
    expected = {'/'.join(parts) for parts in pinned['targets']}
    actual = {row['scope'] for row in report['rows']}
    assert len(report['rows']) == len(actual) == len(expected) == 1864 and actual == expected
    for row in report['rows']:
        assert re.fullmatch(r'[a-z0-9_-]+/\d{3}', row['scope'])
        assert type(row['chronologyGatePassed']) is bool
        if row['chronologyGatePassed']:
            assert all(type(row[key]) is int and row[key] >= 0 for key in ('sourceUnits', 'dateItems', 'people'))
        else:
            assert row['step'] and row['reason']


def summarize(report, earlier, provenance, ten):
    prior = {row['scope']: row for row in earlier['rows'] if row['group'] != 'failedReleasePair'}
    known = {row['scope'] for row in provenance['scopes'] if row['allReportPathsBound']}
    known.update(row['scope'] for row in ten['scopes'] if row['completeProviderReportMatch'])
    counts = Counter(classify(row) for row in report['rows'])
    ready = sorted((row for row in report['rows'] if row['chronologyGatePassed'] and row['people'] > 0),
                   key=lambda row: (row['sourceUnits'], row['dateItems'], row['people'], row['scope']))
    prior_overlap = [row for row in report['rows'] if row['scope'] in prior]
    changed = [row['scope'] for row in prior_overlap
               if row['chronologyGatePassed'] != prior[row['scope']]['passesPinnedDateGate']]
    by_book = Counter(row['scope'].split('/')[0] for row in ready)
    return {'classification':dict(counts),'nonemptyDateQualified':len(ready),'matchedEarlierScopeCount':len(prior_overlap),
            'earlierDisagreement':changed,'nonemptyDateQualifiedByBook':dict(sorted(by_book.items())),
            'firstTwentySmallDateQualifiedScopes':ready[:20],
            'dateQualifiedWithHistoricalProviderEvidence':[row for row in ready if row['scope'] in known],
            'scopeOfOrdering':'Size is a planning signal. Editorial coverage, current identity, independent review, claims and release gates remain outside this census.'}


def main():
    run = gh(f'actions/runs/{run_id}')
    assert run['head_sha'] == head and run['run_attempt'] == 1 and run['event'] == 'push'
    if run['status'] != 'completed':
        print(json.dumps({'run':run_id, 'status':run['status']}))
        return
    if run['conclusion'] != 'success':
        raise SystemExit('Hosted workflow ended: ' + run['conclusion'])
    assets = gh(f'actions/runs/{run_id}/artifacts')['artifacts']
    [artifact] = [a for a in assets if a['name'] == 'retained-chronology-frontier-audit' and not a['expired']]
    assert artifact['workflow_run']['id'] == run_id and artifact['workflow_run']['head_sha'] == head
    assert 0 < artifact['size_in_bytes'] < 2 * 1024 * 1024
    download = gh(f"actions/artifacts/{artifact['id']}/zip", raw=True)
    assert len(download) == artifact['size_in_bytes'] and 'sha256:' + sha256(download).hexdigest() == artifact['digest']
    with ZipFile(BytesIO(download)) as zip_archive:
        assert zip_archive.namelist() == ['frontier.json'] and zip_archive.infolist()[0].file_size < 4 * 1024 * 1024
        report = json.loads(zip_archive.read('frontier.json'))
    pinned = gh(f'contents/research/people/chronology-frontier-audit-input.json?ref={head}',
                accept='application/vnd.github.raw+json')
    verify_report(report, pinned)
    def local(name):
        return json.loads((tmp/name).read_bytes())
    summary = summarize(report, local('historical-frontier-protected-date-gate.json'),
                        local('second-registry-provider-authorship-census.json'),
                        local('expiring-registry-review-authority-final.json'))
    authority = {'workflow':run_id,'head':head,'base':base,'liveProjection':report['projection'],
                 'artifact':artifact['id'],'artifactDigest':artifact['digest'],'nativePublicationApprovalGranted':False}
    result = {**authority, **summary}
    (tmp/'retained-chronology-frontier-verified-summary.json').write_text(json.dumps(result,ensure_ascii=False,indent=2)+'\n')
    (tmp/'retained-chronology-frontier-exact-output.json').write_text(json.dumps(report,ensure_ascii=False,indent=2)+'\n')
    print(json.dumps(result,ensure_ascii=False,indent=2))

if __name__ == '__main__':
    main()
