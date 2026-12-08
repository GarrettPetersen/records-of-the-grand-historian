#!/usr/bin/env python3
"""Establish the exact protected PR tree for a potential Pages artifact replay."""

import argparse
import json
import re
import subprocess

WORKFLOW = ".github/workflows/master-build-gate.yml"
CHAPTER_DATA = re.compile(r"data/(?:people/(?:extractions|date-audits|editorial-decisions|identity-reviews)/)?[a-z0-9_-]+/\d{3}\.json")
RESOLUTION_DATA = re.compile(r"data/people/resolutions/[a-z0-9_.-]+\.json")
RESOLUTION_RECEIPT = re.compile(r"research/people/checkpoints/[a-z0-9_-]+-retired-resolution-rows\.json")
CURATION_DATA = "data/people/curation/overrides.json"
CHRONOLOGY_STEPS = {
    "Check changed people chronology approvals and legacy identity dependencies",
    "Check changed people chronology, identity, and publication references",
}


def release_data_file(name):
    return (name == CURATION_DATA or any(pattern.fullmatch(name)
            for pattern in (CHAPTER_DATA, RESOLUTION_DATA, RESOLUTION_RECEIPT)))
REQUIRED_STEPS = {
    "Run actions/checkout@v4",
    "Build and validate the full site",
    "Verify changed people chapters using the protected build",
    "Preserve changed chapter website and private KDP receipts",
}


def require(condition, reason):
    if not condition:
        raise ValueError(reason)


def exact_sha(value):
    return isinstance(value, str) and re.fullmatch(r"[0-9a-f]{40}", value) is not None


def protected_checkout(log, pull):
    lines = log.splitlines()
    checkout = [lines[i + 1].split()[-1] for i, line in enumerate(lines[:-1])
                if line.endswith("[command]/usr/bin/git log -1 --format=%H") and lines[i + 1].split()]
    require(len(checkout) == 1 and exact_sha(checkout[0]), "One exact Git checkout receipt is required")
    expected_ref = f"origin +{checkout[0]}:refs/remotes/pull/{pull}/merge"
    require(sum(line.endswith(expected_ref) for line in lines) == 1,
            "Protected checkout did not fetch the stated synthetic PR merge")
    return checkout[0]


def check_published_master(master, revision):
    require(master["protected"] is True and master["commit"]["sha"] == revision,
            "Target must be the current protected master revision")


def check_pull_and_run(repo, revision, pull, run, workflow):
    base, head = pull["base"], pull["head"]
    require(pull["merged"] is True and pull["merge_commit_sha"] == revision and base["ref"] == "master"
            and base["repo"]["full_name"] == head["repo"]["full_name"] == repo,
            "Expected a merged in-repository PR targeting the exact master revision")
    require(run["event"] == "pull_request" and run["status"] == "completed" and run["conclusion"] == "success"
            and run["path"] == workflow["path"] == WORKFLOW and run["workflow_id"] == workflow["id"]
            and workflow["state"] == "active" and run["head_sha"] == head["sha"]
            and run["repository"]["full_name"] == run["head_repository"]["full_name"] == repo,
            "Expected the successful in-repository protected workflow for this exact PR head")
    require(type(run["run_attempt"]) is int and run["run_attempt"] > 0, "Invalid workflow attempt")


def assess_reuse(repo, revision, pull_number, run_id, github, job_log):
    require(exact_sha(revision), "Exact master revision is required")
    master_path = "branches/master"
    check_published_master(github(master_path), revision)
    pull = github(f"pulls/{pull_number}")
    workflow = github("actions/workflows/master-build-gate.yml")
    run_path = f"actions/runs/{run_id}"
    run = github(run_path)
    require(run["id"] == run_id and pull["number"] == pull_number, "Unexpected pull or run identity")
    check_pull_and_run(repo, revision, pull, run, workflow)

    files = github(f"pulls/{pull_number}/files?per_page=100", pages=True)
    require(0 < len(files) == pull["changed_files"] and all(
        row["status"] in {"added", "modified"} and release_data_file(row["filename"]) for row in files),
        "Replay preview requires the complete changed-file list for a chapter-data-only PR")
    attempt = run["run_attempt"]
    jobs = github(f"{run_path}/attempts/{attempt}/jobs?per_page=100")
    checked = [job for job in jobs["jobs"] if job["name"] == "master-build"]
    require(jobs["total_count"] == len(jobs["jobs"]) and len(checked) == 1, "One protected build job is required")
    job = checked[0]
    require(job["status"] == "completed" and job["conclusion"] == "success" and job["head_sha"] == run["head_sha"],
            "Protected build job did not succeed on this run head")
    successful = {step["name"] for step in job["steps"] if step["status"] == "completed" and step["conclusion"] == "success"}
    require(REQUIRED_STEPS <= successful and CHRONOLOGY_STEPS & successful,
            "Protected chapter, chronology or website evidence is missing")

    checkout = protected_checkout(job_log(job["id"]), pull_number)
    built = github(f"git/commits/{checkout}")
    merged = github(f"git/commits/{revision}")
    parents = [pull["base"]["sha"], pull["head"]["sha"]]
    require(built["sha"] == checkout and merged["sha"] == revision
            and [row["sha"] for row in built["parents"]] == [row["sha"] for row in merged["parents"]] == parents
            and built["tree"]["sha"] == merged["tree"]["sha"] and exact_sha(merged["tree"]["sha"]),
            "Protected checkout and master do not bind to the same tree and parents")
    workflow_blobs = [github(f"contents/{WORKFLOW}?ref={commit}") for commit in (parents[0], checkout, revision)]
    workflow_sha = workflow_blobs[0]["sha"]
    require(exact_sha(workflow_sha) and all(row["type"] == "file" and row["path"] == WORKFLOW
            and row["sha"] == workflow_sha for row in workflow_blobs),
            "Protected workflow bytes differ from the immediately prior master")
    final_run = github(run_path)
    check_pull_and_run(repo, revision, pull, final_run, workflow)
    require(final_run["id"] == run_id and final_run["run_attempt"] == attempt, "Build attempt changed during verification")
    check_published_master(github(master_path), revision)
    return {"repository": repo, "revision": revision, "pull": pull_number, "run": run_id, "attempt": attempt,
            "job": job["id"], "checkout": checkout, "tree": merged["tree"]["sha"], "chapterFiles": len(files),
            "workflowBlob": workflow_sha, "base": parents[0], "head": parents[1],
            "protectedSourceTreeVerified": True, "productionArchiveVerified": False}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--repo", required=True)
    parser.add_argument("--revision", required=True)
    parser.add_argument("--pull", required=True, type=int)
    parser.add_argument("--run", required=True, type=int)
    args = parser.parse_args()
    require(re.fullmatch(r"[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+", args.repo) and args.pull > 0 and args.run > 0,
            "Expected an owner/repository and positive PR and run IDs")

    def get(path, *, pages=False):
        options = ["--paginate", "--slurp"] if pages else []
        data = json.loads(subprocess.check_output(["gh", "api", *options, f"repos/{args.repo}/{path}"]))
        return [row for page in data for row in page] if pages else data

    def logs(job):
        return subprocess.check_output(["gh", "api", f"repos/{args.repo}/actions/jobs/{job}/logs"], encoding="utf-8")

    print(json.dumps(assess_reuse(args.repo, args.revision, args.pull, args.run, get, logs)))


if __name__ == "__main__":
    main()
