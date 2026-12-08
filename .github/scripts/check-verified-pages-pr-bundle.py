#!/usr/bin/env python3
"""Check metadata pairing in a Pages archive rehearsal. Never admit a release."""

import argparse
import json
import re
from pathlib import Path


def check_pr_bundle(assessment, proof, archive, provenance):
    if (assessment.get("protectedSourceTreeVerified") is not True
            or assessment.get("productionArchiveVerified") is not False):
        raise ValueError("Expected independent protected-master source-tree assessment")
    fields = ("repository", "checkout", "tree", "base", "head", "run", "attempt")
    for field in fields:
        if field not in assessment or proof.get(field) != assessment[field]:
            raise ValueError(f"PR bundle does not match the protected source assessment: {field}")
    if proof.get("pullRequest") != assessment.get("pull"):
        raise ValueError("PR bundle is from another pull request")
    if proof.get("releaseAuthorized") is not False or proof.get("rehearsalOnly") is not True:
        raise ValueError("Expected a read-only PR-origin rehearsal receipt")
    for family, artifact, id_field, limit in (
        ("pr-pages-rehearsal", archive, "prOriginArchiveId", 1_901_048_576),
        ("pr-pages-rehearsal-proof", provenance, "proofArtifact", 2_097_152),
    ):
        expected_name = f"{family}-{proof['checkout']}-{proof['attempt']}"
        origin = artifact.get("workflow_run", {})
        size = artifact.get("size_in_bytes")
        if (not isinstance(proof.get(id_field), int) or artifact.get("id") != proof[id_field]
                or artifact.get("expired") is not False or artifact.get("name") != expected_name
                or origin.get("id") != proof["run"] or origin.get("head_sha") != proof["head"]
                or type(size) is not int or not 0 < size < limit
                or not re.fullmatch(r"sha256:[0-9a-f]{64}", artifact.get("digest") or "")):
            raise ValueError(f"Unexpected protected producer artifact: {family}")
    if (proof.get("prOriginArchiveDigest") != archive["digest"]
            or proof.get("archiveBytes") != archive["size_in_bytes"]):
        raise ValueError("PR bundle receipt has a different archive digest or size")
    return {"master": assessment["revision"], "tree": assessment["tree"],
            "producerRun": proof["run"], "producerAttempt": proof["attempt"],
            "archive": archive["id"], "archiveDigest": archive["digest"],
            "sourceAndProducerMetadataMatch": True, "productionArchiveVerified": False}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    for name in ("assessment", "proof", "archive", "provenance"):
        parser.add_argument(name, type=Path)
    args = parser.parse_args()
    print(json.dumps(check_pr_bundle(*(json.loads(getattr(args, name).read_bytes())
                                      for name in ("assessment", "proof", "archive", "provenance")))))


if __name__ == "__main__":
    main()
