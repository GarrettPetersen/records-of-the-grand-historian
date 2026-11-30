import argparse
import hashlib
import json
import re
import tarfile
import xml.etree.ElementTree as ET
from collections import Counter
from html.parser import HTMLParser
from pathlib import Path

parser=argparse.ArgumentParser()
parser.add_argument('--bundle',type=Path,required=True)
parser.add_argument('--baseline',type=Path,required=True)
parser.add_argument('--beiqishu',type=Path,required=True)
parser.add_argument('--songshu',type=Path,required=True)
parser.add_argument('--out',type=Path,required=True)
args=parser.parse_args()
digest=lambda data:hashlib.sha256(data).hexdigest()
encode=lambda value: json.dumps(value,ensure_ascii=False,separators=(',',':')).encode()
baseline_bytes=args.baseline.read_bytes()
assert digest(baseline_bytes)=='4244b66ce097dbbec0282a5273557a5e0033cb9e92b8bfa061dd6a02dabd1025'
baseline=json.loads(baseline_bytes)
old_gate_rows={(r['book'],r['chapter']):r for r in baseline['certificate']['gates']}
assert len(old_gate_rows)==151
scopes={('beiqishu','031'):(args.beiqishu,52,192,218),('songshu','004'):(args.songshu,30,81,81)}
people={}
reports={}
for scope,(file,count,zh,en) in scopes.items():
    proof=json.loads(file.read_bytes())
    assert (proof['scope']['book'],proof['scope']['chapter'])==scope
    ids={row['canonicalPersonId'] for row in proof['plan']['cases']}
    assert len(ids)==count
    assert set(people).isdisjoint(ids)
    for person_id in ids:
        people[person_id]=scope
    reports[scope]={'scope':'/'.join(scope),'proofBytesSha256':digest(file.read_bytes()),
                    'cases':count,'expectedLinks':{'zh':zh,'en':en}}
suffixes={person_id[4:12].lower():person_id for person_id in people}
assert len(suffixes)==82

class PassageLinks(HTMLParser):
    void={'area','base','br','col','embed','hr','img','input','link','meta','param','source','track','wbr'}
    def __init__(self):
        super().__init__()
        self.stack=[]
        self.links=[]
    def handle_starttag(self, tag, raw):
        attrs=dict(raw)
        unit=attrs.get('id','')
        language=unit[:2] if re.fullmatch(r'(?:en|zh)-s\d+[a-z]*',unit) else None
        if tag=='a' and (target:=attrs.get('data-person-id',attrs.get('data-nested-person-id'))):
            contexts=[lang for _,lang in self.stack if lang]
            assert contexts,f'Unanchored person link to {target}'
            assert not any(t=='a' for t,_ in self.stack)
            self.links.append((contexts[-1],target,attrs.get('href')))
        if tag not in self.void:
            self.stack.append((tag,language))
    def handle_endtag(self, tag):
        for i in range(len(self.stack)-1,-1,-1):
            if self.stack[i][0]==tag:
                del self.stack[i:]
                break

status=None
sitemap=None
chapter_pages={}
profile_pages={}
with tarfile.open(args.bundle/'website.tar.gz','r|gz') as archive:
    for member in archive:
        name=member.name
        if name=='public/data/people/site-status.json':
            status_bytes=archive.extractfile(member).read()
            status=json.loads(status_bytes)
        elif name=='public/sitemap.xml':
            sitemap=archive.extractfile(member).read()
        elif name in {'public/'+('/'.join(scope))+'.html' for scope in scopes}:
            chapter_pages[name]=archive.extractfile(member).read()
        elif re.fullmatch(r'public/data/people/pages/\d{4}\.json',name):
            shard=json.load(archive.extractfile(member))
            for slug,html in shard['pages'].items():
                if (person:=suffixes.get(slug.rsplit('-',1)[-1])) is not None:
                    assert person not in profile_pages
                    profile_pages[person]=(slug,html,shard['certification'])
proof=json.loads((args.bundle/'proof.json').read_bytes())
assert status and digest(status_bytes)==proof['checkedStatusSha256']
assert status['certificate']['projection']==proof['projection'] and status['published'] and not status['preview']
new_rows={(r['book'],r['chapter']):r for r in status['certificate']['gates']}
assert set(new_rows)==set(old_gate_rows)|set(scopes)
assert all(new_rows[key]==row for key,row in old_gate_rows.items())
for scope in scopes:
    file=scopes[scope][0]
    canonical = json.dumps(json.loads(file.read_bytes()),ensure_ascii=False,separators=(',',':'),sort_keys=True).encode()
    assert new_rows[scope]['identityReview']=='sha256:'+digest(canonical)
assert status['publication']['publishedNonemptyChapters']==138
assert status['publication']['zeroPersonReviews']==15
assert len(profile_pages)==len(people)
urls=[loc.text for loc in ET.fromstring(sitemap).findall('.//{*}loc')
      if loc.text and loc.text.startswith('https://24histories.com/people/') and loc.text.endswith('.html')]
assert len(urls)==len(set(urls))==8520==status['publication']['publishedPeople']
target_urls={'https://24histories.com/people/'+slug+'.html' for slug,_,_ in profile_pages.values()}
assert target_urls.issubset(urls)
# The prior site contains 21 shared profiles. Its exact URL set is supplied by
# the live deployment and pre-bound by the prior verified full-route digest.
prior_route_file=args.baseline.with_name('baseline-sitemap.xml')
prior_routes=sorted(loc.text for loc in ET.parse(prior_route_file).findall('.//{*}loc')
  if loc.text and loc.text.startswith('https://24histories.com/people/') and loc.text.endswith('.html'))
assert len(prior_routes)==len(set(prior_routes))==8459
assert digest(encode(prior_routes))=='fed9699fbf347a6d5dab6732feea355e4b847f2a07cfeac91025d3f7ed183de3'
assert set(prior_routes).issubset(urls) and len(set(urls)-set(prior_routes))==61
assert set(urls)-set(prior_routes)==target_urls-set(prior_routes)
profile_sha={}
for person,(slug,html,cert) in profile_pages.items():
    book,chapter=people[person]
    assert cert['projection']==proof['projection'] and cert['inputs']==proof['identityInputs']
    pattern=rf'href="\.\./{book}/{chapter}\.html#(?:en|zh)-s\d+[a-z]*"'
    assert re.search(pattern,html),f'Missing scoped backlink {person}'
    profile_sha[person]={'slug':slug,'sha256':digest(html.encode())}
for scope in scopes:
    book,chapter=scope
    document=chapter_pages['public/'+book+'/'+chapter+'.html']
    links=PassageLinks()
    links.feed(document.decode())
    assert dict(Counter(language for language,_,_ in links.links))==reports[scope]['expectedLinks']
    for _,person,href in links.links:
        assert people.get(person)==scope and href.endswith('/'+profile_pages[person][0]+'.html')
    reports[scope]['chapterHtmlSha256']=digest(document)
    reports[scope]['gate']=new_rows[scope]
args.out.write_text(json.dumps({'revision':proof['revision'],'projection':proof['projection'],
    'siteStatusSha256':proof['checkedStatusSha256'],'priorGatesPreserved':151,'priorRoutesPreserved':8459,
    'nonemptyChapters':138,'zeroPersonReviews':15,'profileRoutes':8520,'newProfileRoutes':61,
    'scopes':list(reports.values()),'profiles':profile_sha},indent=2)+'\n')
