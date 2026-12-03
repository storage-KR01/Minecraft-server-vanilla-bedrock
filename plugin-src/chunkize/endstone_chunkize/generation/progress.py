import json
from datetime import datetime, timezone
import os
from pathlib import Path
from tempfile import NamedTemporaryFile
from time import monotonic
from collections import deque


def write_json(path, data):
    try:
        with NamedTemporaryFile(mode="w", dir=path.parent, prefix=path.name, suffix=".tmp", delete=False) as handle:
            temporary = Path(handle.name)
            json.dump(data, handle, separators=(",", ":"))
            handle.write("\n")
            handle.flush()
            os.fsync(handle.fileno())
        temporary.replace(path)
    finally:
        if "temporary" in locals():
            temporary.unlink(missing_ok=True)


class ProgressStore:
    def __init__(self, data_folder):
        self.path = Path(data_folder) / "progress.json"
        self.report = Path(data_folder) / "coverage.json"

    def load(self):
        try:
            state = json.loads(self.path.read_text())
        except FileNotFoundError:
            return None
        if state.get("version") not in (1, 2):
            raise ValueError("unsupported Chunkize progress file")
        return state

    def save(self, state):
        write_json(self.path, {**state, "version": 2})

    def clear(self):
        self.path.unlink(missing_ok=True)

    def write_report(self, state, targets, persisted):
        missing = sorted(targets - persisted)
        write_json(self.report, {
            **state,
            "verified_at": datetime.now(timezone.utc).isoformat(),
            "coordinates": "chunk x,z",
            "total": len(targets),
            "persisted": len(persisted),
            "missing_count": len(missing),
            "missing": missing,
        })


class RateTracker:
    def __init__(self, initial=0):
        self.samples = deque([(monotonic(), initial)])

    def record(self, total):
        self.samples.append((monotonic(), total))

    def per_second(self):
        now = monotonic()
        while len(self.samples) > 1 and now - self.samples[1][0] >= 120:
            self.samples.popleft()
        started, first = self.samples[0]
        return (self.samples[-1][1] - first) / max(1, now - started)
