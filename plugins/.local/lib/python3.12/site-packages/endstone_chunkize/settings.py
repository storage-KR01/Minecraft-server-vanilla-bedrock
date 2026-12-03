import os
import tomllib
from pathlib import Path

DEFAULT_MODE = "medium"
MODE_ORDER = ("light", "medium", "intense")
AREA_CHUNK_LIMIT = 10

MODE_PRESETS = {
    "light": {"cellChunks": 4, "maxActiveAreas": 1, "settleSeconds": 4, "targetMspt": 25, "flushIntervalChunks": 128},
    "medium": {"cellChunks": 6, "maxActiveAreas": 2, "settleSeconds": 4, "targetMspt": 30, "flushIntervalChunks": 256},
    "intense": {"cellChunks": 8, "maxActiveAreas": 3, "settleSeconds": 4, "targetMspt": 35, "flushIntervalChunks": 384},
}
MODE_RATES = {
    "light": "one concurrent area",
    "medium": "up to two concurrent areas",
    "intense": "up to three concurrent areas",
}


DEFAULT_CONFIG = """
[generation]
# Speed mode: light, medium or intense. Easiest to change in game with /chunkize config.
mode = "medium"
edgeMargin = 1
cellTimeoutSeconds = 60
maxRadius = 5000

[crabsmp]
# Never load, generate or touch anything within crabsmpRadius blocks of x=0 z=0.
enabled = false
crabsmpRadius = 400

[progress]
autoResume = false
logIntervalSeconds = 30

"""


def clamp(value, low, high):
    return max(low, min(high, value))


def writeMode(dataFolder, mode):
    path = os.path.join(dataFolder, "config.toml")
    lines = []
    if os.path.isfile(path):
        try:
            with open(path, "r", encoding="utf-8") as file:
                lines = file.readlines()
        except OSError:
            lines = []
    out = []
    replaced = False
    for line in lines:
        stripped = line.lstrip()
        if not replaced and (stripped.startswith("mode ") or stripped.startswith("mode=")):
            out.append(f'mode = "{mode}"\n')
            replaced = True
        else:
            out.append(line)
    if not replaced:
        rebuilt = []
        inserted = False
        for line in out:
            rebuilt.append(line)
            if not inserted and line.strip() == "[generation]":
                rebuilt.append(f'mode = "{mode}"\n')
                inserted = True
        out = rebuilt if inserted else [f'mode = "{mode}"\n', *out]
    try:
        with open(path, "w", encoding="utf-8") as file:
            file.writelines(out)
    except OSError:
        pass


class Settings:
    def __init__(self, dataFolder, override_mode=None):
        path = os.path.join(dataFolder, "config.toml")
        os.makedirs(dataFolder, exist_ok=True)
        if not os.path.isfile(path):
            with open(path, "w", encoding="utf-8") as file:
                file.write(DEFAULT_CONFIG)
        try:
            with open(path, "rb") as file:
                raw = tomllib.load(file)
        except (OSError, tomllib.TOMLDecodeError):
            raw = {}
        generation = raw.get("generation", {})
        crabsmp = raw.get("crabsmp", {})
        progress = raw.get("progress", {})
        mode = override_mode or str(generation.get("mode", DEFAULT_MODE)).lower()
        if mode not in MODE_PRESETS:
            mode = DEFAULT_MODE
        self.mode = mode
        preset = MODE_PRESETS[mode]
        self.edgeMargin = clamp(int(generation.get("edgeMargin", 1)), 1, 4)
        cellLimit = AREA_CHUNK_LIMIT - 2 * self.edgeMargin
        self.cellChunks = clamp(int(generation.get("cellChunks", preset["cellChunks"])), 1, cellLimit)
        self.maxActiveAreas = clamp(int(generation.get("maxActiveAreas", preset["maxActiveAreas"])), 1, 3)
        self.targetMspt = clamp(float(generation.get("targetMspt", preset["targetMspt"])), 10.0, 50.0)
        self.checkIntervalTicks = clamp(int(generation.get("checkIntervalTicks", 5)), 1, 200)
        self.cellTimeoutSeconds = clamp(int(generation.get("cellTimeoutSeconds", 60)), 5, 3600)
        self.settleSeconds = clamp(int(generation.get("settleSeconds", preset["settleSeconds"])), 0, 600)
        self.maxRadius = clamp(int(generation.get("maxRadius", 5000)), 16, 8000)
        self.flushIntervalChunks = clamp(int(generation.get("flushIntervalChunks", preset["flushIntervalChunks"])), 32, 1024)
        self.crabsmpMode = bool(crabsmp.get("enabled", False))
        self.crabsmpRadius = clamp(int(crabsmp.get("crabsmpRadius", 400)), 0, 1000000)
        self.backup_lock = Path(raw.get("verification", {}).get(
            "backupLock", "/var/lib/mc-bedrock-backup/backup.lock"
        ))
        self.maxAttempts = clamp(int(generation.get("maxAttempts", 3)), 1, 6)
        self.stampsPerTick = clamp(int(generation.get("stampsPerCheck", 8)), 1, 16)
        self.logIntervalSeconds = clamp(int(progress.get("logIntervalSeconds", 30)), 0, 3600)

    @property
    def exclusionRadius(self):
        return self.crabsmpRadius if self.crabsmpMode else 0


def applyMode(plugin, mode):
    writeMode(str(plugin.data_folder), mode)
    plugin.settings = Settings(str(plugin.data_folder))
    return plugin.settings
