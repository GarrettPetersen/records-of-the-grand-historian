#!/usr/bin/env python3
import copy
import runpy
import unittest
from pathlib import Path

module = runpy.run_path(str(Path(__file__).with_name("assess-verified-pages-reuse.py")))
assess = module["assess_reuse"]
WORKFLOW = module["WORKFLOW"]
REPO = "example/histories"
BASE, HEAD, CHECKOUT, REVISION, TREE = (char * 40 for char in "abcde")


class TestReplayProvenance(unittest.TestCase):
    def setUp(self):
        repo = {"full_name": REPO}
        steps = [{"name": step, "status": "completed", "conclusion": "success"}
                 for step in module["REQUIRED_STEPS"] | {sorted(module["CHRONOLOGY_STEPS"])[0]}]
        self.rows = {
            "branches/master": {"protected": True, "commit": {"sha": REVISION}},
            "pulls/8": {"number": 8, "merged": True, "merge_commit_sha": REVISION, "changed_files": 1,
                        "head": {"repo": repo, "sha": HEAD}, "base": {"repo": repo, "ref": "master", "sha": BASE}},
            "pulls/8/files?per_page=100": [{"filename": "data/jinshu/053.json", "status": "modified"}],
            "actions/workflows/master-build-gate.yml": {"path": WORKFLOW, "id": 12, "state": "active"},
            "actions/runs/56": {"id": 56, "run_attempt": 1, "event": "pull_request", "status": "completed",
                                "conclusion": "success", "path": WORKFLOW, "workflow_id": 12, "head_sha": HEAD,
                                "head_repository": repo, "repository": repo},
            "actions/runs/56/attempts/1/jobs?per_page=100": {"total_count": 1, "jobs": [
                {"id": 90, "name": "master-build", "head_sha": HEAD, "status": "completed", "conclusion": "success", "steps": steps}
            ]},
            **{f"contents/{WORKFLOW}?ref={sha}": {"sha": "9" * 40, "type": "file", "path": WORKFLOW}
               for sha in (BASE, CHECKOUT, REVISION)},
            **{f"git/commits/{sha}": {"sha": sha, "tree": {"sha": TREE}, "parents": [{"sha": BASE}, {"sha": HEAD}]}
               for sha in (CHECKOUT, REVISION)},
        }
        self.log = f"[command] fetch origin +{CHECKOUT}:refs/remotes/pull/8/merge\n[command]/usr/bin/git log -1 --format=%H\n2026-12-02T12:41:09Z {CHECKOUT}\n"

    def evidence(self, path, *, pages=False):
        return copy.deepcopy(self.rows[path])

    def check(self, evidence=None):
        return assess(REPO, REVISION, 8, 56, evidence or self.evidence, lambda job: self.log)

    def test_same_tree_is_verified_without_promoting_an_archive(self):
        result = self.check()
        self.assertEqual(result["tree"], TREE)
        self.assertTrue(result["protectedSourceTreeVerified"])
        self.assertFalse(result["productionArchiveVerified"])

    def test_different_trees_fail(self):
        self.rows[f"git/commits/{CHECKOUT}"]["tree"]["sha"] = "f" * 40
        with self.assertRaisesRegex(ValueError, "same tree and parents"):
            self.check()

    def test_different_checkout_pull_fails(self):
        self.log = self.log.replace("pull/8/merge", "pull/9/merge")
        with self.assertRaisesRegex(ValueError, "stated synthetic PR merge"):
            self.check()

    def test_workflow_change_fails(self):
        self.rows["pulls/8/files?per_page=100"][0]["filename"] = WORKFLOW
        with self.assertRaisesRegex(ValueError, "chapter-data-only PR"):
            self.check()

    def test_qualified_chapter_may_change_curation_and_resolution_data(self):
        files = self.rows["pulls/8/files?per_page=100"]
        files.extend({"filename": file, "status": "modified"} for file in (
            "data/people/curation/overrides.json", "data/people/resolutions/test.json",
            "research/people/checkpoints/jinshu053-retired-resolution-rows.json"))
        self.rows["pulls/8"]["changed_files"] = len(files)
        self.assertEqual(self.check()["chapterFiles"], 4)

    def test_changed_protected_workflow_blob_fails_even_if_diff_omits_it(self):
        self.rows[f"contents/{WORKFLOW}?ref={CHECKOUT}"]["sha"] = "8" * 40
        with self.assertRaisesRegex(ValueError, "workflow bytes differ"):
            self.check()

    def test_skipped_chronology_check_fails(self):
        self.rows["actions/runs/56/attempts/1/jobs?per_page=100"]["jobs"][0]["steps"] = [
            step for step in self.rows["actions/runs/56/attempts/1/jobs?per_page=100"]["jobs"][0]["steps"]
            if "chronology" not in step["name"]
        ]
        with self.assertRaisesRegex(ValueError, "chronology or website evidence"):
            self.check()

    def test_master_advance_invalidates_attestation(self):
        reads = 0

        def advancing(path, **kwargs):
            nonlocal reads
            row = self.evidence(path, **kwargs)
            if path == "branches/master":
                reads += 1
                if reads == 2:
                    row["commit"]["sha"] = "f" * 40
            return row

        with self.assertRaisesRegex(ValueError, "current protected master"):
            self.check(advancing)


if __name__ == "__main__":
    unittest.main()
