import runpy
import subprocess
import tempfile
import unittest
from pathlib import Path


module = runpy.run_path(str(Path(__file__).with_name("protected-pr-data-only-policy.py")))
check = module["chapter_data_only"]


class Policy(unittest.TestCase):
    def setUp(self):
        self.root = tempfile.TemporaryDirectory()
        self.addCleanup(self.root.cleanup)
        self.repo = Path(self.root.name)
        self.git("init", "-q")
        self.git("config", "user.name", "Fixture")
        self.git("config", "user.email", "fixture@example.invalid")
        self.write("data/jinshu/001.json", "base")
        self.write(".github/workflows/master-build-gate.yml", "trusted policy")
        self.base = self.commit()

    def git(self, *args):
        return subprocess.check_output(["git", "-C", self.repo, *args], text=True).strip()

    def write(self, name, data):
        path = self.repo / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(data)
        return path

    def commit(self):
        self.git("add", "-A")
        self.git("commit", "-qm", "fixture")
        return self.git("rev-parse", "HEAD")

    def test_actual_multichapter_scope(self):
        self.write("data/jinshu/001.json", "changed")
        self.write("data/people/identity-reviews/shiji/002.json", "new")
        revision = self.commit()
        self.assertEqual(len(check(str(self.repo), self.base, revision, ["jinshu/001", "shiji/002"])), 2)

    def test_workflow_edit_rejected(self):
        self.write(".github/workflows/master-build-gate.yml", "changed")
        with self.assertRaisesRegex(ValueError, "Outside the data-only release policy"):
            check(str(self.repo), self.base, self.commit(), ["jinshu/001"])

    def test_nonchapter_data_rejected(self):
        self.write("data/people/storage-policy.json", "changed")
        with self.assertRaisesRegex(ValueError, "Outside the data-only release policy"):
            check(str(self.repo), self.base, self.commit(), ["jinshu/001"])

    def test_data_deletion_rejected(self):
        (self.repo / "data/jinshu/001.json").unlink()
        with self.assertRaisesRegex(ValueError, "Outside the data-only release policy"):
            check(str(self.repo), self.base, self.commit(), ["jinshu/001"])

    def test_symlink_rejected(self):
        (self.repo / "data/jinshu/002.json").symlink_to("001.json")
        with self.assertRaisesRegex(ValueError, "Outside the data-only release policy"):
            check(str(self.repo), self.base, self.commit(), ["jinshu/002"])

    def test_changed_scope_omitted(self):
        self.write("data/jinshu/001.json", "changed")
        self.write("data/jinshu/002.json", "new")
        with self.assertRaisesRegex(ValueError, "Declared and changed chapter scopes differ"):
            check(str(self.repo), self.base, self.commit(), ["jinshu/001"])

    def test_declared_duplicate_rejected(self):
        self.write("data/jinshu/001.json", "changed")
        with self.assertRaisesRegex(ValueError, "invalid or duplicated"):
            check(str(self.repo), self.base, self.commit(), ["jinshu/001", "jinshu/001"])

    def test_wrong_first_parent_rejected(self):
        self.write("data/jinshu/001.json", "changed")
        previous = self.commit()
        self.write("data/jinshu/001.json", "changed again")
        candidate = self.commit()
        with self.assertRaisesRegex(ValueError, "first parent"):
            check(str(self.repo), self.base, candidate, ["jinshu/001"])
        self.assertEqual(previous, self.git("rev-parse", candidate + "^1"))


if __name__ == "__main__":
    unittest.main()
