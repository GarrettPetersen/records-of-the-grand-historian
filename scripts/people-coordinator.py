"""Record a host-local coordinator handoff without touching chapter claims."""
import argparse
import fcntl
import json
import os
from pathlib import Path
import tempfile
from datetime import datetime, timezone

HOST = Path(__file__).resolve().parents[1] / (
    "data/people/generated/completion/six-retained-16138862467/reset-week-owner-intake"
)


def status(host):
    record = host / "coordinator-history.json"
    if not record.exists():
        return {"revision": 0, "owner": "production-orchestrator"}
    history = json.loads(record.read_text())
    if not isinstance(history, list) or not history or history[-1]["revision"] != len(history):
        raise ValueError("Invalid coordinator history")
    return history[-1]


def transfer(host, previous, revision, owner, note):
    if not owner.strip() or owner == previous or not note.strip():
        raise ValueError("Supply a different owner and a nonempty handoff")
    record = host / "coordinator-history.json"
    with (host / "rolling-controller.lock").open("r+") as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            raise SystemExit("Controller or transfer active. Preserve it and wait for an idle boundary.")
        current = status(host)
        if (current["owner"], current["revision"]) != (previous, revision):
            raise SystemExit("Stale handoff. Recheck status and reconcile before retrying.")
        history = json.loads(record.read_text()) if revision else []
        history.append(dict(owner=owner, revision=revision + 1, previous=previous,
                            at=datetime.now(timezone.utc).isoformat(), handoff=note))
        with tempfile.NamedTemporaryFile(mode="w", dir=host, delete=False) as tmp:
            json.dump(history, tmp, ensure_ascii=False, indent=2)
            tmp.flush()
            os.fsync(tmp.fileno())
        os.replace(tmp.name, record)
        return history[-1]


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="action", required=True)
    commands.add_parser("status")
    change = commands.add_parser("transfer")
    change.add_argument("previous")
    change.add_argument("revision", type=int)
    change.add_argument("owner")
    change.add_argument("note", type=Path)
    args = parser.parse_args()
    for name in ("rolling-controller.lock", "start-locked-rolling-controller.py",
                 "dec20-1425-rolling-controller.jsonl"):
        if not (HOST / name).is_file():
            parser.error(f"Missing production host state at {HOST / name}. Do not initialize another queue.")
    result = status(HOST) if args.action == "status" else transfer(
        HOST, args.previous, args.revision, args.owner, args.note.read_text())
    print(json.dumps(result, ensure_ascii=False, indent=2))
