import fcntl
from pathlib import Path
import re
from time import monotonic

from endstone.command import CommandSenderWrapper

from endstone_chunkize.generation.leveldb import Snapshot
from endstone_chunkize.util.text import describeMessage


class Console:
    def __init__(self, server):
        self.server = server

    def run(self, command):
        output, errors = [], []
        sender = CommandSenderWrapper(
            self.server.command_sender, on_message=output.append, on_error=errors.append
        )
        accepted = self.server.dispatch_command(sender, command)
        return accepted and not errors, "\n".join(map(describeMessage, (*output, *errors)))


class DiskScan:
    """Hold saves only until snapshot files are pinned, then parse in a worker."""

    def __init__(self, plugin, index, targets, report=None, only_if_complete=False):
        self.plugin = plugin
        self.index = index
        self.targets = targets
        self.report = report
        self.only_if_complete = only_if_complete
        self.lease = None
        self.held = False
        self.future = None
        self.deadline = monotonic() + 120
        self.next_query = 0
        level_name = plugin.server.level.name
        if Path(level_name).name != level_name or level_name in ("", ".", ".."):
            raise ValueError(f"unsupported world directory name {level_name!r}")
        self.relative = f"{level_name}/db/"
        self.directory = Path("worlds") / level_name / "db"
        self.entry = re.compile(re.escape(self.relative) + r"([^/:,\s]+):(\d+)")

    @property
    def status(self):
        if self.future is not None:
            return "checking LevelDB"
        return "waiting for Bedrock save" if self.held else "waiting for the backup/save lock"

    def poll(self):
        now = monotonic()
        if self.future is not None:
            return self.future.result() if self.future.done() else None
        if now < self.next_query:
            return None
        self.next_query = now + 0.5
        if now >= self.deadline:
            state = self.status
            self.close()
            raise TimeoutError(f"timed out {state}")

        if not self.held:
            lease = self.plugin.settings.backup_lock.open("a+b")
            try:
                fcntl.flock(lease, fcntl.LOCK_EX | fcntl.LOCK_NB)
            except BlockingIOError:
                lease.close()
                return None
            except BaseException:
                lease.close()
                raise
            self.lease = lease
            ok, message = self.plugin.console.run("save hold")
            if not ok:
                self.close()
                raise RuntimeError(f"save hold was rejected: {message}")
            self.held = True
            return None

        _, message = self.plugin.console.run("save query")
        entries = {name: int(size) for name, size in self.entry.findall(message)}
        if "CURRENT" not in entries:
            return None
        snapshot = Snapshot(self.directory, entries)
        try:
            self.close()
            self.future = self.plugin.worker.submit(self.analyze, snapshot)
        except BaseException:
            snapshot.close()
            raise
        return None

    def analyze(self, snapshot):
        persisted = self.index.read(snapshot, self.targets)
        if self.report is not None and (not self.only_if_complete or persisted == self.targets):
            self.plugin.progressStore.write_report(self.report, self.targets, persisted)
        return persisted

    def close(self):
        try:
            if self.held:
                ok, message = self.plugin.console.run("save resume")
                if not ok:
                    raise RuntimeError(f"save resume was rejected: {message}")
        finally:
            self.held = False
            if self.lease is not None:
                self.lease.close()
                self.lease = None
