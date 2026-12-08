import hashlib,io,json,os,subprocess,zipfile
from pathlib import Path
root=Path(os.environ['TMPDIR'])
b=subprocess.check_output(['gh','api','repos/{owner}/{repo}/actions/artifacts/16138862467/zip'])
assert len(b)==6352528 and hashlib.sha256(b).hexdigest()=='1b243c3fd9a13c76a642a46e0c576884c234ae9e2faae41310e01103953adcde'
rows=[]
with zipfile.ZipFile(io.BytesIO(b)) as z:
 for r in json.loads(z.read('batch-index.json'))['notes']:
  scope=r['scope']
  folder=scope.replace('/','-')
  receipt=json.loads(z.read(folder+'/preparation-receipt.json'))
  parts=[]
  for s in receipt['reviewParts']:
   data=z.read(folder+'/'+s['file'])
   assert len(data)==s['bytes'] and hashlib.sha256(data).hexdigest()==s['sha256']
   parts.append(json.loads(data))
  rows.append({'scope':scope,'parts':parts,'nativeHashes':['sha256:'+s['sha256'] for s in receipt['reviewParts']],
               'nativeBytes':[s['bytes'] for s in receipt['reviewParts']]})
p=subprocess.run(['node',str(root/'people-shared-identity-source-replay.mjs')],input=json.dumps(rows,ensure_ascii=False).encode(),check=True,stdout=subprocess.PIPE)
data=json.loads(p.stdout)
print([{'scope':x['scope'],'parts':x['parts'],'before':x['before'],'after':x['after']} for x in data])
print('total_before',sum(x['before'] for x in data),'total_after',sum(x['after'] for x in data))
(root/'six-retained-shared-source-byte-replay.json').write_bytes(p.stdout)
