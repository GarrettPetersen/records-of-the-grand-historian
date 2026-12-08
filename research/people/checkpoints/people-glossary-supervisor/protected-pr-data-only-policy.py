"""Check exact revision contents for data-only PR artifact reuse."""

import re
import subprocess


COMMIT = re.compile(r"[0-9a-f]{40}")
DECLARED_SCOPE = re.compile(r"[a-z][a-z0-9-]*/[0-9]{3}")
CHAPTER_INPUT = re.compile(
    r"data/(?:people/(?:extractions|date-audits|editorial-decisions|identity-reviews)/)?"
    r"(?P<scope>[a-z][a-z0-9-]*/[0-9]{3})[.]json"
)
REGULAR_DATA = b"100644"


def require(condition, message):
    if not condition:
        raise ValueError(message)


def git(repo, *args):
    return subprocess.check_output(["git", "-C", repo, *args])


def chapter_data_only(repo, base, revision, declared_scopes):
    """Return changed chapter files after checking the complete first-parent diff."""
    require(all(COMMIT.fullmatch(ref) for ref in (base, revision)),
            "Exact full commits are required")
    require(git(repo, "rev-parse", revision + "^1").decode().strip() == base,
            "The expected base is not the merged revision's first parent")
    require(isinstance(declared_scopes, (list, tuple))
            and all(isinstance(scope, str) and DECLARED_SCOPE.fullmatch(scope) for scope in declared_scopes)
            and len(set(declared_scopes)) == len(declared_scopes) and declared_scopes,
            "Declared chapter scopes are invalid or duplicated")
    raw = git(repo, "diff-tree", "-r", "--no-commit-id", "--raw", "--no-abbrev",
              "--no-renames", "-z", base, revision)
    entries = raw.removesuffix(b"\0").split(b"\0")
    require(raw.endswith(b"\0") and len(entries) % 2 == 0,
            "A nonempty, complete data-only Git diff is required")

    files, scopes = [], set()
    for header, path in zip(entries[::2], entries[1::2], strict=True):
        before, after, _, _, change = header.removeprefix(b":").split()
        filename = path.decode("utf-8")
        match = CHAPTER_INPUT.fullmatch(filename)
        require(match is not None and after == REGULAR_DATA
                and ((change == b"A" and before == b"000000")
                     or (change == b"M" and before == REGULAR_DATA)),
                "Outside the data-only release policy: " + filename)
        scopes.add(match["scope"])
        files.append(filename)
    require(scopes == set(declared_scopes), "Declared and changed chapter scopes differ")
    return files
