import hashlib
import io
import json
import os
import re
import subprocess
import sys
import tarfile
import xml.etree.ElementTree as ET
import zipfile
from pathlib import Path

bundle, baseline, baseline_sitemap, sample = map(Path, sys.argv[1:])
target, tree, pr_run, master_run, pr_head = (os.environ[key] for key in ('TARGET','TREE','PR_RUN','RUN','PR_HEAD'))
api_root = 'repos/' + os.environ['GITHUB_REPOSITORY'] + '/'
scope = {'book':'jiuwudaishi','chapter':'062'}
path_key = 'jiuwudaishi-062/'
collateral = {'010', '011', '042', '066', '070'}
scope_codes = collateral | {'062'}
old_slug = 'wang-yuyu-cadbg3v1'
wang_id = 'per_CADBG3V10JZ8ZAB1CMQ1'
def shard_name(suffix):
    number=0x811c9dc5
    for char in suffix:
        number=((number ^ ord(char)) * 0x01000193) & 0xffffffff
    return f'{number % 1024:04}'
digest = lambda b: hashlib.sha256(b).hexdigest()
jh = lambda b: 'sha256:' + digest(b)
read = lambda p: json.loads(p.read_bytes())
gh = lambda path: subprocess.check_output(['gh', 'api', api_root + path], timeout=90)
api = lambda path: json.loads(gh(path))
git = api('git/commits/' + target)
assert git['tree']['sha'] == tree
assert len(git['parents']) == 2 and git['parents'][1]['sha'] == pr_head

def qualified(run_id, sha, event):
    run = api('actions/runs/' + run_id)
    assert run['status'] == 'completed' and run['conclusion'] == 'success'
    assert run['event'] == event and run['head_sha'] == sha
    assert run['path'] == '.github/workflows/master-build-gate.yml'
    artifacts = api('actions/runs/' + run_id + '/artifacts')['artifacts']
    [meta] = [a for a in artifacts if a['name'] == 'changed-people-chapter-contributions' and not a['expired']]
    assert 0 < meta['size_in_bytes'] < 2 * 1024 * 1024
    contents = gh('actions/artifacts/' + str(meta['id']) + '/zip')
    assert jh(contents) == meta['digest']
    with zipfile.ZipFile(io.BytesIO(contents)) as archive:
        assert sorted(f for f in archive.namelist() if not f.endswith('/')) == sorted(
            f'jiuwudaishi-{code}/' + name for code in scope_codes
            for name in ('qualification-and-contribution.json','bilingual-mentions.json','glossary-001.xhtml'))
        companion = {code: json.loads(archive.read(f'jiuwudaishi-{code}/qualification-and-contribution.json')) for code in collateral}
        q, marks, glossary = (archive.read(path_key + name)
            for name in ('qualification-and-contribution.json','bilingual-mentions.json','glossary-001.xhtml'))
    report = json.loads(q)
    assert report['scope'] == scope and report['reviewedCases'] == report['people'] == 92
    assert report['dataQualified'] and not report['livePublished']
    assert report['ebookContribution']['verified'] and not report['ebookContribution']['wholeBookCertified']
    for code, item in companion.items():
        assert item['scope'] == {'book':'jiuwudaishi','chapter':code}
        assert item['dataQualified'] and not item['livePublished'] and item['ebookContribution']['verified']
        assert item['identityInputs'] == report['identityInputs']
        assert item['websiteContribution']['projection'] == report['websiteContribution']['projection']
        assert len(item['qualifiedGateEvidence']) == 1 and item['reviewedCases'] > 0
    return report, marks, glossary, {'id':meta['id'],'sha256':meta['digest'],'receiptSha256':jh(q)}, companion

q, marks, glossary, master_q, master_collateral = qualified(master_run,target,'push')
p, pr_marks, pr_glossary, pr_q, pr_collateral = qualified(pr_run,pr_head,'pull_request')
keys = ['inputs','qualifiedGateEvidence','identityInputs','personTargets','mentionTargets','reviewedCases',
        'reviewedAmbiguousCases','bilingualMentionLinks','ebookContribution']
assert all(q[key] == p[key] for key in keys)
for code in collateral:
    assert all(master_collateral[code][key] == pr_collateral[code][key] for key in keys)
    assert master_collateral[code]['websiteContribution']['pages'] == pr_collateral[code]['websiteContribution']['pages']
assert marks == pr_marks and glossary == pr_glossary
pages = {row['slug']:row for row in q['websiteContribution']['pages']}
assert len(pages) == len(q['personTargets']) == 92
assert q['websiteContribution']['pages'] == p['websiteContribution']['pages']
assert {(r['id'],r['slug']) for r in q['personTargets']} == {(r['id'],r['slug']) for r in pages.values()}
identity_inputs = q['identityInputs']
scope_pin = read(Path('candidate-pins.json'))
assert scope_pin['master'] == git['parents'][0]['sha']
assert q['inputs'] == {role:scope_pin['files'][role if role!='dateAudit' else 'date']
    for role in ('source','extraction','editorial','dateAudit')}
proof = read(bundle / 'proof.json')
assert proof['revision'] == target and proof['identityInputs'] == identity_inputs
certificate = {'inputs':identity_inputs,'projection':proof['projection']}
assert q['websiteContribution']['inputs'] == certificate['inputs']
assert q['websiteContribution']['projection'] == certificate['projection']
old_raw = baseline.read_bytes()
assert digest(old_raw) == 'c38e77e71e703bee98169a39ebca17e047967d268b0e6077ac51b287dd930804'
def gate_set(status):
    gates = status['certificate']['gates']
    keyed = {(g['book'],g['chapter']):g for g in gates}
    assert len(keyed) == len(gates)
    return keyed
old = gate_set(json.loads(old_raw))
scope_key = ('jiuwudaishi','062')
assert len(old) == 155 and scope_key in old
prior_gate = old.pop(scope_key)
older_companions = {code:old.pop(('jiuwudaishi',code)) for code in collateral}

def routes(data):
    result = sorted(loc.text for loc in ET.fromstring(data).findall('.//{*}loc')
      if loc.text and re.fullmatch(r'https://24histories\.com/people/[a-z0-9-]+\.html',loc.text))
    assert len(result) == len(set(result))
    return result

def compact(data):
    return json.dumps(data,separators=(',',':')).encode()

old_routes = routes(baseline_sitemap.read_bytes())
assert len(old_routes) == 8853
assert digest(compact(old_routes)) == 'cdd9f4530e842b2b92775b63756a88d3c74b468c8a9b8b13761fc9d45e993efe'
sample.mkdir(mode=0o700)
status_bytes = sitemap = chapter = redirect = None
hashes = {}
with tarfile.open(bundle / 'website.tar.gz','r|gz') as archive:
    for member in archive:
        if member.name == 'public/data/people/site-status.json':
            status_bytes = archive.extractfile(member).read()
        elif member.name == 'public/sitemap.xml':
            sitemap = archive.extractfile(member).read()
        elif member.name == 'public/jiuwudaishi/062.html':
            chapter = archive.extractfile(member).read()
        elif member.name == 'public/data/people/redirects/' + shard_name('cadbg3v1') + '.json':
            redirect = json.load(archive.extractfile(member))
        elif re.fullmatch(r'public/data/people/pages/\d{4}\.json', member.name):
            shard = json.load(archive.extractfile(member))
            for slug in shard['pages'].keys() & pages.keys():
                assert slug not in hashes and shard['v'] == 2 and shard['certification'] == certificate
                raw = shard['pages'][slug].encode('utf-8')
                hashes[slug] = jh(raw)
                assert pages[slug]['htmlSha256'] == hashes[slug]
                (sample/(slug + '.html')).write_bytes(raw)
assert set(hashes) == set(pages) and chapter and sitemap and status_bytes
status = json.loads(status_bytes)
assert jh(status_bytes) == 'sha256:' + proof['checkedStatusSha256']
assert status['certificate']['projection'] == proof['projection'] and status['certificate']['inputs'] == identity_inputs
gates = gate_set(status)
assert len(gates) == 155 and all(gates.get(k) == v for k,v in old.items())
gate = gates[scope_key]
assert gate != prior_gate
assert q['qualifiedGateEvidence'] == [gate]
for code, old_gate in older_companions.items():
    current_gate = gates[('jiuwudaishi',code)]
    assert master_collateral[code]['qualifiedGateEvidence'] == [current_gate]
    assert current_gate['identityReview'] != old_gate['identityReview']
    assert {k:v for k,v in current_gate.items() if k!='identityReview'} == {k:v for k,v in old_gate.items() if k!='identityReview'}
new_routes = routes(sitemap)
[wang] = [row for row in q['personTargets'] if row['id'] == wang_id]
assert wang['name']['en'] == 'Wang Qianyu'
new_slug = wang['slug']
assert new_slug == 'wang-qianyu-cadbg3v1'
assert redirect['v'] == 1 and redirect['redirects']['cadbg3v1'] == new_slug
prefix = 'https://24histories.com/people/'
assert set(old_routes) - set(new_routes) == {prefix + old_slug + '.html'}
assert set(new_routes) - set(old_routes) == {prefix + new_slug + '.html'}
assert {prefix + slug + '.html' for slug in pages} <= set(new_routes)
published = status['publication']
assert (published['publishedNonemptyChapters'],published['zeroPersonReviews'],published['publishedPeople']) == (140,15,len(new_routes))
(sample/'chapter.html').write_bytes(chapter)
(sample/'marks.json').write_bytes(marks)
(sample/'profiles.json').write_bytes(compact(list(pages.values())))
summary = {'revision':target,'projection':proof['projection'],'qualificationProjection':p['websiteContribution']['projection'],
    'siteStatusSha256':proof['checkedStatusSha256'],'chapterHtmlSha256':digest(chapter),'gate':gate,
    'profileHtmlSha256':{slug:value.removeprefix('sha256:') for slug,value in hashes.items()},
    'priorGatesPreserved':len(old),'legacyGatesRevalidated':len(collateral),'priorRoutesPreserved':len(old_routes),
    'redirect':{'from':old_slug,'to':new_slug},'nonemptyChapters':140,
    'zeroPersonReviews':15,'profileRoutes':len(new_routes),'routeSetSha256':digest(compact(new_routes)),
    'qualificationEvidence':{'pr':pr_q,'master':master_q,'ebook':q['ebookContribution']}}
print(json.dumps(summary,indent=2))
