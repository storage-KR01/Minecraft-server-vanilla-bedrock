from endstone import Player

from endstone_chunkize.generation.task import GenerationTask
from endstone_chunkize.settings import MODE_PRESETS, applyMode
from endstone_chunkize.util.dimensions import normalizeDimensionName
from endstone_chunkize.util.text import PREFIX


def parse_region(plugin, sender, args):
    radius = int(args[0])
    if not 16 <= radius <= plugin.settings.maxRadius:
        raise ValueError(f"radius must be 16–{plugin.settings.maxRadius} blocks")
    location = sender.location if isinstance(sender, Player) else None
    dimension = normalizeDimensionName(args[1] if len(args) > 1 else location.dimension if location else "overworld")
    if dimension is None:
        raise ValueError("use overworld, nether or the_end")
    center_x = int(args[2]) if len(args) > 2 else location.block_x if location else 0
    center_z = int(args[3]) if len(args) > 3 else location.block_z if location else 0
    if max(abs(center_x), abs(center_z)) + radius + 160 >= 30_000_000:
        raise ValueError("region and its chunk margin must fit inside the Bedrock world boundary")
    shape = args[4].lower() if len(args) > 4 else "square"
    mode = args[5].lower() if len(args) > 5 else plugin.settings.mode
    if shape not in ("square", "circle") or mode not in MODE_PRESETS:
        raise ValueError("choose square or circle and light, medium or intense")
    return {
        "dimension": dimension, "centerX": center_x, "centerZ": center_z,
        "radius": radius, "shape": shape, "mode": mode,
        "exclusionRadius": plugin.settings.exclusionRadius,
    }


def handle_command(plugin, sender, args):
    if not args:
        return False

    def reply(message):
        sender.send_message(f"{PREFIX}{message}")

    action, *params = args
    task = plugin.generationTask
    try:
        if action == "status":
            if task is not None:
                for line in task.status():
                    reply(line)
            elif plugin.audit is not None:
                reply(f"Coverage audit: {plugin.audit.status}")
            elif plugin.progressStore.load() is not None:
                reply("Saved plan is paused. Run chunkize resume to recheck disk coverage and continue.")
            else:
                reply("No generation task is running.")
        elif action == "config":
            if params:
                if params[0].lower() not in MODE_PRESETS:
                    raise ValueError("choose light, medium or intense")
                applyMode(plugin, params[0].lower())
            reply(f"Default speed: {plugin.settings.mode}. A saved plan keeps its own speed.")
        elif action == "pause":
            if task is None:
                raise ValueError("no generation task is running")
            task.stop()
            plugin.generationTask = None
            reply("Generation paused. Use chunkize resume to continue.")
        elif action == "cancel":
            if task is not None:
                task.stop()
                plugin.generationTask = None
            plugin.progressStore.clear()
            reply("Generation plan cleared. Saved terrain is kept.")
        elif action in ("start", "missing", "resume", "audit"):
            if not plugin.ready:
                raise ValueError("startup ticking-area cleanup is still running")
            if task is not None or plugin.audit is not None:
                raise ValueError("a generation or audit is already running")
            saved = plugin.progressStore.load()
            if action == "resume":
                if saved is None:
                    raise ValueError("no saved plan to resume")
                state = saved
            else:
                if not params:
                    return False
                if action != "audit" and saved is not None:
                    raise ValueError("resume or cancel the saved plan before starting another one")
                state = parse_region(plugin, sender, params)
            if action == "audit":
                plugin.start_audit(state)
                reply("Checking a Bedrock save snapshot. Coverage will be written to coverage.json.")
            else:
                task = GenerationTask(plugin, state)
                if not task.targets:
                    raise ValueError("the region contains no eligible chunks")
                task.start()
                plugin.generationTask = task
                reply(f"{len(task.targets):,} target chunks. Checking disk first; only missing chunks will be processed.")
        else:
            return False
    except (OSError, RuntimeError, ValueError, StopIteration) as error:
        reply(str(error))
    return True
