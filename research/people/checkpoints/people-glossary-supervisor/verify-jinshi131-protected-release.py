import argparse
import concurrent.futures
import hashlib
import io
import json
import re
import subprocess
import tempfile
import zipfile
from pathlib import Path

REPO = "repos/GarrettPetersen/records-of-the-grand-historian"
NEW_SCOPE = ("jinshi", "131")
REBOUND_SCOPES = {("jiuwudaishi", "050"), ("jiuwudaishi", "060")}
BASELINE_SHA256 = "1047dbee18dcfcf0b28af7a8bdeb63d184cbde7fa5e7df8f59d6fc43c4285f93"


def request_status():
    return json.loads(subprocess.check_output([
        "curl", "-fsS", "--max-time", "20", "https://24histories.com/data/people/site-status.json"
    ]))


def github_json(fragment):
    return json.loads(subprocess.check_output(["gh", "api", REPO + "/" + fragment]))


def scope(row):
    return row["book"], row["chapter"]


def gates_by_scope(status):
    gates = status["certificate"]["gates"]
    indexed = {scope(gate): gate for gate in gates}
    assert len(indexed) == len(gates) == status["publication"]["qualifiedChapters"]
    return indexed


def assert_continuity(before, after):
    old = gates_by_scope(before)
    new = gates_by_scope(after)
    assert NEW_SCOPE not in old and set(new) == set(old) | {NEW_SCOPE}
    assert new[NEW_SCOPE]["personCount"] > 0
    for key, prior in old.items():
        if key in REBOUND_SCOPES:
            now = new[key]
            assert set(now) == set(prior)
            assert {field for field in prior if prior[field] != now[field]} == {"identityReview"}
        else:
            assert prior == new[key], f"Unexpected live gate change: {key}"
    assert after["publication"]["publishedNonemptyChapters"] == before["publication"]["publishedNonemptyChapters"] + 1
    assert after["publication"]["zeroPersonReviews"] == before["publication"]["zeroPersonReviews"]
    return new


def verify_receipt(archive, key, gate, projection, revision):
    entry = "-".join(key) + "/qualification-and-contribution.json"
    data = archive[entry]
    receipt = json.loads(data)
    assert scope(receipt["scope"]) == key
    assert receipt["qualifiedGateEvidence"] == [gate]
    assert receipt["websiteContribution"]["projection"] == projection and receipt["ebookContribution"]["verified"]
    with tempfile.TemporaryDirectory(prefix="people-live-jinshi131-") as directory:
        path = Path(directory) / "qualification-and-contribution.json"
        path.write_bytes(data)
        result = json.loads(subprocess.check_output([
            "node", "scripts/verify-live-people-chapter-release.mjs",
            "--revision", revision, "--receipt", str(path),
        ]))
    assert result["verified"] and result["profilesWithExactHtml"] == receipt["people"]
    return {"scope": "/".join(key), "receiptSha256": hashlib.sha256(data).hexdigest(), "verification": result}


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--run", type=int, required=True)
    parser.add_argument("--revision", required=True)
    args = parser.parse_args()
    assert re.fullmatch(r"[a-f0-9]{40}", args.revision)
    baseline_data = Path(__file__).with_name("before-jinshi131-live-continuity.json").read_bytes()
    assert hashlib.sha256(baseline_data).hexdigest() == BASELINE_SHA256
    baseline = json.loads(baseline_data)
    run = github_json(f"actions/runs/{args.run}")
    assert (run["head_sha"], run["event"], run["head_branch"]) == (args.revision, "push", "master")
    live = request_status()
    projection = live["certificate"]["projection"]
    if run["status"] == "completed":
        assert run["conclusion"] == "success"
    if run["status"] != "completed" or NEW_SCOPE not in gates_by_scope(live):
        print(json.dumps({"verified": False, "runStatus": run["status"], "projection": projection}))
        return
    assert live["published"] and not live["preview"]
    targets = REBOUND_SCOPES | {NEW_SCOPE}
    live_gates = assert_continuity(baseline, live)
    artifacts = github_json(f"actions/runs/{args.run}/artifacts")["artifacts"]
    choices = [a for a in artifacts if a["name"] == "changed-people-chapter-contributions" and not a["expired"]]
    assert len(choices) == 1 and choices[0]["size_in_bytes"] < 8 * 1024 * 1024
    artifact = choices[0]
    assert artifact["workflow_run"]["id"] == args.run and artifact["workflow_run"]["head_sha"] == args.revision
    contents = subprocess.check_output(["gh", "api", REPO + f"/actions/artifacts/{artifact['id']}/zip"])
    assert artifact["digest"] == "sha256:" + hashlib.sha256(contents).hexdigest()
    with zipfile.ZipFile(io.BytesIO(contents)) as zipped:
        entries = [name for name in zipped.namelist() if name.endswith("/qualification-and-contribution.json")]
        assert set(entries) == {"-".join(key) + "/qualification-and-contribution.json" for key in targets}
        archive = {name: zipped.read(name) for name in entries}
    with concurrent.futures.ThreadPoolExecutor(max_workers=2) as pool:
        results = list(pool.map(lambda key: verify_receipt(archive, key, live_gates[key], projection, args.revision), sorted(targets)))
    assert request_status()["certificate"]["projection"] == projection
    print(json.dumps({
        "verified": True, "run": args.run, "artifact": artifact["id"], "artifactDigest": artifact["digest"],
        "unchangedGates": len(gates_by_scope(baseline)) - len(REBOUND_SCOPES),
        "reboundGates": sorted("/".join(key) for key in REBOUND_SCOPES),
        "projection": projection, "scopes": results,
    }, indent=2))


if __name__ == "__main__":
    main()
