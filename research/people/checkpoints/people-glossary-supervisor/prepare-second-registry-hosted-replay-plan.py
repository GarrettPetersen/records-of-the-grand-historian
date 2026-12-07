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
registry='a8b5bf79f39c400f8adb2360f03d6aa6fa2f20d9'
asset=0

def github(path):
    raw=subprocess.check_output(['gh','api','-H','Accept: application/vnd.github.raw+json',repo+'/'+path],timeout=20)
    assert len(raw)<1024*1024
    return raw

reference_run=47779378577
reference=json.loads(github(f'actions/runs/{reference_run}'))
assert reference['conclusion']=='success'
manifest=json.loads(github(f'actions/runs/{reference_run}/artifacts?per_page=20'))
reference_artifact=next(a for a in manifest['artifacts'] if a['name']=='shiji-050-original-native-dossier-review-evidence')
assert reference_artifact['id']==16043035086 and not reference_artifact['expired']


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
            'independentReports':refs,'existingHoldCaseIds':row['preservedHolds'],'packetBytes':receipt['packetBytes'],'fullTransportBytes':receipt['transportBytes'],'partBytes':sum(p['bytes'] for p in receipt.get('reviewParts',[]))}

with ThreadPoolExecutor(max_workers=8) as pool:
    assignments=list(pool.map(materialize,[r for r in inventory['results'] if r['registryRevision']==registry]))
assert len(assignments)==35
result={'currentMaster':inventory['masterRevision'],'historicalSourceRevision':registry,'archivedRegistryArtifact':None,'registryRebuildReference':{'workflowRun':reference_run,'artifactId':reference_artifact['id']},
 'workflowMatrix':{'include':[{'revision':registry,'registryArtifact':asset,'assignments':[{
    key: row[key] for key in ('scope','book','chapter','files','plan','transportMaxBytes')
 } for row in assignments]}]},'assignments':assignments,'caseCount':sum(row['caseCount'] for row in assignments),'recordedHolds':sum(len(row['existingHoldCaseIds']) for row in assignments),'sourceAndTransportBytes':sum(row['packetBytes']+row['fullTransportBytes']+row['partBytes'] for row in assignments),'publicationAuthority':False}
(root/'second-registry-35-chapter-replay-plan.json').write_text(json.dumps(result,indent=2)+'\n')
print(json.dumps({k:result[k] for k in ('caseCount','recordedHolds','sourceAndTransportBytes')},indent=2))
