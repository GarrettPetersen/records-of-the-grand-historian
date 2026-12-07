import hashlib
import json
import os
from pathlib import Path
import re
import subprocess
from concurrent.futures import ThreadPoolExecutor

root=Path(os.environ['TMPDIR'])
inventory=json.loads((root/'retained-archive-preparation-census.json').read_bytes())
repo='repos/GarrettPetersen/records-of-the-grand-historian'
registry='110c2f92a0e7994af8d9218f76c80ccd72b98d5c'
asset=15648215079

def github(path):
    raw=subprocess.check_output(['gh','api','-H','Accept: application/vnd.github.raw+json',repo+'/'+path],timeout=20)
    assert len(raw)<1024*1024
    return raw

metadata=json.loads(github(f'actions/artifacts/{asset}'))
assert metadata['id']==asset and not metadata['expired'] and metadata['name']=='people-registry-'+registry
assert re.fullmatch(r'sha256:[a-f0-9]{64}',metadata['digest'])


def bare(value):
    value=value.removeprefix('sha256:')
    assert re.fullmatch(r'[a-f0-9]{64}',value)
    return value


def materialize(row):
    assert row['registryRevision']==registry and row['sourceRevision']==registry and row['exactOriginalCoverageInHeadReports']
    revision=row['revision']
    prep=github(f'contents/{row["preparationReceipt"]}?ref={revision}')
    receipt=json.loads(prep)
    assert receipt['planFingerprint']==row['planFingerprint'] and receipt['metric'+'s']['cases']==row['requiredCases']
    book,chapter=row['scope'].split('/')
    assert receipt['scope']=={'book':book,'chapter':chapter} and receipt['sourceRevision']==registry
    files={'source-review-packet.json':bare(receipt['sourcePacketSha256']),'transport-packet.json':bare(receipt['transportSha256'])}
    for part in receipt.get('reviewParts',[]):
        assert re.fullmatch(r'transport-part-\d{3}\.json',part['file'])
        files[part['file']]=bare(part['sha256'])
    refs=[]
    for file in row['files']:
        raw=github(f'contents/{file}?ref={revision}')
        report=json.loads(raw)
        assert report['planFingerprint']==row['planFingerprint']
        refs.append({'path':file,'revision':revision,'sha256':hashlib.sha256(raw).hexdigest(),'declaredAgentId':report['reviewer']['agentId'],'caseCount':len(report['reviews'])})
    assert sum(r['caseCount'] for r in refs)==row['requiredCases']
    return {'scope':book+'-'+chapter,'book':book,'chapter':chapter,'files':files,'plan':receipt['planFingerprint'],
            'transportMaxBytes':receipt['transportPolicy']['maxBytes'],'caseCount':row['requiredCases'],
            'preparationReceipt':{'path':row['preparationReceipt'],'revision':revision,'sha256':hashlib.sha256(prep).hexdigest()},
            'independentReports':refs,'existingHoldCaseIds':row['preservedHolds']}

with ThreadPoolExecutor(max_workers=4) as pool:
    assignments=list(pool.map(materialize,[r for r in inventory['results'] if r['registryRevision']==registry]))
assert len(assignments)==10
result={'currentMaster':inventory['masterRevision'],'historicalSourceRevision':registry,'archivedRegistryArtifact':asset,'archivedRegistryDigest':metadata['digest'],'archivedRegistryExpiresAt':metadata['expires_at'],
 'workflowMatrix':{'include':[{'revision':registry,'registryArtifact':asset,'assignments':[{
    key: row[key] for key in ('scope','book','chapter','files','plan','transportMaxBytes')
 } for row in assignments]}]},'assignments':assignments,'caseCount':sum(row['caseCount'] for row in assignments),'recordedHolds':sum(len(row['existingHoldCaseIds']) for row in assignments),'publicationAuthority':False}
(root/'expiring-registry-ten-chapter-replay-plan.json').write_text(json.dumps(result,indent=2)+'\n')
print(json.dumps({k:result[k] for k in ('caseCount','recordedHolds','archivedRegistryExpiresAt')},indent=2))
