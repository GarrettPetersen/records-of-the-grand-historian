"""Check an archive producer's Git evidence against an exact protected master push."""

import re
from datetime import datetime


WORKFLOW = ".github/workflows/master-build-gate.yml"
GIT_SHA = re.compile(r"[0-9a-f]{40}")
BYTE_SHA = re.compile(r"sha256:[0-9a-f]{64}")


def require(ok, message):
    if not ok:
        raise ValueError(message)


def timestamp(value):
    return datetime.fromisoformat(value.replace("Z", "+00:00"))


def verify_pr_archive_tree(*, repo, master, pull, producer_run, producer_jobs, provenance,
                           checked_commit, accepted_commit, workflow_inputs_unchanged):
    """Validate provenance, tree, merge ordering, and producer steps.

    Call with authenticated GitHub API data, a separately verified archive
    provenance record, and a trusted protected-master workflow-policy check.
    Archive contents, chapter evidence, and live continuity remain independent
    release checks.
    """
    revision, head, base, checkout = (
        accepted_commit["sha"], provenance["head"], provenance["base"], provenance["checkout"]
    )
    require(all(GIT_SHA.fullmatch(value) for value in (revision, head, base, checkout)),
            "Git commit evidence is malformed")
    require(workflow_inputs_unchanged is True, "Producer workflow or trusted tooling changed")
    require(master["name"] == "master" and master["protected"] is True
            and master["commit"]["sha"] == revision, "The candidate is no longer protected master")
    require(pull["merged"] is True and pull["draft"] is False and pull["merge_commit_sha"] == revision
            and pull["number"] == provenance["pullRequest"]
            and pull["base"]["ref"] == "master" and pull["base"]["repo"]["full_name"] == repo
            and pull["base"]["sha"] == base
            and pull["head"]["repo"]["full_name"] == repo and pull["head"]["sha"] == head,
            "PR does not authenticate this exact master merge")
    require(provenance["repository"] == repo and provenance["releaseAuthorized"] is False,
            "Unexpected archive provenance")
    require(checked_commit["sha"] == checkout
            and [p["sha"] for p in checked_commit["parents"]] == [base, head]
            and [p["sha"] for p in accepted_commit["parents"]] == [base, head],
            "Synthetic and master commit parents disagree")
    tree = accepted_commit["tree"]["sha"]
    require(GIT_SHA.fullmatch(tree) and checked_commit["tree"]["sha"] == tree
            and provenance["tree"] == tree, "Archive checked tree differs from protected master")
    require(producer_run["id"] == provenance["run"] and producer_run["run_attempt"] == provenance["attempt"]
            and type(provenance["attempt"]) is int and provenance["attempt"] > 0
            and producer_run["path"] == WORKFLOW and producer_run["event"] == "pull_request"
            and producer_run["head_sha"] == head and producer_run["head_branch"] == pull["head"]["ref"]
            and producer_run["repository"]["full_name"] == repo
            and producer_run["head_repository"]["full_name"] == repo
            and producer_run["status"] == "completed" and producer_run["conclusion"] == "success",
            "Producer is not the exact successful protected PR attempt")
    require(type(provenance["run"]) is int and provenance["run"] > 0
            and producer_jobs["total_count"] == len(producer_jobs["jobs"]),
            "Incomplete protected producer job evidence")
    matching = [job for job in producer_jobs["jobs"] if job["name"] == "master-build"]
    require(len(matching) == 1 and matching[0]["run_id"] == provenance["run"]
            and matching[0]["run_attempt"] == provenance["attempt"]
            and matching[0]["conclusion"] == "success", "Expected one successful native producer job")
    producer = matching[0]
    require(timestamp(producer["completed_at"]) <= timestamp(pull["merged_at"]),
            "Protected producer job completed after the merge")
    names = ["Build and validate the full site", "Render and seal a PR-origin archive",
             "Upload the isolated PR website archive", "Upload the isolated PR provenance"]
    for name in names:
        steps = [step for step in producer["steps"] if step["name"] == name]
        require(len(steps) == 1 and steps[0]["conclusion"] == "success",
                "Missing verified native producer step: " + name)
    for field in ("dependencyManifest", "producerLockfile", "bundleManifestSha256", "websiteProofSha256"):
        require(BYTE_SHA.fullmatch(provenance[field]), "Missing archive byte seal: " + field)
    return {"kind": "verified-protected-pr-tree-parity", "master": revision, "tree": tree,
            "producerRun": provenance["run"], "producerAttempt": provenance["attempt"],
            "archiveContentsVerified": False, "chapterContinuityVerified": False, "releaseAuthorized": False}
