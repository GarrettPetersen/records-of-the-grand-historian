#!/usr/bin/env python3
"""Package the already-built website on the successful protected GitHub runner."""

import argparse
import hashlib
import json
import os
import re
import stat
import tarfile
from pathlib import Path

TOP_LEVEL = ("public", "functions", "wrangler.toml")
REQUIRED = {
    "public/index.html",
    "public/people/index.html",
    "public/data/people/site-status.json",
    "functions/people/[slug].js",
    "wrangler.toml",
}
BLOCKED_NAMES = {".env", ".git", "node_modules"}
BLOCKED_SUFFIXES = {".epub", ".mobi", ".azw", ".azw3"}


def digest(file):
    result = hashlib.sha256()
    with file.open("rb") as source:
        for block in iter(lambda: source.read(1024 * 1024), b""):
            result.update(block)
    return result.hexdigest()


def validate_member(file, root):
    name = file.relative_to(root)
    if (BLOCKED_NAMES.intersection(name.parts) or any(part.startswith('.env.') for part in name.parts)
            or name.suffix.lower() in BLOCKED_SUFFIXES):
        raise ValueError(f"Private or ebook artifact in Pages output: {name}")
    mode = file.lstat().st_mode
    if stat.S_ISDIR(mode):
        return False
    if not stat.S_ISREG(mode):
        raise ValueError(f"Expected a regular Pages output file: {name}")
    if file.stat().st_size > 25 * 1024 * 1024:
        raise ValueError(f"Pages file size limit exceeded: {name}")
    return True


def package(root, out, revision):
    if not re.fullmatch(r"[0-9a-f]{40}", revision):
        raise ValueError("Exact protected commit required")
    members = []
    files = set()
    for name in TOP_LEVEL:
        top = root / name
        regular = validate_member(top, root)
        members.append(top)
        if regular:
            files.add(name)
            continue
        for entry in sorted(top.rglob("*")):
            if validate_member(entry, root):
                files.add(entry.relative_to(root).as_posix())
            members.append(entry)
    if not REQUIRED.issubset(files) or any(not (root / name).stat().st_size for name in REQUIRED):
        raise ValueError("Required website and runtime files are missing or empty")
    public_count = sum(name.startswith("public/") for name in files)
    if not 1 <= public_count <= 20000:
        raise ValueError(f"Pages free file quota exceeded: {public_count}")
    status_file = root / "public/data/people/site-status.json"
    status = json.loads(status_file.read_bytes())
    certificate = status["certificate"]
    if status.get("published") is not True or status.get("preview") is not False or certificate["kind"] != "certified-website-people":
        raise ValueError("Expected certified production glossary output")

    out.mkdir(mode=0o700, exist_ok=False)
    archive = out / "website.tar.gz"
    temporary = archive.with_name(archive.name + ".partial")
    with tarfile.open(temporary, "w:gz", compresslevel=1) as bundle:
        for member in members:
            info = bundle.gettarinfo(str(member), member.relative_to(root).as_posix())
            if info.isdir():
                bundle.addfile(info)
            elif info.isfile():
                with member.open("rb") as source:
                    bundle.addfile(info, source)
            else:
                raise ValueError(f"Unexpected Pages output type while packaging: {info.name}")
    if not 1 <= temporary.stat().st_size < 1900000000:
        raise ValueError("Compressed Pages output exceeds the release asset budget")
    temporary.rename(archive)
    (out / "revision.txt").write_text(revision + "\n", encoding="utf-8")
    (out / "public-file-count.txt").write_text(f"{public_count}\n", encoding="utf-8")
    record = {
        "revision": revision, "publicFiles": public_count, "archiveBytes": archive.stat().st_size,
        "checkedStatusSha256": digest(status_file), "identityInputs": certificate["inputs"],
        "projection": certificate["projection"],
    }
    (out / "proof.json").write_text(json.dumps(record, indent=2) + "\n", encoding="utf-8")
    names = ("website.tar.gz", "revision.txt", "public-file-count.txt", "proof.json")
    (out / "SHA256SUMS").write_text("".join(f"{digest(out / name)}  {name}\n" for name in names), encoding="utf-8")
    return record


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--revision", required=True)
    parser.add_argument("--out", type=Path, required=True)
    args = parser.parse_args()
    if os.environ.get("GITHUB_ACTIONS") != "true" or os.environ.get("RUNNER_ENVIRONMENT") != "github-hosted":
        parser.error("Pages release archives must be packaged on GitHub-hosted runners")
    if not args.out.is_absolute() or args.out.resolve().is_relative_to(Path.cwd()):
        parser.error("--out must be an absolute new hosted artifact directory")
    print(json.dumps(package(Path.cwd(), args.out, args.revision)))
