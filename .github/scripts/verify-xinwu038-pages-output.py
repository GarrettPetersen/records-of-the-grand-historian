#!/usr/bin/env python3
"""Verify a protected master Pages artifact on a hosted runner before release."""

import argparse
import hashlib
import json
import os
import re
import subprocess
import tarfile
import tempfile
import zipfile
from pathlib import Path, PurePosixPath

ARTIFACT_LIMIT = 1_900_000_000
ARCHIVE = "website.tar.gz"
META = {"revision.txt", "public-file-count.txt", "proof.json", "SHA256SUMS"}
FILES = META | {ARCHIVE}
REQUIRED = {
    "public/index.html", "public/people/index.html", "public/data/people/site-status.json",
    "functions/people/[slug].js", "wrangler.toml",
}
PUBLIC_STATUS = "public/data/people/site-status.json"
LIVE_STATUS_URL = "https://24histories.com/data/people/site-status.json"
STATUS_LIMIT = 8 * 1024 * 1024


def require(condition, message):
    if not condition:
        raise ValueError(message)


def digest_file(path):
    with path.open("rb") as source:
        return hashlib.file_digest(source, "sha256").hexdigest()


def certified_chapters(status):
    certificate, publication = status["certificate"], status["publication"]
    require(status["published"] is True and status["preview"] is False
            and publication["mode"] == "certified-scope"
            and certificate["kind"] == "certified-website-people"
            and re.fullmatch(r"sha256:[a-f0-9]{64}", certificate["projection"]),
            "Expected a certified public people projection")
    chapters = {}
    for gate in certificate["gates"]:
        book, chapter, people = gate["book"], gate["chapter"], gate["personCount"]
        require(re.fullmatch(r"[a-z0-9_-]+", book) and re.fullmatch(r"\d{3}", chapter)
                and type(people) is int and people >= 0, "Invalid certified chapter entry")
        scope = book + "/" + chapter
        require(scope not in chapters, "Duplicate certified chapter: " + scope)
        chapters[scope] = people
    require(len(chapters) == publication["qualifiedChapters"]
            and sum(people > 0 for people in chapters.values()) == publication["publishedNonemptyChapters"],
            "Certified chapter inventory disagrees with publication totals")
    return chapters


def verify_published_chapter_continuity(live, candidate):
    previous, current = certified_chapters(live), certified_chapters(candidate)
    missing = sorted(previous.keys() - current.keys())
    newly_empty = sorted(scope for scope in previous.keys() & current.keys()
                         if previous[scope] and not current[scope])
    require(not missing and not newly_empty, "Candidate regresses live people chapters. "
            + "; ".join(label + ": " + ", ".join(rows)
                        for label, rows in (("missing", missing), ("newly empty", newly_empty)) if rows))
    return {"liveProjection": live["certificate"]["projection"], "retainedQualifiedChapters": len(previous),
            "candidateQualifiedChapters": len(current)}


def read_live_status():
    command = ["curl", "--proto", "=https", "--fail", "--silent", "--show-error", "--max-time", "20",
               "--header", "Accept: application/json", "--header", "Cache-Control: no-cache",
               "--write-out", "%{http_code}", LIVE_STATUS_URL]
    with subprocess.Popen(command, stdout=subprocess.PIPE) as response:
        result = response.stdout.read(STATUS_LIMIT + 4)
        if len(result) > STATUS_LIMIT + 3:
            response.kill()
        require(response.wait() == 0 and result[-3:] == b"200", "Unexpected production status response")
    require(3 < len(result) <= STATUS_LIMIT + 3, "Invalid production people status size")
    return json.loads(result[:-3])


def read_github(repo, path):
    raw = subprocess.check_output(["gh", "api", "repos/" + repo + "/" + path])
    return json.loads(raw)


def verify_workflow_run(run, repo, revision):
    require(run["repository"]["full_name"] == repo and run["head_repository"]["full_name"] == repo
            and run["head_sha"] == revision and run["head_branch"] == "master"
            and run["path"] == ".github/workflows/master-build-gate.yml" and run["event"] == "push"
            and run["status"] == "completed" and run["conclusion"] == "success",
            "Expected a successful protected-master push of the exact release revision")


def require_protected_master(repo, revision):
    master = read_github(repo, "branches/master")
    require(master["protected"] is True and master["commit"]["sha"] == revision,
            "Release revision must still be protected master")


def resolve_artifact(repo, revision, run_id):
    require_protected_master(repo, revision)
    run_path = "actions/runs/" + str(run_id)
    run = read_github(repo, run_path)
    verify_workflow_run(run, repo, revision)
    require(run["id"] == run_id and type(run["run_attempt"]) is int and run["run_attempt"] > 0,
            "Expected a valid protected build attempt")
    attempt = run["run_attempt"]
    name = f"verified-master-pages-{revision}-{run_id}-{attempt}"
    candidates = read_github(repo, f"{run_path}/artifacts?name={name}&per_page=100")
    require(candidates["total_count"] <= 100, "Ambiguous protected master artifacts")
    matches = [asset for asset in candidates["artifacts"] if asset["name"] == name and not asset["expired"]]
    require(len(matches) == 1, "Require one archive for the exact successful master build attempt")
    asset = matches[0]
    origin = asset["workflow_run"]
    require(origin["id"] == run_id and origin["head_sha"] == revision and origin["head_branch"] == "master",
            "Archive belongs to a different protected workflow run")
    require(0 < asset["size_in_bytes"] < ARTIFACT_LIMIT + 1024 * 1024
            and re.fullmatch(r"sha256:[a-f0-9]{64}", asset["digest"]),
            "Expected a bounded artifact with a GitHub SHA-256")
    return asset, attempt


def require_same_build_attempt(repo, revision, run_id, attempt):
    require_protected_master(repo, revision)
    current = read_github(repo, "actions/runs/" + str(run_id))
    verify_workflow_run(current, repo, revision)
    require(current["id"] == run_id and current["run_attempt"] == attempt,
            "Protected build attempt changed while verifying the archive")


def verify_runtime(path, proof):
    seen = set()
    public_count = 0
    status = None
    with tarfile.open(path, "r|gz") as archive:
        for entry in archive:
            name = entry.name
            parts = PurePosixPath(name).parts
            require(parts and not name.startswith("/") and ".." not in parts
                    and name == PurePosixPath(name).as_posix()
                    and (parts[0] in {"public", "functions"} or name == "wrangler.toml"),
                    "Unexpected Pages archive path: " + name)
            require(name not in seen and (entry.isdir() or entry.isfile()),
                    "Duplicate or nonregular Pages archive entry: " + name)
            require(not any(part in {".env", ".git", "node_modules"} or part.startswith(".env.") for part in parts)
                    and PurePosixPath(name).suffix.lower() not in {".epub", ".mobi", ".azw", ".azw3"},
                    "Unapproved content in Pages archive: " + name)
            seen.add(name)
            require(len(seen) <= 30000 and entry.size <= 25 * 1024 * 1024,
                    "Pages runtime archive exceeds the file budget")
            if name in REQUIRED:
                require(entry.isfile() and entry.size > 0, "Missing nonempty Pages runtime file: " + name)
            if entry.isfile() and name.startswith("public/"):
                public_count += 1
            if name == PUBLIC_STATUS:
                metadata = archive.extractfile(entry).read()
                require(hashlib.sha256(metadata).hexdigest() == proof["checkedStatusSha256"],
                        "Archived public status bytes differ from the verified proof")
                status = json.loads(metadata)
    require(REQUIRED <= seen and public_count == proof["publicFiles"] and 1 <= public_count <= 20000,
            "Archive files differ from the protected master proof")
    certificate = status["certificate"]
    require(status["published"] is True and status["preview"] is False
            and certificate["kind"] == "certified-website-people"
            and certificate["inputs"] == proof["identityInputs"] and certificate["projection"] == proof["projection"],
            "Archive does not contain the pinned certified website projection")
    return status


def verify_zip(path, destination, revision):
    with zipfile.ZipFile(path) as zipped:
        names = zipped.namelist()
        require(len(names) == len(FILES) and set(names) == FILES, "Unexpected protected master artifact files")
        for name in META:
            require(0 < zipped.getinfo(name).file_size < 65536, "Invalid protected metadata size: " + name)
        size = zipped.getinfo(ARCHIVE).file_size
        require(0 < size < ARTIFACT_LIMIT, "Pages archive exceeds the release asset budget")
        expected = {}
        for line in zipped.read("SHA256SUMS").decode("utf-8").splitlines():
            digest, sep, name = line.partition("  ")
            require(sep and re.fullmatch(r"[a-f0-9]{64}", digest) and name in FILES - {"SHA256SUMS"}
                    and name not in expected, "Invalid Pages asset checksum manifest")
            expected[name] = digest
        require(set(expected) == FILES - {"SHA256SUMS"}, "Incomplete Pages asset checksum manifest")
        proof = json.loads(zipped.read("proof.json"))
        require(proof["revision"] == revision and zipped.read("revision.txt").decode() == revision + "\n"
                and zipped.read("public-file-count.txt").decode() == str(proof["publicFiles"]) + "\n"
                and proof["archiveBytes"] == size, "Protected build metadata does not match the requested artifact")
        for name in META - {"SHA256SUMS"}:
            require(hashlib.sha256(zipped.read(name)).hexdigest() == expected[name],
                    "Protected build metadata checksum mismatch: " + name)
        destination.mkdir(mode=0o700)
        with zipped.open(ARCHIVE) as source, (destination / ARCHIVE).open("xb") as output:
            digest = hashlib.sha256()
            for block in iter(lambda: source.read(1024 * 1024), b""):
                output.write(block)
                digest.update(block)
        require(digest.hexdigest() == expected[ARCHIVE], "Page asset checksum mismatch")
        status = verify_runtime(destination / ARCHIVE, proof)
        for name in META:
            (destination / name).write_bytes(zipped.read(name))
    return proof, status


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--revision", required=True)
    parser.add_argument("--workflow-run", required=True, type=int)
    parser.add_argument("--out", required=True, type=Path)
    args = parser.parse_args()
    require(os.environ.get("GITHUB_ACTIONS") == "true" and os.environ.get("RUNNER_ENVIRONMENT") == "github-hosted",
            "Use a GitHub-hosted runner for exact Pages archive recovery")
    require(re.fullmatch(r"[a-f0-9]{40}", args.revision), "Exact master commit required")
    temp = Path(os.environ["RUNNER_TEMP"]).resolve()
    require(args.out.is_absolute() and args.out.parent.resolve().is_relative_to(temp)
            and not args.out.exists() and not args.out.is_symlink(), "Expected a new destination under RUNNER_TEMP")
    repo = os.environ["GITHUB_REPOSITORY"]
    require(args.workflow_run > 0, "Exact protected workflow run required")
    asset, attempt = resolve_artifact(repo, args.revision, args.workflow_run)
    with tempfile.TemporaryDirectory(prefix="verified-master-pages-", dir=temp) as folder:
        download = Path(folder) / "artifact.zip"
        with download.open("xb") as output:
            subprocess.run(["gh", "api", f"repos/{repo}/actions/artifacts/{asset['id']}/zip"], stdout=output, check=True)
        require(download.stat().st_size == asset["size_in_bytes"] and digest_file(download) == asset["digest"][7:],
                "GitHub artifact download failed size or checksum verification")
        verified = Path(folder) / "verified"
        proof, candidate = verify_zip(download, verified, args.revision)
        continuity = verify_published_chapter_continuity(read_live_status(), candidate)
        require_same_build_attempt(repo, args.revision, args.workflow_run, attempt)
        verified.rename(args.out)
    print(json.dumps({"verified": True, "artifactId": asset["id"], "workflowRun": args.workflow_run,
                      "workflowRunAttempt": attempt, **proof, "publishedChapterContinuity": continuity}))


if __name__ == "__main__":
    main()
