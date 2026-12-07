import copy
import hashlib
import io
import json
import os
from pathlib import Path
import runpy
import zipfile

root = Path(os.environ['TMPDIR'])
helper = runpy.run_path(str(root/'verify-people-retained-identity-cohort.py'))
receipt = json.loads((root/'six-retained-packet-admission-audit.json').read_bytes())


def encode(value):
    return (json.dumps(value, ensure_ascii=False, separators=(',', ':'))+'\n').encode()


def digest(value):
    return hashlib.sha256(value).hexdigest()


def build_common_source(transport, scope):
    units = [row for row in transport['units'] if helper['scope_of'](row) == scope]
    assert units and len(units) == len({row['id'] for row in units})
    value = {'kind': 'identity-review-shared-target-source', 'scope': transport['scope'],
             'sourcePacketSha256': transport['sourcePacketSha256'], 'targetUnits': units}
    return value, digest(encode(value))


def factor_part(original, common, common_digest, part_seal):
    count = len(common['targetUnits'])
    assert original['units'][:count] == common['targetUnits']
    assert original['scope'] == common['scope'] and original['sourcePacketSha256'] == common['sourcePacketSha256']
    assert all(helper['scope_of'](row) != helper['scope_of'](common['scope']) for row in original['units'][count:])
    return {'requiredTargetSourceSha256': common_digest, 'fullTransportPartSha256': part_seal,
            'part': {**original, 'units': original['units'][count:]}}


def reconstruct(common, factored):
    if digest(encode(common)) != factored['requiredTargetSourceSha256']:
        raise ValueError('Shared target source changed')
    part = factored['part']
    if part['scope'] != common['scope'] or part['sourcePacketSha256'] != common['sourcePacketSha256']:
        raise ValueError('Shared target source belongs to a different packet')
    recovered = encode({**part, 'units': common['targetUnits'] + part['units']})
    if digest(recovered) != factored['fullTransportPartSha256']:
        raise ValueError('Reconstructed transport differs from protected native part')
    return recovered


def reject_if_accepted(common, part):
    try:
        reconstruct(common, part)
    except ValueError:
        return
    raise AssertionError('Changed target source or continuation data was accepted')


artifact_id = receipt['artifactId']
compressed = helper['github'](f'actions/artifacts/{artifact_id}/zip', helper['LIMIT'])
assert 'sha256:' + digest(compressed) == receipt['artifactDigest']
results = []
with zipfile.ZipFile(io.BytesIO(compressed)) as archive:
    for scope_row in receipt['scopes']:
        scope = scope_row['scope']
        folder = scope.replace('/', '-') + '/'
        full = json.loads(archive.read(folder+'transport-packet.json'))
        contract = json.loads(archive.read(folder+'preparation-receipt.json'))
        common, common_digest = build_common_source(full, scope)
        factored_bytes = len(encode(common))
        previous_bytes = 0
        total_cases = 0
        for descriptor in contract['reviewParts']:
            raw = archive.read(folder+descriptor['file'])
            assert len(raw) == descriptor['bytes'] and digest(raw) == descriptor['sha256']
            original = json.loads(raw)
            reduced = factor_part(original, common, common_digest, descriptor['sha256'])
            assert reconstruct(common, reduced) == raw
            changed_source = copy.deepcopy(common)
            changed_source['targetUnits'][0]['zh'] += '異'
            reject_if_accepted(changed_source, reduced)
            changed_part = copy.deepcopy(reduced)
            changed_part['part']['reviewCases'][0]['proposal']['reason'] += ' tampered'
            reject_if_accepted(common, changed_part)
            factored_bytes += len(encode(reduced))
            previous_bytes += len(raw)
            total_cases += len(original['reviewCases'])
        assert total_cases == scope_row['caseCount'] and previous_bytes == scope_row['totalPreparedPartBytes']
        results.append({'scope':scope, 'reviewParts':scope_row['reviewParts'], 'targetUnitCount':len(common['targetUnits']),
                        'oldPreparedBytes':previous_bytes, 'factoredPreparedBytes':factored_bytes,
                        'bytesAvoided':previous_bytes-factored_bytes, 'caseCount':total_cases,
                        'reconstructedExactPartBytes':True, 'tamperedSourceAndCaseRejected':True})
totals = {key:sum(row[key] for row in results) for key in ('reviewParts','oldPreparedBytes','factoredPreparedBytes','bytesAvoided','caseCount')}
summary = {'artifactId':artifact_id,'scopeCount':len(results),'oldPath':'Every native part contains the full target chapter.',
           'replayPath':'One sealed target source plus dependent native case parts. Canonical or other chapter witnesses stay inline.',
           'results':results,'totals':totals,'productionChange':False,'newInference':False,'tokenSavingsMeasured':False}
assert totals['reviewParts']==21 and totals['caseCount']==216
(root/'retained-shared-review-source-replay.json').write_text(json.dumps(summary,indent=2)+'\n')
print(json.dumps(summary,indent=2))
