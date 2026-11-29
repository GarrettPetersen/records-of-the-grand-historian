import hashlib
import itertools
import json
import os
from pathlib import Path
import re
import subprocess
import zipfile

ROOT = Path(os.environ["RUNNER_TEMP"])
REPO = os.environ["GITHUB_REPOSITORY"]
SOURCE = "696196ebba359f81be5ad26bf16860674b8b6a19"
SCOPE = re.compile(r"^[a-z0-9_-]+/[0-9]{3}$")
ARCHIVES = {
    15331067838: (46313680821, "98be4d94090225b4e7f3cb6e1432ce40ecf698225e193350f0315ebdced63eb8"),
    15332015806: (46314680445, "7f7e7d1e55213efb03e0ee8361a6acca72adaa62ed70b7361ae57ffb9a9c1fc8"),
    15331123880: (46315686266, "47b2ba447db073f059153b2eb07c45e9809e09da729aa72a296cc3be6ce2f6bb"),
}


def read_api(path):
    return json.loads(subprocess.check_output(["gh", "api", f"repos/{REPO}/{path}"]))


def load_plans():
    cohort = {}
    seals = set()
    for asset_id, (run_id, digest) in ARCHIVES.items():
        endpoint = "actions/artifacts/" + str(asset_id)
        meta = read_api(endpoint)
        assert meta["digest"] == "sha256:" + digest
        assert meta["workflow_run"]["id"] == run_id and not meta["expired"]
        assert 0 < meta["size_in_bytes"] < 24 * 1024 * 1024
        zipped = ROOT / f"identity-review-plans-{asset_id}.zip"
        with zipped.open("xb") as sink:
            subprocess.run(["gh", "api", f"repos/{REPO}/{endpoint}/zip"], stdout=sink, check=True)
        assert zipped.stat().st_size == meta["size_in_bytes"]
        with zipped.open("rb") as blob:
            assert hashlib.file_digest(blob, "sha256").hexdigest() == digest
        with zipfile.ZipFile(zipped) as bundle:
            read = lambda filename: json.loads(bundle.read(filename))
            assert read("input-pins.json")["source"] == SOURCE
            restored = read("registry-receipt.json")
            assert restored["revision"] == SOURCE and restored["reused"] is True
            seals.add(restored["identityInputs"])
            for row in read("results.json"):
                if not row["prepared"]:
                    continue
                scope = row["scope"]
                assert SCOPE.fullmatch(scope) and scope not in cohort
                root = "packets/" + scope.replace("/", "-")
                plan = read(root + "/plan.json")
                assert plan["fingerprint"] == row["planFingerprint"] and plan["grantsNewMerges"] is False
                assert scope == plan["scope"]["book"] + "/" + plan["scope"]["chapter"]
                cases = plan["cases"]
                assert len(cases) == row["cases"]
                members = {value for case in cases for value in case["canonicalMembership"]["protectedLocalPeople"]}
                anchors = {case["canonicalMembership"]["anchorLocalId"] for case in cases}
                canonical = {case["canonicalPersonId"] for case in cases}
                lookup = {candidate["id"] for case in cases for candidate in case["candidateDossiers"]}
                member_scopes = {"/".join(value.split(":")[:2]) for value in members} - {scope}
                assert all(SCOPE.fullmatch(value) for value in member_scopes)
                cohort[scope] = {
                    "cases": len(cases), "parts": row["parts"], "jobId": row["jobId"],
                    "canonical": canonical, "anchors": anchors, "lookup": lookup, "memberScopes": member_scopes,
                }
        zipped.unlink()
    assert len(seals) == 1 and len(cohort) == 17 and sum(row["cases"] for row in cohort.values()) == 1953
    return cohort, next(iter(seals))


cohort, seal = load_plans()
relations = []
by_pair = {}
for left, right in itertools.combinations(sorted(cohort), 2):
    a, b = cohort[left], cohort[right]
    link = {
        "left": left, "right": right, "sharedCanonical": len(a["canonical"] & b["canonical"]),
        "sharedAnchors": len(a["anchors"] & b["anchors"]), "sharedLookupHeaders": len(a["lookup"] & b["lookup"]),
        "crossChapterSource": right in a["memberScopes"] or left in b["memberScopes"],
    }
    by_pair[(left, right)] = link
    if link["sharedCanonical"] or link["crossChapterSource"]:
        relations.append(link)


def scores(group):
    checks = [by_pair[pair] for pair in itertools.combinations(sorted(group), 2)]
    return (sum(row["crossChapterSource"] for row in checks),
            sum(row["sharedCanonical"] for row in checks),
            sum(cohort[scope]["cases"] for scope in group))


first = min((group for group in itertools.combinations(sorted(cohort), 4) if "beishi/087" in group), key=scores)
score = scores(first)
assert len(first) == 4
report = {
    "source": SOURCE, "registrySeal": seal, "chapters": len(cohort), "caseCount": 1953,
    "artifactIds": sorted(ARCHIVES), "qualifyingPairsCompared": len(by_pair),
    "pairsWithSharedCanonical": sum(row["sharedCanonical"] > 0 for row in by_pair.values()),
    "pairsWithCrossChapterSource": sum(row["crossChapterSource"] for row in by_pair.values()),
    "pairsWithSharedLookupHeaders": sum(row["sharedLookupHeaders"] > 0 for row in by_pair.values()),
    "largestSharedCanonicalCount": max(row["sharedCanonical"] for row in by_pair.values()),
    "selectedFirstFour": [{"scope": scope, "cases": cohort[scope]["cases"], "owner": cohort[scope]["jobId"]} for scope in first],
    "firstFourScores": {"crossChapterSourcePairs": score[0], "sharedCanonicalPairCount": score[1], "cases": score[2]},
    "detectedSourceDependenciesOrCommonCanonical": relations,
    "claimsChanged": False,
    "scopeLimit": "Measures overlap among fixed native review plans only. Review decisions require real independent evidence. Content patches, changed anchors and any actual global membership edits require native revalidation before publication.",
}
(ROOT / "retained-review-cohort-overlap.json").write_text(json.dumps(report, indent=2) + "\n")
print(json.dumps({key:report[key] for key in ("chapters","caseCount","pairsWithSharedCanonical","pairsWithCrossChapterSource","largestSharedCanonicalCount","selectedFirstFour","firstFourScores")}))
