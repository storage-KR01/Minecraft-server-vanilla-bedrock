// Minimap 3D & Compass - behavior pack entry point. Wires the map runtime (the corner minimap), the death markers, the compass bar
// with its coordinates readout, and the Atlas book (the map, the places and the settings in one screen), with the lock of the
// inputs it needs and their recovery.
// First: the clock of the modules' evaluation (the `loaded` line).
import { LOAD_STARTED } from './atlas/load-clock.js';
import { system, world } from '@minecraft/server';
import { createActionBarBus } from './atlas/actionbar.js';
import { createStartup } from './atlas/startup.js';
import { LOG_TAG } from './atlas/log.js';
import { createAtlasMap } from './atlas/runtime.js';
import { createSavedKeys } from './atlas/saved-keys.js';
import { installRetiredKeyCleanup } from './atlas/retired-keys.js';
import { createBedReader } from './atlas/bed.js';
import { installDeathMarkers } from './atlas/deaths.js';
import { installCommands } from './atlas/commands.js';
import { installStyleSwitch } from './atlas/style.js';
import { installColorSwitch } from './atlas/color.js';
import { installModelView } from './atlas/model-view.js';
import { installLiveMap } from './atlas/live-map.js';
import { installDeathVisits } from './atlas/death-visits.js';
import { installInputRecovery } from './atlas/input-recovery.js';
import { installCompass } from './compass/controller.js';
import { installBook } from './book/install.js';
import { installBookItem } from './book/item.js';
import { createRasterCache } from './book/raster-cache.js';
import * as places from './atlas/places.js';
import { createReporter } from './atlas/report.js';
import { DIAG_EVENT, guard, setDevBuild, setReporter, tellReport } from './atlas/diag.js';
import { onPlayerScriptEvent } from './atlas/script-events.js';
import { installDev } from './dev/index.js';

/** One log line per scope every 200 ticks, so a failing subsystem cannot flood the content log; the scope table is bounded. */
const report = createReporter({ now: () => system.currentTick });
// The palette (atlas/glyph.js) reports through it too, on the game's tick.
setReporter(report, () => system.currentTick);
// The first read of the saved data, timed before any other handler reads one: the game may load the pack's whole set of world properties
// then (some 6-7 MB in the user's world, and a Watchdog spike of 958-960 ms at every join, 2026-11-16 and 17). The loaded line says it.
const firstRead = { ms: -1, kb: '?', countMs: -1 };
world.afterEvents.worldLoad.subscribe(guard('first read', () => {
    const began = Date.now();
    try { world.getDynamicProperty('icedfox_atlas:tint'); } catch { /* the time is what is measured */ }
    firstRead.ms = Date.now() - began;
    // The size too, timed on its own: the join's spike (1,050 ms with 10.2 MB saved, 2026-11-20) is told apart from the first read.
    const counting = Date.now();
    try { firstRead.kb = String(Math.round(/** @type {number} */ (world.getDynamicPropertyTotalByteCount()) / 1024)); } catch { /* unknown */ }
    firstRead.countMs = Date.now() - counting;
}, report));

// One actionbar owner: the minimap repaints it continuously, so any other message takes a
// hold window through the bus and the map resumes when it ends.
const actionBar = createActionBarBus({ now: () => system.currentTick });
// The first seconds of a session run one heavy section a tick, shared by the compass and the map (atlas/startup.js).
const startup = createStartup();
// The compass reads the saved places and deaths the map keeps.
const compass = installCompass({ world, system, places, report, startup });
// Development tools (benchmarks, probes, tick meters): installDev fills `dev` with the meters the map runtime reads when it is built.
// The release build ships a stub that does nothing, so `dev` stays as it is and the runtime takes no timestamps and keeps no meters.
const dev = { lastBar: compass.lastBar };
installDev(dev);
// A development build writes every kind of rare event (atlas/diag.js debugEvent).
setDevBuild('timing' in dev);
// The world's saved ids are listed once and kept current by the store that writes them (the minimap's chunks), so the book's captures
// never list them again. The player's bed is a marker of the map.
// Listing the world's saved ids is one native call over every property (a spike of 140 ms in the user's world, 2026-11-16): the line
// says how many and how long, each time they are listed (once a session, unless a write fails).
const savedKeys = createSavedKeys({ onList: (count, ms) => console.warn(`${LOG_TAG} saved properties listed: ${count} in ${ms} ms`) });
// What earlier builds saved and nothing reads any more is deleted in the background, after the join work.
installRetiredKeyCleanup({ world, system, savedKeys, report });
const readBase = createBedReader({ now: () => system.currentTick });
world.afterEvents.playerLeave.subscribe(guard('bed leave', ({ playerId }) => readBase.forget(playerId), report));
const atlas = createAtlasMap({ actionBar, report, dev, startup, readBase, savedKeys });
atlas.install();
installStyleSwitch({ report });
installColorSwitch({ report });
// The book switches the camera and movement off while it is open, journals what it switched off, and gives it back when it ends. Whoever is
// left locked by a crash, a reload or an earlier build gets the camera and movement back on joining.
const input = installInputRecovery({ world, system, report });
// The model view (/atlas3d:model): the game draws the world round the player as a model, the camera above it. It takes the same input
// lock as the book, so the two never overlap: using the book while it is on brings the camera back down.
const model = installModelView({ input, report });
// The saved chunks read from disk, decoded, shared by the book's captures and the live map, so neither reads again what the other read.
const coldCache = createRasterCache({ now: () => system.currentTick });
// The live map (/atlas3d:map and the Minimap Book): the whole screen is the 3D map, dragged with the mouse and zoomed with the wheel,
// redrawn while it is open. It takes the same input lock as the model view and the book.
const live = installLiveMap({ atlas, actionBar, input, coldCache, savedKeys, report, model });
const book = installBook({ atlas, compass, input, places, savedKeys, report, model, live, coldCache });
// The book item closes a live map or model view first; otherwise it opens the book of places and settings.
installBookItem({ report, open: player => {
    if (model.isActive(player)) { model.close(player); return; }
    if (live.isActive(player)) { live.close(player); return; }
    book.open(player);
} });
// The slash commands (/atlas3d:minimap, compass, coords, info, style, color, map, model, tint, marks_reset, menu) are the way every player
// changes a setting, with no cheats or operator; they are registered when the engine opens the registry at startup. The script events stay
// as aliases. /atlas3d:menu opens the book, which holds all of them.
// /atlas3d:diag prints the health report on demand (atlas/diag.js); its alias is /scriptevent icedfox_atlas:health (cheats on).
installCommands({ compass, menu: book, report, model, live, diag: atlas.diag });
onPlayerScriptEvent(DIAG_EVENT, player => tellReport(player, atlas.diag.report()), report);
installDeathMarkers({ world, places, refresh: atlas.refreshMarkers, report });
// A death retires itself when its own player, alive, comes back within 3 blocks; the map and the compass drop the marker at once.
installDeathVisits({ world, system, places, refresh: player => { atlas.refreshMarkers(player); compass.refresh(player); }, report });

const evaluated = Date.now() - LOAD_STARTED;
world.afterEvents.worldLoad.subscribe(guard('loaded line', () => console.warn(`${LOG_TAG} loaded (scripts evaluated in ${evaluated} ms; the first read of the saved `
    + `data took ${firstRead.ms} ms, ${firstRead.kb} KB saved, counted in ${firstRead.countMs} ms)`), report));
