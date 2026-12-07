#!/usr/bin/env python3
"""Size the public product from an existing authenticated hosted Pages archive."""
import collections
import gzip
import hashlib
import json
import math
import os
import random
import re
import runpy
import statistics
import subprocess
import sys
import tarfile
import tempfile
import zipfile
from pathlib import Path

verifier=runpy.run_path('.github/scripts/consume-verified-pages-output.py')
require=verifier['require']
repo=os.environ['GITHUB_REPOSITORY']
run_id,artifact_id=47805288306,16055996441
revision='d58a7a6610ce337577ee73b234c407c84efeeb18'
read_meta=lambda suffix:verifier['read_github'](repo,suffix)
require(os.environ.get('GITHUB_ACTIONS')=='true' and os.environ.get('RUNNER_ENVIRONMENT')=='github-hosted',
        'Hosted archive audit only')
run=read_meta(f'actions/runs/{run_id}')
verifier['verify_workflow_run'](run,repo,revision)
asset=read_meta(f'actions/artifacts/{artifact_id}')
require(asset['workflow_run']['id']==run_id and asset['workflow_run']['head_sha']==revision
        and not asset['expired'] and 0<asset['size_in_bytes']<verifier['ARTIFACT_LIMIT']+1024**2,'Wrong protected archive')
require(asset['name']==f'verified-master-pages-{revision}-{run_id}-{run["run_attempt"]}','Wrong protected artifact identity')

def category(name):
    for label,prefix in (('profiles','public/data/people/pages/'),('search','public/data/people/search/'),
                         ('peopleData','public/data/people/'),('sitemaps','public/sitemaps/'),
                         ('shareImages','public/og/'),('searchCorpus','public/data/search-corpus/')):
        if name.startswith(prefix):return label
    return 'sitemaps' if name=='public/sitemap.xml' else 'otherPublic'

groups=collections.defaultdict(collections.Counter)
sizes=[]
profile_shards=[]
inventory=set()
status=None
with tempfile.TemporaryDirectory(dir=os.environ['RUNNER_TEMP']) as directory:
    path=Path(directory)/'protected.zip'
    with path.open('xb') as file:
        subprocess.run(['gh','api',f'repos/{repo}/actions/artifacts/{artifact_id}/zip'],stdout=file,check=True)
    require(path.stat().st_size==asset['size_in_bytes']
            and 'sha256:'+verifier['digest_file'](path)==asset['digest'],'Protected download digest mismatch')
    with zipfile.ZipFile(path) as z:
        require(set(z.namelist())==verifier['FILES'] and len(z.namelist())==len(verifier['FILES']),
                'Unexpected Pages artifact inventory')
        proof=json.loads(z.read('proof.json'))
        require(proof['revision']==revision and z.getinfo('website.tar.gz').file_size==proof['archiveBytes'],
                'Archive proof differs from source revision or size')
        with z.open('website.tar.gz') as tar_bytes, tarfile.open(fileobj=tar_bytes,mode='r|gz') as tar:
            for entry in tar:
                if not entry.isfile() or not entry.name.startswith('public/'):continue
                require(entry.name not in inventory and entry.size<=25*1024**2,'Incompatible public file')
                inventory.add(entry.name)
                kind=category(entry.name);row=groups[kind]
                row['files']+=1;row['bytes']+=entry.size;row['maxFileBytes']=max(row['maxFileBytes'],entry.size)
                if kind not in {'profiles','search','peopleData','sitemaps'}:continue
                resource=tar.extractfile(entry).read()
                row['gzipMeasuredIndividually']+=len(gzip.compress(resource,compresslevel=1))
                if entry.name=='public/data/people/site-status.json':
                    require(hashlib.sha256(resource).hexdigest()==proof['checkedStatusSha256'],'Public status differs from proof')
                    status=json.loads(resource)
                if kind=='profiles':
                    shard=json.loads(resource)
                    require(shard['v']==2 and shard['certification']['projection']==proof['projection'],'Mismatched profile shard')
                    profile_shards.append(entry.size)
                    for slug,html in shard['pages'].items():
                        require(isinstance(html,str) and html,'Missing rendered profile')
                        sizes.append(len(json.dumps([slug,html],ensure_ascii=False,separators=(',',':')).encode('utf-8')))
require(status and status['published'] is True and status['preview'] is False
        and status['certificate']['projection']==proof['projection'],'Expected a certified Pages product')
profiles=status['publication']['publishedPeople']
require(len(inventory)==proof['publicFiles'] and profiles==len(sizes) and status['pageShards']==len(profile_shards),
        'Profile or file inventory differs from the deployment certificate')

# Explicit scenarios hold measured payload mix, compression and existing
# non-people content fixed. More chapter links can add further payload.
fixed_file_count=len(inventory)-groups['search']['files']-groups['sitemaps']['files']
page_gzip=groups['profiles']['gzipMeasuredIndividually']
search_gzip=groups['search']['gzipMeasuredIndividually']
fixed_gzip=proof['archiveBytes']-page_gzip-search_gzip
zip_cap=1900000000
shard_limit=25*1024**2
bucket_count=1024
avg_json=statistics.mean(sizes)
envelope=(groups['profiles']['bytes']-sum(sizes))/len(profile_shards)
rng=random.Random(4832052)
def simulate(population):
    maxima=[]
    for _ in range(8):
        buckets=[envelope]*bucket_count
        for _ in range(population):
            buckets[rng.randrange(bucket_count)]+=sizes[rng.randrange(len(sizes))]
        maxima.append(int(max(buckets)))
    return [min(maxima),int(statistics.median(maxima)),max(maxima)]
scenarios=[]
for total in [25000,50000,100000,228424]:
    ratio=total/profiles
    search_files=max(1,math.ceil(groups['search']['bytes']*ratio/(6*1024**2)))+1
    urls=4099+total+75
    sitemap_files=2 if urls<=45000 else math.ceil(urls/45000)+2
    scenarios.append({'profiles':total,'estimatedPublicFiles':fixed_file_count+search_files+sitemap_files,
       'estimatedArchiveBytes':round(fixed_gzip+(page_gzip+search_gzip)*ratio),
       'meanProfileShardBytes':round(envelope+avg_json*total/bucket_count),
       'sampledMaximumShardBytesMinMedianMax':simulate(total)})
summary={'sourceCommit':revision,'workflowRun':run_id,'sourceArtifact':artifact_id,'sourceArtifactDigest':asset['digest'],
         'projection':proof['projection'],'verifiedPublicFiles':len(inventory),'archiveBytes':proof['archiveBytes'],
         'publishedProfiles':profiles,'observedPersonPageShards':len(profile_shards),
         'profileJsonBytesPerPersonMedian':int(statistics.median(sizes)),'profileJsonBytesPerPersonMean':round(avg_json),
         'observedLargestProfileBackingFile':max(profile_shards),
         'providerLimits':{'freeFiles':20000,'singleFileBytes':shard_limit},
         'repoCompressedReleaseAssetCap':zip_cap,'groups':dict(groups),'profileCountAtEstimatedRepoArchiveCap':
           round((zip_cap-fixed_gzip)*profiles/(page_gzip+search_gzip)),
         'scenarios':scenarios,'assumptions':['Fixed current non-people archive size and sampled profile size mix.',
           'Compressed estimate scales independently compressed current profile/search files; it is not a new build measurement.',
           'Projection keeps current static People landing/redirect files and excludes further chapter-link markup, redirect changes, and other source growth.',
           'The 228,424 scenario is the known canonical count from only the current extracted source subset, not an estimate of final corpus identities.']}
Path(sys.argv[1]).write_text(json.dumps(summary,indent=2)+'\n')
print(json.dumps(summary))
