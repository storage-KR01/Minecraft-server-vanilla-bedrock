from collections import deque
from dataclasses import dataclass
from time import monotonic

from endstone_chunkize.generation.leveldb import CoverageIndex
from endstone_chunkize.generation.plan import GenerationPlan
from endstone_chunkize.generation.progress import RateTracker
from endstone_chunkize.generation.snapshot import DiskScan
from endstone_chunkize.settings import Settings
from endstone_chunkize.util.dimensions import normalizeDimensionName
from endstone_chunkize.util.text import PREFIX, formatDuration


DIMENSIONS = {"overworld": 0, "nether": 1, "the_end": 2}
# Keep clear of natural surfaces. Nether's ceiling is mostly solid so look
# below it for air before considering the retry fallback.
MARKER_HEIGHTS = {
    "overworld": (318, 316, 312, 304, 296, 280),
    "nether": (126, 124, 120, 112, 104, 96, 88, 80, 72, 64),
    "the_end": (254, 252, 248, 240, 232, 224),
}


def touch_and_restore(block):
    original = block.data
    runtime_id = original.runtime_id
    try:
        block.set_type("minecraft:stone", False)
        return block.type == "minecraft:stone"
    finally:
        block.set_data(original, False)
        if block.data.runtime_id != runtime_id:
            raise RuntimeError(f"could not restore temporary marker at {block.x} {block.y} {block.z}")


def mark_dirty(dimension, name, coord, attempt):
    x, z = coord
    offsets = ((8, 8), (3, 3), (12, 12), (3, 12), (12, 3))
    heights = MARKER_HEIGHTS[name]
    if name == "nether" and attempt > 1:
        heights += tuple(range(60, 4, -4))
    fallback = None
    for height in heights:
        for offset_x, offset_z in offsets:
            block = dimension.get_block_at(x * 16 + offset_x, height, z * 16 + offset_z)
            block_type = block.type
            if block_type == "minecraft:air" and touch_and_restore(block):
                return True
            # Some Nether columns are solid. Reserve a plain block without an
            # inventory or block entity as a last resort on a retry.
            if name == "nether" and attempt > 1 and fallback is None and block_type == "minecraft:netherrack":
                fallback = block
    return fallback is not None and touch_and_restore(fallback)


@dataclass
class Batch:
    name: str
    required: set
    pending: deque
    deadline: float
    attempt: int
    settled_at: float = 0


def make_plan(state, settings):
    return GenerationPlan(
        state["centerX"], state["centerZ"], state["radius"], state["shape"],
        settings.cellChunks, settings.edgeMargin, state.get("exclusionRadius", settings.exclusionRadius)
    )


def make_index(dimension, plan):
    return CoverageIndex(DIMENSIONS[dimension], {coord for cell in plan.cells for coord in cell.chunkCoords()})


def clear_abandoned_areas(plugin):
    for dimension in DIMENSIONS:
        for index in range(10):
            plugin.console.run(f"execute in {dimension} run tickingarea remove chunkize{index}")


class GenerationTask:
    def __init__(self, plugin, state):
        self.plugin = plugin
        self.settings = Settings(str(plugin.data_folder), state.get("mode"))
        level_name = plugin.server.level.name
        if state.get("world", level_name) != level_name:
            raise ValueError("saved plan belongs to a different world")
        self.state = {
            "world": level_name,
            "dimension": state["dimension"], "radius": state["radius"],
            "centerX": state["centerX"], "centerZ": state["centerZ"], "shape": state["shape"],
            "exclusionRadius": state.get("exclusionRadius", self.settings.exclusionRadius),
            "mode": self.settings.mode,
        }
        self.name = self.state["dimension"]
        self.dimension = next(d for d in plugin.server.level.dimensions if normalizeDimensionName(d) == self.name)
        self.plan = make_plan(self.state, self.settings)
        self.index = make_index(self.name, self.plan)
        self.targets = self.index.coordinates
        self.persisted = set()
        self.generated = set()
        self.epoch = {}
        self.batches = {}
        self.reuse_after = {}
        self.queue = deque()
        self.failed = 0
        self.loaded = 0
        self.marked = 0
        self.epoch_retry = False
        self.epoch_size = 0
        self.scan = DiskScan(plugin, self.index, self.targets, report=self.state, only_if_complete=True)
        self.phase = "initial"
        self.scheduler = None
        self.rate = RateTracker()
        self.next_log = monotonic() + self.settings.logIntervalSeconds

    def start(self):
        self.plugin.progressStore.save(self.state)
        self.scheduler = self.plugin.server.scheduler.run_task(
            self.plugin, self.tick, delay=1, period=self.settings.checkIntervalTicks
        )

    def stop(self):
        if self.scheduler is not None:
            self.scheduler.cancel()
            self.scheduler = None
        try:
            if self.scan is not None:
                self.scan.close()
        finally:
            self.scan = None
            for batch in tuple(self.batches.values()):
                self.release(batch)
            self.batches.clear()

    def tick(self):
        try:
            self.advance()
            now = monotonic()
            if self.settings.logIntervalSeconds and now >= self.next_log and self.scheduler is not None:
                self.plugin.logger.info(" | ".join(self.status()))
                self.next_log = now + self.settings.logIntervalSeconds
        except Exception as error:
            self.suspend(f"{error}; progress retained")

    def suspend(self, message):
        try:
            self.stop()
        finally:
            self.plugin.generationTask = None
            self.plugin.logger.warning(f"Generation paused: {message}. Run chunkize resume to retry.")

    def advance(self):
        if self.scan is not None:
            persisted = self.scan.poll()
            if persisted is not None:
                self.scan = None
                self.accept_scan(persisted)
            return

        self.update_batches()
        if self.epoch_retry:
            if not any(batch.pending for batch in self.batches.values()):
                self.begin_epoch_scan()
        elif self.batches:
            self.fill_batches()
        elif self.epoch and (not self.queue or self.epoch_size >= self.settings.flushIntervalChunks):
            self.begin_epoch_scan()
        elif self.queue:
            self.fill_batches()
        else:
            self.phase = "final"
            self.scan = DiskScan(self.plugin, self.index, self.targets, report=self.state)

    def begin_epoch_scan(self):
        self.phase = "epoch"
        targets = set().union(*(coords for coords, _ in self.epoch.values()))
        self.scan = DiskScan(self.plugin, self.index, targets)

    def accept_scan(self, confirmed):
        if self.phase == "initial":
            self.persisted = confirmed
            if len(confirmed) == len(self.targets):
                self.complete(confirmed)
                return
            self.queue = deque(
                (cell_id, missing, 1) for cell_id, cell in enumerate(self.plan.cells)
                if (missing := set(cell.chunkCoords()) - confirmed)
            )
            self.rate = RateTracker(len(confirmed))
            self.phase = "generating"
            return

        if self.phase == "final":
            self.complete(confirmed)
            return

        self.persisted.update(confirmed)
        self.rate.record(len(self.persisted))
        retry = []
        for cell_id, (coords, attempt) in self.epoch.items():
            missing = coords - confirmed
            if not missing:
                continue
            if attempt >= self.settings.maxAttempts:
                self.failed += len(missing)
            else:
                retry.append((cell_id, missing, attempt + 1))
        for index, batch in tuple(self.batches.items()):
            self.release(batch)
            self.reuse_after[index] = monotonic() + 0.75
            del self.batches[index]
        self.epoch.clear()
        self.epoch_size = 0
        self.epoch_retry = False
        self.queue.extendleft(reversed(retry))
        if retry:
            self.plugin.logger.info(
                f"Persistence audit found {sum(len(coords) for _, coords, _ in retry):,} missing; retrying."
            )
        self.phase = "generating"

    def complete(self, confirmed):
        missing = len(self.targets) - len(confirmed)
        if missing:
            self.suspend(f"{len(confirmed):,}/{len(self.targets):,} persisted; {missing:,} missing after final verification")
            return
        self.stop()
        self.plugin.progressStore.clear()
        self.plugin.generationTask = None
        self.plugin.logger.info(f"Generation complete: {len(confirmed):,}/{len(self.targets):,} persisted (100% verified)")

    def fill_batches(self):
        if not self.queue or self.epoch_retry or self.epoch_size >= self.settings.flushIntervalChunks:
            return
        mspt = self.plugin.server.average_mspt
        if mspt >= self.settings.targetMspt:
            return
        retry = self.queue[0][2] > 1
        limit = self.settings.maxActiveAreas if not retry and mspt < self.settings.targetMspt * 0.8 else 1
        for area_index in range(limit):
            if area_index in self.batches or monotonic() < self.reuse_after.get(area_index, 0):
                continue
            if not self.queue or self.epoch_size >= self.settings.flushIntervalChunks:
                return
            cell_index, missing, attempt = self.queue[0]
            cell = self.plan.cells[cell_index]
            name = f"chunkize{area_index}"
            columns, rows = zip(*missing)
            margin = self.settings.edgeMargin
            min_x = max(cell.areaMinChunkX, min(columns) - margin)
            min_z = max(cell.areaMinChunkZ, min(rows) - margin)
            max_x = min(cell.areaMaxChunkX, max(columns) + margin)
            max_z = min(cell.areaMaxChunkZ, max(rows) + margin)
            lo_x, lo_z = min_x * 16, min_z * 16
            hi_x, hi_z = max_x * 16 + 15, max_z * 16 + 15
            ok, error = self.plugin.console.run(
                f"execute in {self.name} run tickingarea add {lo_x} 0 {lo_z} {hi_x} 0 {hi_z} {name} true"
            )
            if not ok:
                if not self.batches:
                    raise RuntimeError(f"could not create Chunkize ticking area: {error}")
                return
            self.queue.popleft()
            self.batches[area_index] = Batch(
                name, {(x, z) for x in range(min_x, max_x + 1) for z in range(min_z, max_z + 1)},
                deque(sorted(missing)),
                monotonic() + self.settings.cellTimeoutSeconds, attempt,
            )
            self.epoch[cell_index] = (missing, attempt)
            self.epoch_retry = retry
            self.epoch_size += len(missing)

    def release(self, batch):
        ok, message = self.plugin.console.run(f"execute in {self.name} run tickingarea remove {batch.name}")
        if not ok:
            self.plugin.logger.warning(f"Could not remove {batch.name}: {message}")

    def update_batches(self):
        if not self.batches:
            self.loaded = 0
            return
        now = monotonic()
        loaded = {(chunk.x, chunk.z) for chunk in self.dimension.loaded_chunks}
        self.loaded = sum(coord in loaded for batch in self.batches.values() for coord in batch.pending)
        budget = self.settings.stampsPerTick
        for index, batch in tuple(self.batches.items()):
            if not batch.required.issubset(loaded):
                batch.settled_at = 0
                if now < batch.deadline:
                    continue
                self.release(batch)
                self.reuse_after[index] = now + 0.75
                del self.batches[index]
                continue
            if not batch.settled_at:
                batch.settled_at = now
                continue
            if now - batch.settled_at < self.settings.settleSeconds + (batch.attempt - 1) * 4:
                continue
            while budget and batch.pending:
                coord = batch.pending.popleft()
                self.generated.add(coord)
                if mark_dirty(self.dimension, self.name, coord, batch.attempt):
                    self.marked += 1
                budget -= 1
            # Keep retry tickets pinned until save query has verified the wave.
            if not batch.pending and batch.attempt == 1:
                self.release(batch)
                self.reuse_after[index] = now + 0.75
                del self.batches[index]

    def status(self):
        speed = self.rate.per_second()
        total = len(self.targets)
        persisted = len(self.persisted)
        # Reserve the literal 100% for completion after the full final audit.
        percent = min(99.99, persisted * 100 / total) if total else 0
        eta = formatDuration((total - persisted) / speed) if speed > 0 else "warming up"
        phase = self.scan.status if self.scan is not None else self.phase
        return [
            f"{self.name} {self.settings.mode}: {percent:.2f}% persisted ({persisted:,}/{total:,})",
            f"Loaded pending: {self.loaded}; generation-ready: {len(self.generated):,}; marked: {self.marked:,}; active areas: {len(self.batches)}; exhausted: {self.failed:,}",
            f"{phase}; attempt {max((attempt for _, attempt in self.epoch.values()), default=1)}; {speed:.1f} persisted chunks/s, ETA {eta}",
        ]
