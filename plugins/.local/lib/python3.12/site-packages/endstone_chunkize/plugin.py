from concurrent.futures import ThreadPoolExecutor

from endstone.plugin import Plugin

from endstone_chunkize.command.handler import handle_command
from endstone_chunkize.generation.progress import ProgressStore
from endstone_chunkize.generation.snapshot import Console, DiskScan
from endstone_chunkize.generation.task import clear_abandoned_areas, make_index, make_plan
from endstone_chunkize.settings import Settings


class ChunkizePlugin(Plugin):
    api_version = "0.11"
    commands = {
        "chunkize": {
            "description": "Pregenerate missing chunks and verify Bedrock LevelDB coverage.",
            "usages": [
                "/chunkize (start)<action: ChunkizeStart> <radius: int> [dimension: str] [centerX: int] [centerZ: int] [shape: str] [speed: str]",
                "/chunkize (missing)<action: ChunkizeMissing> <radius: int> [dimension: str] [centerX: int] [centerZ: int] [shape: str] [speed: str]",
                "/chunkize (audit)<action: ChunkizeAudit> <radius: int> [dimension: str] [centerX: int] [centerZ: int] [shape: str]",
                "/chunkize (pause)<action: ChunkizePause>",
                "/chunkize (resume)<action: ChunkizeResume>",
                "/chunkize (cancel)<action: ChunkizeCancel>",
                "/chunkize (status)<action: ChunkizeStatus>",
                "/chunkize (config)<action: ChunkizeConfig> [speed: str]",
            ],
            "permissions": ["chunkize.command"],
        }
    }
    permissions = {
        "chunkize.command": {"description": "Allows access to /chunkize.", "default": "op"}
    }

    def on_enable(self):
        self.settings = Settings(str(self.data_folder))
        self.progressStore = ProgressStore(self.data_folder)
        self.console = Console(self.server)
        self.worker = ThreadPoolExecutor(max_workers=1, thread_name_prefix="chunkize-db")
        self.generationTask = None
        self.audit = self.audit_timer = None
        self.ready = False
        self.server.scheduler.run_task(self, self.cleanup, delay=20)
        self.logger.info("Chunkize verified persistence enabled; startup resume is disabled")

    def cleanup(self):
        clear_abandoned_areas(self)
        self.ready = True

    def on_disable(self):
        try:
            if self.generationTask is not None:
                self.generationTask.stop()
            if self.audit is not None:
                self.audit.close()
        finally:
            self.worker.shutdown(wait=False)

    def on_command(self, sender, command, args):
        if command.name != "chunkize":
            return False
        return handle_command(self, sender, args)

    def start_audit(self, state):
        plan = make_plan(state, self.settings)
        index = make_index(state["dimension"], plan)
        self.audit = DiskScan(self, index, index.coordinates, report=state)
        self.audit_timer = self.server.scheduler.run_task(
            self, lambda: self.poll_audit(index.coordinates), delay=1, period=5
        )

    def poll_audit(self, targets):
        try:
            result = self.audit.poll()
            if result is None:
                return
            self.logger.info(
                f"Coverage verified: {len(result):,}/{len(targets):,} persisted; "
                f"{len(targets) - len(result):,} missing. Report: {self.progressStore.report}"
            )
        except Exception as error:
            self.logger.error(f"Coverage audit failed: {error}")
        self.audit_timer.cancel()
        try:
            self.audit.close()
        finally:
            self.audit = self.audit_timer = None
