import argparse, hashlib, io, json, re, subprocess, tempfile, zipfile
from pathlib import Path

parser=argparse.ArgumentParser()
parser.add_argument('--run', type=int, required=True)
parser.add_argument('--revision', required=True)
parser.add_argument('--book', required=True)
parser.add_argument('--chapter', required=True)
parser.add_argument('--baseline',type=Path)
args=parser.parse_args()
assert re.fullmatch(r'[0-9a-f]{40}',args.revision)
assert re.fullmatch(r'[a-z0-9_-]+',args.book) and re.fullmatch(r'\d{3}',args.chapter)
repository='repos/GarrettPetersen/records-of-the-grand-historian'
def gh(endpoint):
    return json.loads(subprocess.check_output(['gh','api',f'{repository}/{endpoint}']))
def digest(contents):
    return 'sha256:'+hashlib.sha256(contents).hexdigest()
def info():
    return json.loads(subprocess.check_output(['curl','-fsS','https://24histories.com/data/people/site-status.json']))
def key(row): return (row['book'],row['chapter'])

run=gh(f'actions/runs/{args.run}')
assert run['head_sha']==args.revision and run['event']=='push' and run['head_branch']=='master'
scope=(args.book,args.chapter)
live=info()
live_gate=[row for row in live['certificate']['gates'] if key(row)==scope]
if run['status']!='completed' or not live_gate:
    print(json.dumps({'stage':'waiting-for-protected-build' if run['status']!='completed' else 'waiting-for-live-certificate',
        'run':args.run,'runStatus':run['status'],'conclusion':run['conclusion'],
        'liveProjection':live['certificate']['projection'],'liveNonempty':live['publication']['publishedNonemptyChapters'],
        'scope':scope,'verified':False}))
    raise SystemExit(0 if run['conclusion'] in (None,'success') else 1)
assert run['conclusion']=='success'
assert len(live_gate)==1
artifacts=gh(f'actions/runs/{args.run}/artifacts')['artifacts']
exact=[a for a in artifacts if a['name']=='changed-people-chapter-contributions' and not a['expired']]
assert len(exact)==1
artifact=exact[0]
assert artifact['workflow_run']['head_sha']==args.revision and artifact['workflow_run']['id']==args.run
assert artifact['size_in_bytes']<8*1024*1024
zip_bytes=subprocess.check_output(['gh','api',f"{repository}/actions/artifacts/{artifact['id']}/zip"])
assert digest(zip_bytes)==artifact['digest']
archive_entry=f'{args.book}-{args.chapter}/qualification-and-contribution.json'
with zipfile.ZipFile(io.BytesIO(zip_bytes)) as archive:
    receipt_bytes=archive.read(archive_entry)
receipt=json.loads(receipt_bytes)
assert key(receipt['scope'])==scope and receipt['qualifiedGateEvidence']==live_gate
assert receipt['websiteContribution']['projection']==live['certificate']['projection']
assert receipt['ebookContribution']['verified']
original_gates_unchanged=None
if args.baseline:
    prior=json.loads(args.baseline.read_text())
    old={key(row):row for row in prior['certificate']['gates']}
    new={key(row):row for row in live['certificate']['gates']}
    assert scope not in old and set(new)-set(old)=={scope} and set(old)<=set(new)
    assert all(new[key]==row for key,row in old.items())
    assert live['publication']['publishedNonemptyChapters']==prior['publication']['publishedNonemptyChapters']+1
    assert live['publication']['zeroPersonReviews']==prior['publication']['zeroPersonReviews']
    original_gates_unchanged=len(old)
with tempfile.TemporaryDirectory(prefix='people-live-scope-proof-') as directory:
    receipt_path=Path(directory)/'qualified-contribution.json'
    receipt_path.write_bytes(receipt_bytes)
    verification=json.loads(subprocess.check_output(['node','scripts/verify-live-people-chapter-release.mjs',
        '--revision',args.revision,'--receipt',str(receipt_path)]))
assert verification['verified'] and verification['profilesWithExactHtml']==receipt['people']
assert info()['certificate']['projection']==live['certificate']['projection']
print(json.dumps({'stage':'independently-verified-live','run':args.run,'artifact':artifact['id'],
    'artifactDigest':artifact['digest'],'contributionDigest':digest(receipt_bytes),
    'oldGatesPreserved':original_gates_unchanged,'liveNonempty':live['publication']['publishedNonemptyChapters'],
    'verification':verification},indent=2))
