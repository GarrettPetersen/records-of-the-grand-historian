from collections import Counter
from hashlib import sha256
import json
import os
from pathlib import Path
import re
import subprocess

tmp = Path(os.environ['TMPDIR'])
frontier = json.loads((tmp/'retained-chronology-frontier-exact-output.json').read_bytes())
revision = frontier['base']
scopes = {r['scope'] for r in frontier['rows'] if not r['chronologyGatePassed']}
refs = subprocess.check_output(['git','for-each-ref','--format=%(refname) %(objectname)','refs/heads','refs/remotes/origin']).decode().splitlines()
pattern = re.compile(r'(?:^|/)(?:audit/|codex/(?:audit-|accept-|.*date|.*chronolog|.*dossier|.*staging))',re.I)
selected = {}
for line in refs:
    name, value = line.split()
    if pattern.search(name):
        selected.setdefault(value, []).append(name)
selected.setdefault(revision, []).append('pinned master')
unique = {}
for rev, descriptions in selected.items():
    raw = subprocess.check_output(['git','ls-tree','-rz',rev,'--','data/people/date-audits','data/people/date-audit-history'])
    for line in raw.decode().split('\0'):
        if not line:
            continue
        info,path = line.split('\t',1)
        _,kind,blob = info.split()
        if kind!='blob' or not path.endswith('.json'):
            continue
        components=path.split('/')
        if components[2]=='date-audit-history':
            if len(components)!=6:
                continue
            scope='/'.join(components[3:5])
        else:
            if len(components)!=5:
                continue
            scope=components[3]+'/'+components[4][:-5]
        if scope not in scopes:
            continue
        record=unique.setdefault((scope,blob),{'scope':scope,'blob':blob,'availableFrom':[]})
        if len(record['availableFrom'])<5:
            record['availableFrom'].append({'revision':rev,'path':path,'refs':descriptions[:3]})
p=subprocess.Popen(['git','cat-file','--batch'],stdin=subprocess.PIPE,stdout=subprocess.PIPE)
audited=[]
status_counts=Counter()
try:
    for key,row in sorted(unique.items()):
        p.stdin.write((row['blob']+'\n').encode())
        p.stdin.flush()
        fields=p.stdout.readline().decode().split()
        assert fields[:2]==[row['blob'],'blob']
        size=int(fields[2])
        content=p.stdout.read(size)
        assert len(content)==size and p.stdout.read(1)==b'\n'
        report=json.loads(content)
        status_counts[report.get('status')]+=1
        if report.get('status')=='audited':
            audited.append({**row,'reportSha256':sha256(content).hexdigest(),'sourceHash':report.get('sourceHash'),
                 'extractionHash':report.get('extractionHash'),'reviewedAt':report.get('reviewedAt'),'reviewer':report.get('reviewer')})
finally:
    p.stdin.close()
    assert p.wait(timeout=30)==0
result={'frontierBase':revision,'refsScanned':len(selected),'frontierScopes':len(scopes),'recordsScanned':len(unique),
        'statusesAcrossDistinctSourceReportPairs':dict(status_counts),'auditedRecords':audited}
(tmp/'expanded-retained-chronology-audited-report-index.json').write_text(json.dumps(result,indent=2)+'\n')
print(json.dumps({'resolvedTips':len(selected),'scopesWithAuditedHistory':len({r['scope'] for r in audited}),
                  'uniqueScopeReportPairs':len(unique),'auditedCandidates':len(audited)}))
