import hashlib
import json
import re
import sys
import tarfile
import xml.etree.ElementTree as ET
from pathlib import Path

bundle, baseline, baseline_sitemap, qualified, product, sample = map(Path, sys.argv[1:])
read = lambda p: json.loads(p.read_bytes())
digest = lambda b: hashlib.sha256(b).hexdigest()
proof = read(bundle / 'proof.json')
q = read(qualified)
assert q['dataQualified'] and q['ebookContribution']['verified'] and not q['livePublished']
assert q['scope'] == {'book': 'jinshu', 'chapter': '056'}
assert q['reviewedCases'] == 154 and q['bilingualMentionLinks'] == 598
p = read(product)
assert digest(qualified.read_bytes()) == '8f5b9b7d4bf4911c3de49e9eafc3fae746c8778c42bec287e9418b167cbccbd9'
assert digest(product.read_bytes()) == '2903d32f5fbc8e229a82cb1d0dab1e4cce98dec53f7485b3a19494a47085781a'
assert p['scope'] == q['scope'] and p['dataQualified'] and not p['livePublished']
assert p['revision'] == '732a9b81d8bc17526008bdf2ad1c00dfea88cd28'
assert p['restoredLinks'] == 26 and p['finalOccurrenceChecks'] == 3 and p['xiJianCorrected']
assert q['identityInputs'] == proof['identityInputs']
assert p['kdp'] == q['ebookContribution']
assert re.fullmatch(r'sha256:[0-9a-f]{64}', proof['projection'])
qualified_projection = p['website']['projection']
assert re.fullmatch(r'sha256:[0-9a-f]{64}', qualified_projection)
# Compare exact profile bytes and chapter gate across the independent builds.
profiles = {entry['slug']:entry for entry in p['website']['profileEvidence']}
assert len(profiles) == 154
assert {(row['id'], row['slug']) for row in q['personTargets']} == {(row['id'], row['slug']) for row in profiles.values()}
old_status = baseline.read_bytes()
assert digest(old_status) == '438e2390840a6c86e33bb13a6118cf730c6ba7003d5a4c79b541a91204c5b65d'
old_gates = {(g['book'],g['chapter']):g for g in json.loads(old_status)['certificate']['gates']}
assert len(old_gates)==154 and ('jinshu','056') not in old_gates

def routes(data):
    result = sorted(loc.text for loc in ET.fromstring(data).findall('.//{*}loc')
      if loc.text and re.fullmatch(r'https://24histories\.com/people/[a-z0-9-]+\.html',loc.text))
    assert len(result) == len(set(result))
    return result
old_routes = routes(baseline_sitemap.read_bytes())
assert len(old_routes) == 8699
assert digest(json.dumps(old_routes,separators=(',',':')).encode()) == '5e0ffd9676dcacb8658a7b4653010df643266953d5b578b4e87ee4072b77d9fa'

sample.mkdir(mode=0o700)
status_bytes = sitemap = chapter = None
seen = {}
with tarfile.open(bundle / 'website.tar.gz','r|gz') as archive:
    for member in archive:
        if member.name == 'public/data/people/site-status.json':
            status_bytes = archive.extractfile(member).read()
        elif member.name == 'public/sitemap.xml':
            sitemap = archive.extractfile(member).read()
        elif member.name == 'public/jinshu/056.html':
            chapter = archive.extractfile(member).read()
        elif re.fullmatch(r'public/data/people/pages/\d{4}\.json', member.name):
            shard=json.load(archive.extractfile(member))
            for slug in shard['pages'].keys() & profiles.keys():
                assert slug not in seen
                assert shard['certification'] == {'projection':proof['projection'], 'inputs':proof['identityInputs']}
                raw=shard['pages'][slug].encode('utf-8')
                assert profiles[slug]['sha256']==digest(raw), slug
                seen[slug]=digest(raw)
                (sample/(slug+'.html')).write_bytes(raw)
assert set(seen)==set(profiles)
assert status_bytes and sitemap and chapter
assert digest(status_bytes)==proof['checkedStatusSha256']
status=json.loads(status_bytes)
assert status['certificate']['inputs']==proof['identityInputs']
assert status['certificate']['projection']==proof['projection']
gates={(g['book'],g['chapter']):g for g in status['certificate']['gates']}
assert len(gates)==155 and all(gates.get(k)==v for k,v in old_gates.items())
assert q['qualifiedGateEvidence']==[gates[('jinshu','056')]] and p['website']['gate'] == gates[('jinshu','056')]
new_routes=routes(sitemap)
scoped_routes={'https://24histories.com/people/'+slug+'.html' for slug in profiles}
assert set(new_routes)==set(old_routes)|scoped_routes
p=status['publication']
assert (p['publishedNonemptyChapters'],p['zeroPersonReviews'],p['publishedPeople'])==(140,15,len(new_routes))
(sample/'chapter.html').write_bytes(chapter)
(sample/'site-status.json').write_bytes(status_bytes)
print(json.dumps({'revision':proof['revision'],'projection':proof['projection'],
 'siteStatusSha256':proof['checkedStatusSha256'],'priorGatesPreserved':154,'nonemptyChapters':140,
 'zeroPersonReviews':15,'profileRoutes':len(new_routes),'priorRoutesPreserved':len(old_routes),
 'routeSetSha256':digest(json.dumps(new_routes,separators=(',',':')).encode()),
 'builtProductProofSha256':'2903d32f5fbc8e229a82cb1d0dab1e4cce98dec53f7485b3a19494a47085781a','originalQualificationSha256':'8f5b9b7d4bf4911c3de49e9eafc3fae746c8778c42bec287e9418b167cbccbd9','qualificationProjection':qualified_projection,'gate':gates[('jinshu','056')],'chapterHtmlSha256':digest(chapter),'profileHtmlSha256':seen},indent=2))
