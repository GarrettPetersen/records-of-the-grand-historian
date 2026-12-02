import hashlib
import json
import re
import sys
import tarfile
import xml.etree.ElementTree as ET
from pathlib import Path

bundle, baseline, baseline_sitemap, qualified, sample = map(Path, sys.argv[1:])
read = lambda p: json.loads(p.read_bytes())
digest = lambda b: hashlib.sha256(b).hexdigest()
proof = read(bundle / 'proof.json')
q = read(qualified)
assert q['dataQualified'] and q['ebookContribution']['verified'] and not q['livePublished']
assert q['scope'] == {'book': 'jinshu', 'chapter': '032'}
assert q['reviewedCases'] == 182 and q['bilingualMentionLinks'] == 826
assert q['websiteContribution']['inputs'] == proof['identityInputs']
assert digest(qualified.read_bytes()) == '67053c985858e50a00b8d83247120b601f0821c0d05b68468b3c8d391647d71c'
assert re.fullmatch(r'sha256:[0-9a-f]{64}', proof['projection'])
qualified_projection = q['websiteContribution']['projection']
assert re.fullmatch(r'sha256:[0-9a-f]{64}', qualified_projection)
# The full catalog projection includes generation timestamps. Scope equivalence
# is established below by exact input, chapter gate and profile HTML checks.
profiles = {p['slug']:p for p in q['websiteContribution']['pages']}
assert len(profiles) == 182
old_status = baseline.read_bytes()
assert digest(old_status) == '755d7c8717f60089e0eecee43504ed0c354ca0cc9c4e1fb3305200998af37c53'
old_gates = {(g['book'],g['chapter']):g for g in json.loads(old_status)['certificate']['gates']}
assert len(old_gates)==153 and ('jinshu','032') not in old_gates

def routes(data):
    result = sorted(loc.text for loc in ET.fromstring(data).findall('.//{*}loc')
      if loc.text and re.fullmatch(r'https://24histories\.com/people/[a-z0-9-]+\.html',loc.text))
    assert len(result) == len(set(result))
    return result
old_routes = routes(baseline_sitemap.read_bytes())
assert len(old_routes) == 8520
assert digest(json.dumps(old_routes,separators=(',',':')).encode()) == 'ea5f48f693427ec0eeecaa1f1ffa910c0eb5bc9a2cf6963c3a8702704b763b34'

sample.mkdir(mode=0o700)
status_bytes = sitemap = chapter = None
seen = {}
with tarfile.open(bundle / 'website.tar.gz','r|gz') as archive:
    for member in archive:
        if member.name == 'public/data/people/site-status.json':
            status_bytes = archive.extractfile(member).read()
        elif member.name == 'public/sitemap.xml':
            sitemap = archive.extractfile(member).read()
        elif member.name == 'public/jinshu/032.html':
            chapter = archive.extractfile(member).read()
        elif re.fullmatch(r'public/data/people/pages/\d{4}\.json', member.name):
            shard=json.load(archive.extractfile(member))
            for slug in shard['pages'].keys() & profiles.keys():
                assert slug not in seen
                assert shard['certification'] == {'projection':proof['projection'], 'inputs':proof['identityInputs']}
                raw=shard['pages'][slug].encode('utf-8')
                assert profiles[slug]['htmlSha256']=='sha256:'+digest(raw)
                seen[slug]=digest(raw)
                (sample/(slug+'.html')).write_bytes(raw)
assert set(seen)==set(profiles)
assert status_bytes and sitemap and chapter
assert digest(status_bytes)==proof['checkedStatusSha256']
status=json.loads(status_bytes)
assert status['certificate']['inputs']==proof['identityInputs']
assert status['certificate']['projection']==proof['projection']
gates={(g['book'],g['chapter']):g for g in status['certificate']['gates']}
assert len(gates)==154 and all(gates.get(k)==v for k,v in old_gates.items())
assert q['qualifiedGateEvidence']==[gates[('jinshu','032')]]
new_routes=routes(sitemap)
scoped_routes={'https://24histories.com/people/'+slug+'.html' for slug in profiles}
assert set(new_routes)==set(old_routes)|scoped_routes
p=status['publication']
assert (p['publishedNonemptyChapters'],p['zeroPersonReviews'],p['publishedPeople'])==(139,15,len(new_routes))
(sample/'chapter.html').write_bytes(chapter)
(sample/'site-status.json').write_bytes(status_bytes)
# Only after the exact archived scope matches do we use its native build
# projection in the focused link verifier. The original proof stays sealed.
q['websiteContribution']['projection'] = proof['projection']
(sample/'archive-bound-qualification.json').write_text(json.dumps(q, ensure_ascii=False) + '\n', encoding='utf-8')
print(json.dumps({'revision':proof['revision'],'projection':proof['projection'],
 'siteStatusSha256':proof['checkedStatusSha256'],'priorGatesPreserved':153,'nonemptyChapters':139,
 'zeroPersonReviews':15,'profileRoutes':len(new_routes),'priorRoutesPreserved':len(old_routes),
 'routeSetSha256':digest(json.dumps(new_routes,separators=(',',':')).encode()),
 'originalQualificationSha256':'67053c985858e50a00b8d83247120b601f0821c0d05b68468b3c8d391647d71c','qualificationProjection':qualified_projection,'gate':gates[('jinshu','032')],'chapterHtmlSha256':digest(chapter),'profileHtmlSha256':seen},indent=2))
