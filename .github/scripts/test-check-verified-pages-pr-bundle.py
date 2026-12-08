#!/usr/bin/env python3
import runpy
import unittest
from pathlib import Path

check = runpy.run_path(str(Path(__file__).with_name("check-verified-pages-pr-bundle.py")))["check_pr_bundle"]


class TestPrBundle(unittest.TestCase):
    def setUp(self):
        self.pins = dict(repository="example/histories", checkout="c" * 40, tree="d" * 40,
                         base="a" * 40, head="b" * 40, run=18, attempt=3)
        self.assessment = dict(self.pins, revision="e" * 40, pull=12, protectedSourceTreeVerified=True,
                               productionArchiveVerified=False)
        digest = "sha256:" + "9" * 64
        self.proof = dict(self.pins, pullRequest=12, rehearsalOnly=True, releaseAuthorized=False,
                          prOriginArchiveId=81, proofArtifact=82, prOriginArchiveDigest=digest, archiveBytes=9000)
        meta = dict(expired=False, digest=digest, workflow_run=dict(id=18, head_sha="b" * 40))
        self.archive = dict(meta, id=81, size_in_bytes=9000, name="pr-pages-rehearsal-" + "c" * 40 + "-3")
        self.provenance = dict(meta, id=82, size_in_bytes=1000, name="pr-pages-rehearsal-proof-" + "c" * 40 + "-3")

    def check(self):
        return check(self.assessment, self.proof, self.archive, self.provenance)

    def test_matching_metadata_never_authorizes_release(self):
        result = self.check()
        self.assertTrue(result["sourceAndProducerMetadataMatch"])
        self.assertFalse(result["productionArchiveVerified"])

    def test_different_tree_is_rejected(self):
        self.proof["tree"] = "f" * 40
        with self.assertRaisesRegex(ValueError, "assessment: tree"):
            self.check()

    def test_different_attempt_is_rejected(self):
        self.proof["attempt"] = 4
        with self.assertRaisesRegex(ValueError, "assessment: attempt"):
            self.check()

    def test_expired_archive_is_rejected(self):
        self.archive["expired"] = True
        with self.assertRaisesRegex(ValueError, "producer artifact"):
            self.check()

    def test_changed_archive_checksum_is_rejected(self):
        self.archive["digest"] = "sha256:" + "8" * 64
        with self.assertRaisesRegex(ValueError, "different archive digest"):
            self.check()

    def test_foreign_artifact_is_rejected(self):
        self.provenance["workflow_run"] = dict(id=19, head_sha=self.pins["head"])
        with self.assertRaisesRegex(ValueError, "producer artifact"):
            self.check()


if __name__ == "__main__":
    unittest.main()
