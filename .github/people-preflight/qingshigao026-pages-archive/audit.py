import hashlib,io,json,os,re,subprocess,sys,tarfile,zipfile
from pathlib import Path
from xml.etree import ElementTree

bundle,baseline,out=map(Path,sys.argv[1:])
repo='repos/'+os.environ['GITHUB_REPOSITORY']+'/'
revision=os.environ['TARGET']
master_run=os.environ['RUN']
protected_run='47652992689'
head='893989d4d914198981889fac1aef93bd950d4695'
old_revision='bfa55a5ba6cd4b793fd5062f3d1bcf1059e8f742'
scope_people={"chenshu-030":[73,313],"hanshu-091":[85,594],"nanqishu-060":[15,40],"qingshigao-026":[16,44],"qingshigao-027":[3,6],"qingshigao-047":[3,41],"qingshigao-300":[41,313],"qingshigao-377":[30,201],"qingshigao-378":[47,292],"qingshigao-391":[41,267],"shiji-051":[34,268],"shiji-084":[46,320],"shiji-098":[38,164],"shiji-115":[22,224]}
def digest(raw):
 return 'sha256:'+hashlib.sha256(raw).hexdigest()
def gh(p):
 return subprocess.check_output(['gh','api',repo+p],timeout=90)
def api(p):
 return json.loads(gh(p))
git=api('git/commits/'+revision)
assert [p['sha'] for p in git['parents']]==[old_revision,head]
assert git['tree']['sha']==api('git/commits/'+head)['tree']['sha']
def contribution(run,sha,event):
 r=api('actions/runs/'+run)
 assert r['event']==event and r['path']=='.github/workflows/master-build-gate.yml'
 assert r['status']=='completed' and r['conclusion']=='success' and r['head_sha']==sha
 [asset]=[a for a in api('actions/runs/'+run+'/artifacts')['artifacts'] if a['name']=='changed-people-chapter-contributions' and not a['expired']]
 assert 0<asset['size_in_bytes']<2**21
 archive=gh('actions/artifacts/'+str(asset['id'])+'/zip')
 assert digest(archive)==asset['digest']
 expected={'qualification-and-contribution.json','bilingual-mentions.json','glossary-001.xhtml'}
 with zipfile.ZipFile(io.BytesIO(archive)) as z:
  assert sorted(z.namelist())==sorted(key+'/'+name for key in scope_people for name in expected)
  files={key:{name:z.read(key+'/'+name) for name in expected} for key in scope_people}
 return files,{'id':asset['id'],'sha256':asset['digest']}
old,pr_info=contribution(protected_run,head,'pull_request')
current,master_info=contribution(master_run,revision,'push')
proof=json.loads((bundle/'proof.json').read_bytes())
assert proof['revision']==revision
projection=proof['projection']
identity=proof['identityInputs']
certificate={'inputs':identity,'projection':projection}
out.mkdir()
scopes={}
profile_ids={}
for key, (people,links) in scope_people.items():
 b,c=key.split('-')
 scope={'book':b,'chapter':c}
 q=json.loads(current[key]['qualification-and-contribution.json'])
 prev=json.loads(old[key]['qualification-and-contribution.json'])
 assert q['scope']==scope and q['dataQualified'] and q['people']==people and q['bilingualMentionLinks']==links
 assert q['ebookContribution']['verified'] and not q['ebookContribution']['wholeBookCertified']
 for field in ('inputs','qualifiedGateEvidence','identityInputs','personTargets','mentionTargets','reviewedCases','reviewedAmbiguousCases','bilingualMentionLinks','ebookContribution'):
  assert q[field]==prev[field],(key,field)
 assert q['websiteContribution']['pages']==prev['websiteContribution']['pages']
 assert q['websiteContribution']['inputs']==prev['websiteContribution']['inputs']
 assert current[key]['bilingual-mentions.json']==old[key]['bilingual-mentions.json']
 assert current[key]['glossary-001.xhtml']==old[key]['glossary-001.xhtml']
 pages={row['slug']:row for row in q['websiteContribution']['pages']}
 assert len(pages)==people
 assert q['websiteContribution']['inputs']==identity and q['websiteContribution']['projection']==projection
 assert {(row['id'],row['slug']) for row in pages.values()}=={(row['id'],row['slug']) for row in q['personTargets']}
 folder=out/key
 folder.mkdir()
 (folder/'profiles.json').write_text(json.dumps(list(pages.values())))
 (folder/'marks.json').write_bytes(current[key]['bilingual-mentions.json'])
 (folder/'qualification-and-contribution.json').write_bytes(current[key]['qualification-and-contribution.json'])
 for slug,row in pages.items():
  assert re.fullmatch(r'[a-z0-9-]+',slug)
  entry=profile_ids.setdefault(slug,{'hash':row['htmlSha256'],'scopes':[]})
  assert entry['hash']==row['htmlSha256']
  entry['scopes'].append(key)
 scopes[key]={'gate':q['qualifiedGateEvidence'][0],'people':people,'bilingualLinks':links,'profileHashes':{slug:r['htmlSha256'] for slug,r in pages.items()},
   'receiptSha256':digest(current[key]['qualification-and-contribution.json']),'ebook':q['ebookContribution']}
status=sitemap=None
chapters={}
profiles=set()
path_by_chapter={f'public/{key.replace("-","/")}.html':key for key in scopes}
with tarfile.open(bundle/'website.tar.gz','r|gz') as tar:
 for member in tar:
  if member.name=='public/data/people/site-status.json':
   status=tar.extractfile(member).read()
  elif member.name=='public/sitemap.xml':
   sitemap=tar.extractfile(member).read()
  elif member.name in path_by_chapter:
   key=path_by_chapter[member.name]
   chapters[key]=tar.extractfile(member).read()
  elif re.fullmatch(r'public/data/people/pages/\d{4}\.json',member.name):
   shard=json.load(tar.extractfile(member))
   matching=set(shard['pages'])&profile_ids.keys()
   if matching:
    assert shard['v']==2 and shard['certification']==certificate
   for slug in matching:
    raw=shard['pages'][slug].encode()
    assert slug not in profiles and digest(raw)==profile_ids[slug]['hash']
    profiles.add(slug)
    for key in profile_ids[slug]['scopes']:
     (out/key/(slug+'.html')).write_bytes(raw)
assert status and sitemap and set(chapters)==set(scopes) and profiles==set(profile_ids)
assert digest(status)=='sha256:'+proof['checkedStatusSha256']
new=json.loads(status)
before=json.loads(baseline.read_bytes())
assert before['certificate']['projection']=='sha256:fcc0603b38fa74a8a60dc6fddc3e92e85b26845880c3455356ce0aa8f63e99b3'
assert new['certificate']['projection']==projection and new['certificate']['inputs']==identity
def gates(document):
 rows=document['certificate']['gates']
 keyed={(g['book'],g['chapter']):g for g in rows}
 assert len(keyed)==len(rows)
 return keyed
old_gates,new_gates=gates(before),gates(new)
assert old_gates.keys()<=new_gates.keys()
assert new_gates.keys()-old_gates.keys()=={('qingshigao','026')}
changed=sorted('/'.join(scope) for scope,row in old_gates.items() if new_gates[scope]!=row)
assert set(changed)<={scope.replace('-','/') for scope in scope_people},changed
routes=[loc.text for loc in ElementTree.fromstring(sitemap).findall('.//{*}loc')]
assert len(routes)==len(set(routes))
assert {'https://24histories.com/people/'+slug+'.html' for slug in profiles}<=set(routes)
for key,raw in chapters.items():
 b,c=key.split('-')
 assert scopes[key]['gate']==new_gates[(b,c)]
 scopes[key]['chapterHtmlSha256']=digest(raw)
 (out/key/'chapter.html').write_bytes(raw)
assert new['publication']['publishedNonemptyChapters']==before['publication']['publishedNonemptyChapters']+1
assert new['publication']['zeroPersonReviews']==before['publication']['zeroPersonReviews']
print(json.dumps({'revision':revision,'projection':projection,'identityInputs':identity,'archiveSha256':proof['tarSha256'] if 'tarSha256' in proof else None,
 'siteStatusSha256':digest(status),'protectedPrProjection':prev['websiteContribution']['projection'],'priorGatesRetained':len(old_gates),'changedPriorGates':changed,'publication':new['publication'],
 'scopes':scopes,'contributionArtifacts':{'protected':pr_info,'master':master_info}},indent=2))
