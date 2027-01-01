import fcntl
import json
from pathlib import Path
import runpy
import tempfile
import unittest

helper = runpy.run_path(str(Path(__file__).with_name("people-coordinator.py")))
status, transfer = helper["status"], helper["transfer"]


class CoordinatorTests(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.host = Path(directory.name)
        self.lock = self.host / "rolling-controller.lock"
        self.lock.touch()
        self.original = "production-orchestrator"

    def test_round_trip_and_stale_revision(self):
        transfer(self.host, self.original, 0, "dot", "retain wave 4")
        transfer(self.host, "dot", 1, self.original, "wave 4 captured")
        with self.assertRaises(SystemExit):
            transfer(self.host, self.original, 0, "other", "stale")
        self.assertEqual(status(self.host)["revision"], 2)
        history = json.loads((self.host / "coordinator-history.json").read_text())
        self.assertEqual([row["handoff"] for row in history], ["retain wave 4", "wave 4 captured"])

    def test_busy_controller(self):
        with self.lock.open("r+") as active:
            fcntl.flock(active, fcntl.LOCK_EX)
            with self.assertRaisesRegex(SystemExit, "active"):
                transfer(self.host, self.original, 0, "dot", "wait")
        self.assertEqual(status(self.host)["revision"], 0)

    def test_wrong_owner_or_missing_note(self):
        with self.assertRaises(SystemExit):
            transfer(self.host, "wrong", 0, "dot", "handoff")
        with self.assertRaises(ValueError):
            transfer(self.host, self.original, 0, "dot", "  ")
        self.assertEqual(status(self.host)["owner"], self.original)


if __name__ == "__main__":
    unittest.main()
