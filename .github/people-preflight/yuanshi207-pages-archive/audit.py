import hashlib
import json
import re
import sys
import tarfile
import xml.etree.ElementTree as ET
from pathlib import Path

bundle, baseline, fixture, expected_gate, dest = map(Path, sys.argv[1:])
scope = ('yuanshi', '207')
proof = json.loads((bundle / 'proof.json').read_bytes())
fixture = json.loads(fixture.read_bytes())
expected_gate = json.loads(expected_gate.read_bytes())
digest = lambda data: hashlib.sha256(data).hexdigest()

old_status = baseline.read_bytes()
assert digest(old_status) == '350111bd4357bb9ea7d136c9bc231ef23209ba7cb813e708b71cba9d16085500'
old_status = json.loads(old_status)
old_gates = {(row['book'], row['chapter']): row for row in old_status['certificate']['gates']}
assert len(old_gates) == 153

expected_routes = {row['href'].rsplit('/', 1)[1][:-5] for row in fixture['rows']}
assert len(expected_routes) == 15
control_suffixes = {'52t0za2f', '90012s81'}
dest.mkdir(mode=0o700)
selected_pages = {}
status_bytes = sitemap = chapter = None
with tarfile.open(bundle / 'website.tar.gz', 'r|gz') as archive:
    for member in archive:
        if member.name == 'public/data/people/site-status.json':
            status_bytes = archive.extractfile(member).read()
        elif member.name == 'public/sitemap.xml':
            sitemap = archive.extractfile(member).read()
        elif member.name == 'public/yuanshi/207.html':
            chapter = archive.extractfile(member).read()
        elif re.fullmatch(r'public/data/people/pages/\d{4}\.json', member.name):
            shard = json.load(archive.extractfile(member))
            for slug, html in shard['pages'].items():
                if slug not in expected_routes and slug.rsplit('-', 1)[-1] not in control_suffixes:
                    continue
                assert slug not in selected_pages
                assert shard['certification']['projection'] == proof['projection']
                assert shard['certification']['inputs'] == proof['identityInputs']
                assert re.fullmatch(r'[a-z0-9-]+', slug)
                selected_pages[slug] = digest(html.encode('utf-8'))
                (dest / (slug + '.html')).write_text(html, encoding='utf-8')

assert len(selected_pages) == 17 and expected_routes <= selected_pages.keys()
assert status_bytes and sitemap and chapter
assert digest(status_bytes) == proof['checkedStatusSha256']
status = json.loads(status_bytes)
assert status['certificate']['projection'] == proof['projection']
assert status['certificate']['inputs'] == proof['identityInputs']
new_gates = {(row['book'], row['chapter']): row for row in status['certificate']['gates']}
assert new_gates.keys() == old_gates.keys()
assert all(new_gates[key] == row for key, row in old_gates.items() if key != scope)
assert new_gates[scope] == expected_gate and new_gates[scope] != old_gates[scope]
publication = status['publication']
assert (publication['publishedNonemptyChapters'], publication['zeroPersonReviews'], publication['publishedPeople']) == (138, 15, 8520)
routes = sorted(loc.text for loc in ET.fromstring(sitemap).findall('.//{*}loc')
                if loc.text and loc.text.startswith('https://24histories.com/people/') and loc.text.endswith('.html'))
assert len(routes) == len(set(routes)) == 8520
assert digest(json.dumps(routes, separators=(',', ':')).encode()) == 'ea5f48f693427ec0eeecaa1f1ffa910c0eb5bc9a2cf6963c3a8702704b763b34'
(dest / 'chapter.html').write_bytes(chapter)
print(json.dumps({'revision': proof['revision'], 'projection': proof['projection'],
                  'siteStatusSha256': proof['checkedStatusSha256'], 'priorGatesPreserved': 152,
                  'nonemptyChapters': 138, 'zeroPersonReviews': 15, 'profileRoutes': len(routes),
                  'gate': new_gates[scope], 'chapterHtmlSha256': digest(chapter),
                  'profileHtmlSha256': selected_pages}, indent=2))
