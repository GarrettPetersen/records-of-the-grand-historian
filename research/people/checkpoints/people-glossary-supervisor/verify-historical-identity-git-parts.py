#!/usr/bin/env python3
"""Locate and verify retained identity-review parts in exact GitHub revisions."""

import argparse
import hashlib
import json
import re
import subprocess
from pathlib import PurePosixPath
from urllib.parse import quote

MAX_FILE_BYTES = 8 * 1024 * 1024


def require(condition, message):
    if not condition:
        raise ValueError(message)


def git_file(repository, revision, path):
    route = f"repos/{repository}/contents/{quote(path, safe='/')}?ref={revision}"
    command = ["gh", "api", "-H", "Accept: application/vnd.github.raw+json", route]
    with subprocess.Popen(command, stdout=subprocess.PIPE) as process:
        raw = process.stdout.read(MAX_FILE_BYTES + 1)
        if len(raw) > MAX_FILE_BYTES:
            process.kill()
        require(process.wait() == 0 and 0 < len(raw) <= MAX_FILE_BYTES,
                f"Unable to read a bounded file at {revision}:{path}")
    return raw


def verify(repository, scope, proof_revision, transport_revision, report_revision, directory):
    book, chapter = scope.split("/")
    source_scope = {"book": book, "chapter": chapter}
    proof_path = f"data/people/identity-reviews/{scope}.json"
    proof = json.loads(git_file(repository, proof_revision, proof_path))
    require(proof["kind"] == "chapter-identity-review" and proof["scope"] == source_scope,
            "Expected the retained chapter identity review")
    plan = proof["plan"]
    reviewer = proof["receipt"]["actualReviewerAgentId"]
    require(reviewer not in proof["receipt"]["authorAgentIds"],
            "Receipt does not establish reviewer independence")
    plan_ids = {row["id"] for row in plan["cases"]}
    require(len(plan_ids) == len(plan["cases"]), "Duplicate historical plan case")
    parts = proof["receipt"]["reviewParts"]
    require(isinstance(parts, list) and parts, "Historical split review receipt required")

    results = []
    verified = set()
    for number, part in enumerate(parts, 1):
        rows_by_artifact = {}
        files = {}
        for kind, revision in [("transport", transport_revision), ("report", report_revision)]:
            prefix = "independent-identity-report" if kind == "report" else kind
            path = str(directory / f"{prefix}-part-{number:03d}.json")
            raw = git_file(repository, revision, path)
            expected = part[f"{kind}Sha256"]
            require(hashlib.sha256(raw).hexdigest() == expected, f"{kind} digest mismatch in part {number}")
            files[kind] = {"revision": revision, "path": path, "sha256": expected, "bytes": len(raw)}
            rows_by_artifact[kind] = json.loads(raw)

        report, transport = rows_by_artifact["report"], rows_by_artifact["transport"]
        require(transport["scope"] == source_scope and
                report["planFingerprint"] == transport["planFingerprint"] == plan["fingerprint"] and
                transport["sourcePacketSha256"] == part["packetSha256"],
                f"Part {number} does not bind the retained scope and plan")
        require(part["agentId"] == report["reviewer"]["agentId"] == reviewer and part["runId"],
                f"Part {number} has different reviewer provenance")
        expected_ids = set(part["caseIds"])
        require(len(expected_ids) == len(part["caseIds"]) and not (verified & expected_ids),
                f"Part {number} has duplicate case assignments")
        for rows in (report["reviews"], transport["reviewCases"]):
            require(len(rows) == len(expected_ids) and {row["caseId"] for row in rows} == expected_ids,
                    f"Part {number} case coverage does not match its receipt")
        verified.update(expected_ids)
        results.append({"part": number, "files": files, "historicalProviderRun": part["runId"],
                        "sourcePacketSha256": part["packetSha256"], "verifiedCases": len(expected_ids)})
    require(verified == plan_ids, "Parts do not cover the complete historical plan")
    return {"scope": scope, "proofRevision": proof_revision, "parts": results,
            "verifiedHistoricalCases": len(verified), "currentNativeApproval": False}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--repository", required=True)
    parser.add_argument("--scope", required=True, help="BOOK/NNN")
    parser.add_argument("--proof-revision", required=True)
    parser.add_argument("--transport-revision", required=True)
    parser.add_argument("--report-revision", required=True)
    parser.add_argument("--directory", required=True)
    args = parser.parse_args()
    if not re.fullmatch(r"[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+", args.repository):
        parser.error("Use an OWNER/REPOSITORY GitHub name")
    if not re.fullmatch(r"[a-z0-9_-]+/\d{3}", args.scope):
        parser.error("Use BOOK/NNN scope")
    revisions = (args.proof_revision, args.transport_revision, args.report_revision)
    if not all(re.fullmatch(r"[a-f0-9]{40}", rev) for rev in revisions):
        parser.error("Pin each revision to a full Git SHA")
    directory = PurePosixPath(args.directory)
    if directory.is_absolute() or ".." in directory.parts or not directory.parts:
        parser.error("Use a repository-relative artifact directory")
    result = verify(args.repository, args.scope, *revisions, directory)
    print(json.dumps(result, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
