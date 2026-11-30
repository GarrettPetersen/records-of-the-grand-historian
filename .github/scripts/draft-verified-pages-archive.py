#!/usr/bin/env python3
"""Save one verified Pages artifact as a draft GitHub release."""

import argparse
import json
import os
import runpy
import subprocess
import time
from pathlib import Path

ASSET_NAMES = ("website.tar.gz", "SHA256SUMS", "revision.txt", "public-file-count.txt", "proof.json")


def require(condition, message):
    if not condition:
        raise ValueError(message)


def github(repo, path, *, pages=False):
    args = ["gh", "api"]
    if pages:
        args.extend(["--paginate", "--slurp"])
    return json.loads(subprocess.check_output([*args, f"repos/{repo}/{path}"]))


def available_tag(repo, tag):
    releases = github(repo, "releases?per_page=100", pages=True)
    require(not any(release["tag_name"] == tag for page in releases for release in page),
            "An archive release already exists for this revision. Reconcile that release before retrying.")
    refs = github(repo, "git/matching-refs/tags/" + tag)
    require(not any(ref["ref"] == "refs/tags/" + tag for ref in refs),
            "An archive tag already exists for this revision. Reconcile that tag before retrying.")


def attest_draft(release, tag, revision, expected_assets):
    require(release["draft"] is True and release["prerelease"] is True
            and release["tag_name"] == tag and release["target_commitish"] == revision,
            "Draft does not identify the exact protected master revision")
    assets = release["assets"]
    require(len(assets) == len(expected_assets)
            and {asset["name"] for asset in assets} == set(expected_assets)
            and all(asset["state"] == "uploaded" for asset in assets),
            "Draft has an unexpected set of uploaded assets")
    for asset in assets:
        expected = expected_assets[asset["name"]]
        require(asset["size"] == expected["size"] and asset["digest"] == expected["digest"],
                "Uploaded bytes differ from the verified artifact: " + asset["name"])


def draft_archive(repo, revision, bundle, transfer, consumer):
    run_id = transfer["workflowRun"]
    attempt = transfer["workflowRunAttempt"]
    require(transfer["verified"] is True and transfer["revision"] == revision,
            "Expected a verified archive-transfer receipt for this revision")
    proof = json.loads((bundle / "proof.json").read_text())
    require(all(transfer.get(key) == value for key, value in proof.items())
            and (bundle / "revision.txt").read_text() == revision + "\n",
            "Verified archive bytes and transfer receipt disagree")
    paths = {name: bundle / name for name in ASSET_NAMES}
    require(set(file.name for file in bundle.iterdir()) == set(ASSET_NAMES)
            and all(file.is_file() and not file.is_symlink() for file in paths.values()),
            "Expected only regular files from the verified bundle")
    assets = {name: {"size": file.stat().st_size, "digest": "sha256:" + consumer["digest_file"](file)}
              for name, file in paths.items()}
    manifest = paths["SHA256SUMS"].read_text().splitlines()
    require(len(manifest) == len(assets) - 1 and set(manifest) ==
            {item["digest"][7:] + "  " + name for name, item in assets.items() if name != "SHA256SUMS"},
            "Verified asset bytes changed before draft upload")
    require(assets["website.tar.gz"]["size"] == proof["archiveBytes"], "Archive size changed after transfer")

    tag = "pages-archive-" + revision
    available_tag(repo, tag)
    consumer["require_same_build_attempt"](repo, revision, run_id, attempt)
    started = time.perf_counter()
    subprocess.run(["gh", "release", "create", tag, *map(str, paths.values()), "--repo", repo,
                    "--target", revision, "--draft", "--prerelease", "--latest=false",
                    "--title", "Pages deployment archive for " + revision, "--notes",
                    "Built and verified by the protected master workflow."], check=True, stdout=subprocess.DEVNULL)
    upload_seconds = time.perf_counter() - started
    release_id = int(subprocess.check_output(
        ["gh", "release", "view", tag, "--repo", repo, "--json", "databaseId", "--jq", ".databaseId"]))
    release = github(repo, "releases/" + str(release_id))
    require(release["id"] == release_id, "Unexpected draft release ID")
    attest_draft(release, tag, revision, assets)
    consumer["require_same_build_attempt"](repo, revision, run_id, attempt)
    archive = next(asset for asset in release["assets"] if asset["name"] == "website.tar.gz")
    return {"revision": revision, "sourceRun": run_id, "sourceAttempt": attempt, "actionArtifactId": transfer["artifactId"],
            "releaseId": release_id, "tag": tag, "draft": True, "archiveBytes": archive["size"],
            "archiveSha256": archive["digest"], "archiveAssetId": archive["id"], "projection": proof["projection"],
            "identityInputs": proof["identityInputs"], "uploadSeconds": upload_seconds}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--bundle", type=Path, required=True)
    parser.add_argument("--transfer", type=Path, required=True)
    args = parser.parse_args()
    require(os.environ.get("GITHUB_ACTIONS") == "true" and os.environ.get("RUNNER_ENVIRONMENT") == "github-hosted"
            and os.environ.get("GITHUB_REF") == "refs/heads/master", "Draft creation requires hosted master dispatch")
    temp = Path(os.environ["RUNNER_TEMP"]).resolve()
    require(args.bundle.resolve().is_relative_to(temp) and args.transfer.resolve().is_relative_to(temp),
            "Verified inputs must be under RUNNER_TEMP")
    consumer = runpy.run_path(str(Path(__file__).with_name("consume-verified-pages-output.py")))
    result = draft_archive(os.environ["GITHUB_REPOSITORY"], os.environ["GITHUB_SHA"], args.bundle,
                           json.loads(args.transfer.read_text()), consumer)
    print(json.dumps(result))


if __name__ == "__main__":
    main()
