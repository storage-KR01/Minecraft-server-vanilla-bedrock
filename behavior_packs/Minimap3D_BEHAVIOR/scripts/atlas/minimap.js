// The minimap service. One interval drives everything for every player:
// scan a little, flush a little, and repaint only when the view actually
// changed. Painting is deliberately rare (moved cell, turned octant, fresh
// terrain or a keep-alive refresh) and a frame identical to the last one sent
// is never rewritten: a standing player costs almost nothing and the map stops
// flashing like it fully reloaded every couple of seconds.
import { system, world } from '@minecraft/server';
import { chunkKey, createStore, GRID_PREVIEW_SAMPLES, SAVE_EVERY_MS } from './store.js';
import { BACKGROUND_TICK_COLUMNS, BACKGROUND_TICK_MS, URGENT_TICK_COLUMNS, URGENT_TICK_MS, createScanner } from './scanner.js';
import { chunkReach, dressLines, maskLines, resolveChunk } from './view.js';
import { angledSource } from './angled-job.js';
import { ANGLED_TILT, reliefTilt } from './angled.js';
import { CLOUD_BACKGROUND, packRgb } from './angled-light.js';
import { unexploredGlyphs } from './unexplored.js';
import { DROP_BLOCKS, RISE_BLOCKS, overlaps, windowTiles } from './live-tiles.js';
import { createTileView } from './tile-view.js';
import { glyph } from './glyph.js';
import { advanceReference, AIRBORNE_BLOCKS, groundAt, heldReference } from './ground.js';
import { blockColors } from './block-colors.js';
import { extraBlockColors } from './block-colors-extra.js';
import { encode, octant } from './wire.js';
import { DEFAULT_HUD_STYLE, hudStyle } from './style.js';
import { DEFAULT_HUD_COLOR, effectiveHudColor, hudColor } from './color.js';
import { minimapEnabled } from './settings.js';
import { BAND_FALLBACK_BLOCKS, isUnloadedError, scanOrigin, surfaceLayer } from './scan.js';
import { cachedTintEnabled } from './tint.js';
import { CHUNK } from './raster.js';
import { heightRangeOf } from './layers.js';
import { MINIMAP_COLS, MINIMAP_ROWS } from './minimap-layout.js';
import { snapshot, forgetSnapshot } from './snapshot.js';
import { playersNow } from './players-tick.js';
import { LOG_TAG } from './log.js';
import { tickProfile, withinTick } from './tick-profile.js';
import { createFrameKit } from './minimap-frame.js';
import { cachedLookaheadEnabled, createLookahead } from './lookahead.js';
import { createMinimapLog, LOG_TICKS, WAITING_TICKS } from './minimap-log.js';
import { quiet } from './diag.js';
import { lightPhaseNow, sunShadows } from './light-phase.js';

// A 96x96 grid (see minimap-layout.js, shared with the HUD) of the 3D view (angled.js), put together from tiles of the world (atlas/
// tile-view.js, the live map's engine) drawn by terrain jobs spread over ticks. maskLines turns the cells outside the frame's shape into
// the transparent hole glyph, once a frame, dressLines stamps the markers on a copy, and the HUD draws its frame over the edge.
export { MINIMAP_COLS, MINIMAP_ROWS, LOG_TICKS, WAITING_TICKS };
/** The minimap shows one block a cell: the 96 x 96 blocks of "se ve muy poca zona" (2026-11-14), drawn at two blocks a cell until
 *  "deberias aumentar los pixeles que se pintan" (2026-11-15), now with four times the cells. The scanner still reaches its 2-block grid
 *  stage first (scanner.js GRID_SAMPLES, drawn as 2 x 2 blocks), so the view fills in as fast and then sharpens column by column. */
export const MINIMAP_SCALE = 1;
/** The entity query's range in blocks: past the corners of the square view (half its side times √2) at MINIMAP_SCALE. */
export const ENTITY_RANGE = Math.ceil(Math.max(MINIMAP_COLS, MINIMAP_ROWS) / 2 * MINIMAP_SCALE * Math.SQRT2) + 1;
/** Screen rows per block of height at one block a cell: 0.5 read as a flat map on gentle land in game (2026-11-13), 0.75 stands the
 *  land up like the book's. */
export const MINIMAP_TILT = 0.75;
/** The relief at the minimap's scale: MINIMAP_TILT less as a cell spans more blocks (angled.js reliefTilt); at one block a cell, 0.75. */
const TILT = MINIMAP_TILT * reliefTilt(MINIMAP_SCALE) / ANGLED_TILT;
/** The source rows a tile job reads past its tiles (live-tiles.js DROP_BLOCKS and RISE_BLOCKS at the minimap's relief): land 35 blocks
 *  under the reference still reaches the top of a tile, a peak 44 blocks over it the bottom. */
export const MINIMAP_MARGINS = Object.freeze({ north: Math.ceil(DROP_BLOCKS * TILT), south: Math.ceil(RISE_BLOCKS * TILT) });
/** The cells of a frame. */
const WINDOW = Object.freeze({ cols: MINIMAP_COLS, rows: MINIMAP_ROWS });
/** The tiles kept per player: the 16 a frame covers and the ring of 20 round it, with room for a turn back. */
export const MINIMAP_TILE_CAP = 64;
/** A reference this many blocks from the one a player's tiles were drawn with draws them anew; within it a climb or a fall reads the same
 *  tiles moved by whole rows (angled.js: another reference only moves every top by a whole number of rows). */
export const REBASE_BLOCKS = 16;
/** The tile sets a player left (another band, or a reference past REBASE_BLOCKS) kept to take back: in the Nether a walk over its rough
 *  floor moves the band up and down, and every move drew the whole minimap anew from nothing (2026-11-16: "el Nether... mucho peor",
 *  "cambiamos de sección, tarda muchísimo en cargar"). A set taken back reads the store's changes since it was left. */
export const PARKED_SETS = 3;
/** The script time the tile work of a tick may take (Date.now ms) and the rows of a job's view one step does: a 3 x 2 tile job is a few
 *  ticks of it. A whole 48 x 48 frame, drawn again at every cell moved, was 2.1 ms in an interpreter and about five times that in game. */
// 12 since 2026-11-19 (8 since 2026-11-17, 6 the day before, 3 before that), with the tick target (tick-profile.js TICK_TARGET_MS):
// faster painting ("DEBES AUMENTAR LA VELOCIDAD DE PINTADO MUCHISIMO MAS").
export const TILE_BUDGET_MS = 12;
/** The least script a tick's tile work gets: the tiles take what the scan and the store left of the tick's target (tick-profile.js
 *  TICK_TARGET_MS), up to TILE_BUDGET_MS, and this much at least so a job always moves on. */
export const MIN_TILE_MS = 1;
/** The scan's urgent budget while nobody sees the minimap (the live map holds the actionbar, or the minimap is off): the live map's 6 ms
 *  and the scan's 3.5 held the game at 10 to 17 ms a tick after a flight (2026-11-16). The land is still read, more slowly. */
export const HELD_SCAN_MS = 3;
/** For BURST_TICKS after a layer or dimension change, the urgent scan has BURST_SCAN_MS of a tick instead of URGENT_TICK_MS: the whole view
 *  is to be read again, and while it is the picture is the dark ground of an unread band (2026-11-20, the user: "al cambiar de capa ...
 *  PARA QUE SEA AUN MAS RAPIDO"). Only while the tier is urgent: once the view is read the scan is back to its background budget. */
export const BURST_TICKS = 20;
export const BURST_SCAN_MS = 16;
/** Rows of a job's view a step does: one, so a tick overshoots its budget by a fraction of a millisecond, not a step of several ms. */
export const TILE_STEP_ROWS = 1;
/** The store's changes are read this often, per player; the tiles over the chunks that changed are then out of date. */
export const CHANGE_TICKS = 4;
/** A cell of a tile not drawn yet: the slate under the clouds of unexplored land (angled-light.js CLOUD_BACKGROUND), so a view still
 *  loading reads as land to come, never as terrain, and its rows are one repeat of a glyph. */
export const TILE_FILL = glyph(packRgb(CLOUD_BACKGROUND));
// World sampling is bounded by a tiered budget (scanner.js): an urgent tick (the visible area is incomplete, the layer changed,
// a teleport) gets URGENT_TICK_MS and URGENT_TICK_COLUMNS, a background tick BACKGROUND_TICK_MS and BACKGROUND_TICK_COLUMNS.
// Scanning shares the tick with bounded hydration and one renderer.
/** The chunks scanned round each player: the view's 48 blocks each side, the rows north of it the 3D view reads, and (6 since 2026-11-16)
 *  the land round it the ticking area around the player loads (lookahead.js SURROUND_RADIUS), so the live map has a wide band of land. */
export const SCAN_RADIUS = 6;
/** A frame is written at most every RENDER_MIN_TICKS (ten frames a second). A sprint moves the view a cell every 3.6 ticks: at four
 *  ticks a frame it went a cell, then two, then one (18 frames of two cells in 30 s, the jerks of the user's run, 2026-11-15); at two
 *  every frame moves one cell. A frame is put together from tiles already drawn (string slices), not drawn whole as on 2026-11-13, when
 *  a frame every two ticks held the Watchdog at 10-13 ms. The tiles fresh terrain made out of date are drawn again in a round at most every TERRAIN_REFRESH_TICKS: the
 *  jobs of the 16 tiles of the view read eight times the cells of the whole 48 x 48 frame that was drawn every 16 ticks, and at 32 it costs
 *  about what it did while the scanner fills the land round a walking player (interpreter, 2026-11-15: 0.49 ms a tick against 0.46; at
 *  16, 0.66). */
export const RENDER_MIN_TICKS = 2;
export const TERRAIN_REFRESH_TICKS = 32;
/** The markers are looked at again at this cadence while nothing else changes. */
export const REFRESH_TICKS = 8;
// An unchanged frame is not rewritten on every paint, but a long keep-alive
// still resends it now and then: if another actionbar message replaces the bar
// while nothing changes, the map must come back on its own. It is also the longest gap between two sends of a frame still wanted: the
// HUD keeps the last frame one and a half times as long (RP/ui/hud_screen.json atlas_hold_then_clear, 6 s; tests/atlas-ui.test.js
// ties the two), so a frame never clears between two sends.
export const SEND_KEEPALIVE_TICKS = 80;
// A refresh that finds nothing changed (same terrain revision, layer, facing, crouch and markers) skips the dressing
// and the frame compare entirely and backs the next check off to this many ticks; any repaint resets the backoff to
// REFRESH_TICKS. A mob entering the view is therefore drawn within IDLE_CHECK_TICKS (the entity cache refreshes on
// the check), and refreshMarkers still repaints on the next tick.
// 8 since 2026-11-20 (20 before): a mob coming into the view of a player who stands still showed up to a second late.
export const IDLE_CHECK_TICKS = 8;
export const FLUSH_BUDGET = 1;
/** Ticks the feet must stay on a candidate band before the minimap shows it (see refreshOrigin): a fast climb or fall changed the
 *  band at every origin sample and the picture turned into mixed squares until the player settled. */
// 4 since 2026-11-20 (10 before): two origin samples in a row (ORIGIN_TICKS) that agree. A fall through the bands changes them every tick
// or two and still switches once, when it ends; walking down a cave the band showed 10 to 20 ticks after the feet reached it.
export const BAND_SWITCH_TICKS = 4;
/** A move of more than this many blocks between two origin samples is a teleport: its band is shown at once. */
export const TELEPORT_BLOCKS = 64;
/** The join warm-up: for `ticks` ticks after the script loads or a player joins, every per-tick cost is capped lower so
 *  the first seconds do not stack a full paint every 2 ticks, a full scan budget and dozens of saved-chunk reads on top of the
 *  game's own join work (the Watchdog flagged a 10 ms average for 3 s in game). `rays` and `chunkReads` cap the scanner
 *  and the hydration together, `paintTicks` is the least spacing of two minimap paints, `tileMs` the script time of a tick's tile work
 *  (TILE_BUDGET_MS after it), and the store does not flush (no world property enumeration to count it) until the warm-up ends. */
export const JOIN_WARMUP = Object.freeze({ ticks: 60, rays: 32, chunkReads: 6, paintTicks: 4, tileMs: 2 });
// While the HUD has gaps, reserve scan turns as well as paint turns: a moving view keeps uncovering tiles.
/** The part of the markers a frame shows: their cell, icon and stamp. Two lists with the same signature dress the
 *  same 1:1 view identically (the minimap's view origin is a whole cell).
 *  @param {import('./view.js').Marker[]|undefined} markers @returns {string} */
function markerSignature(markers) {
    if (!markers?.length) return '';
    let out = '';
    for (const marker of markers) {
        out += `${Math.floor(marker.x)},${Math.floor(marker.z)},${marker.icon ?? ''},${marker.stamp ?? ''},${marker.size ?? ''},${marker.packed ?? ''};`;
    }
    return out;
}
/** The chunks a tile job reads, resolved once when it starts (RAM only: saved chunks come in through the store's bounded hydration), so
 *  the job takes them from `resolved` instead of compositing every layer of a chunk again for every row.
 *  @param {import('./view.js').GridOptions} options the source grid (angled-job.js angledSource)
 *  @returns {Map<string,{raster:import('./raster.js').Raster|undefined}>} by "cx,cz" */
function resolveSources(options) {
    const x = options.centerX - (options.cols >> 1) * options.scale;
    const z = options.centerZ - (options.rows >> 1) * options.scale;
    const minX = Math.floor(x / CHUNK), minZ = Math.floor(z / CHUNK);
    const maxX = Math.floor((x + (options.cols - 1) * options.scale) / CHUNK);
    const maxZ = Math.floor((z + (options.rows - 1) * options.scale) / CHUNK);
    /** @type {Map<string,{raster:import('./raster.js').Raster|undefined}>} */ const sources = new Map();
    for (let cz = minZ; cz <= maxZ; cz++) for (let cx = minX; cx <= maxX; cx++) {
        sources.set(`${cx},${cz}`, { raster: resolveChunk(options.store, options.dimensionId, options.layerY, options.fallbacks ?? [], cx, cz, false, true, true) });
    }
    return sources;
}
/** What a development build may hand the minimap to watch its ticks (dev/tick-meter.js): the wall time of each tick's `scan`,
 *  `store` (hydration and flush) and `minimap` (everything else) sections, and optionally the scan tier of the tick, why it was urgent
 *  and what the incomplete visible chunks were doing. The release build hands it nothing, and the minimap then takes no timestamps and
 *  keeps no diagnosis.
 *  @typedef {{record:(section:string, ms:number)=>void, tier?:(name:string)=>void, urgentBy?:(reasons:{fast:boolean,hold:boolean,visible:boolean})=>void,
 *  incomplete?:(states:{progress:number,skipped:number,abandoned:number,other:number})=>void}} TickTiming */
/** @param {object} deps
 *  @param {ReturnType<import('./actionbar.js').createActionBarBus>} deps.actionBar
 *  @param {(scope:string, error:unknown)=>void} deps.report
 *  @param {(player:import('@minecraft/server').Player)=>import('./view.js').Marker[]} [deps.markersOf]
 *  @param {(player:import('@minecraft/server').Player)=>boolean} [deps.pinsOf]
 *  @param {import('./saved-keys.js').SavedKeys} [deps.savedKeys]
 *  @param {typeof JOIN_WARMUP|null} [deps.warmup] the join warm-up caps; null runs at the full budget from the first tick
 *  (unit tests of the steady state)
 *  @param {TickTiming} [deps.timing] Date.now() pairs only, nothing allocated per tick
 *  @param {ReturnType<typeof import('./startup.js').createStartup>|null} [deps.startup] the startup window shared with the compass (atlas/startup.js): while it is open at most one
 *  heavy section runs in a tick and the tile work runs at the warm-up's budget; null (unit tests of the steady state) runs every section every tick as before */
export function createMinimap({ actionBar, report, markersOf, pinsOf, warmup = JOIN_WARMUP, timing, startup = null, savedKeys }) {
    let lastScanTier = 'urgent';
    const store = createStore(world, { onWarn: report, onInfo: (scope, text) => console.log(`${LOG_TAG} ${scope}: ${text}`), savedKeys,
        saveEveryMs: SAVE_EVERY_MS, keepExplored: true });
    /** The land ahead of each moving player, loaded by a small ticking area (lookahead.js). The manager is read at the first update (the
     *  game refuses it while the scripts load), and the areas a previous session left go then. */
    const lookahead = createLookahead({ manager: () => world.tickingAreaManager, enabled: cachedLookaheadEnabled(world), report });
    /** The dimensions by id, asked of the world once each (the scanner asked every 16 columns). @type {Map<string, import('@minecraft/server').Dimension>} */
    const dimensionsById = new Map();
    const scanner = createScanner({
        store, report,
        getDimension: id => {
            let d = dimensionsById.get(id);
            if (d !== undefined) { stats.dimensionHits++; return d; }
            stats.dimensionMisses++;
            if ((d = world.getDimension(id))) dimensionsById.set(id, d);
            return d;
        },
        now: () => Date.now(),
        tick: () => system.currentTick,
        tint: cachedTintEnabled(world),
        viewHalf: Math.max(MINIMAP_COLS, MINIMAP_ROWS) * MINIMAP_SCALE / 2,
        diagnose: Boolean(timing?.urgentBy || timing?.incomplete),
    });
    /** `text` is the last frame written and `signature` what it was dressed from (`viewSignature` is the same without the tiles' generation:
     *  what the dressing itself depends on); `cellX` and `cellZ` are the view's cell among the tiles and `flatZ` the player's own row (the
     *  dressing's: a climb moves the one, a step north the other); `idleTick` is the last refresh that found nothing to repaint (the backoff
     *  of the idle check).
     *  @type {Map<string,{cellX:number, cellZ:number, flatZ:number, facing:number, sneak:boolean, style:import('./style.js').HudStyle, color:import('./color.js').HudColor, tick:number, sentTick:number, idleTick:number, text?:string, signature?:string, viewSignature?:string}>} */
    const state = new Map();
    /** Work counters for diagnostics and tests: frames dressed, masks stamped on a frame's rows (maskLines), and frames written, tile
     *  jobs started and tiles drawn, and the heavy sections the startup window ran (origin probes, scan steps, paints with their tile work). */
    const stats = { dressed: 0, masks: 0, sent: 0, tileJobs: 0, tiles: 0, tileMs: 0, worstTileMs: 0, startupOrigin: 0, startupScan: 0, startupPaint: 0,
        setsMade: 0, setsReused: 0, refMoves: 0, wholeRedraws: 0,
        /** The tiles drawn by why their job ran (tile-view.js): none on screen yet, a chunk landed under its clouds, out of date, ahead. */
        tilesByWhy: { missing: 0, reveal: 0, stale: 0, ahead: 0 },
        /** The tiles with nothing in reach filled with their unexplored land without a job (tile-view.js fillEmpty). */
        tilesFilled: 0,
        /** The chunks read whose tiles were drawn again within their own land's reach (readChanges). */
        touchFitted: 0,
        /** For diag.js: pictures composed, keep-alives, the longest wait between two frames on screen (ticks), frames by style, lookups. */
        composed: 0, keepAlive: 0, worstGap: 0, byStyle: { atlas: 0, vanilla: 0, vanilla_round: 0 }, dimensionHits: 0, dimensionMisses: 0 };
    /** The minimap's lines in the content log (minimap-log.js): one every LOG_TICKS while it draws anything, and in a development build
     *  the view's chunks not drawable yet and how long each layer change left them so. */
    const log = createMinimapLog({ stats, store, scanner, lookahead, timing, scale: MINIMAP_SCALE, openGap: tick => openGap(tick) });
    /** The tiles of a player's picture: one dimension, layer and set of fallback bands (`key`), all drawn with one reference height
     *  (`base`, the ground under the player when the set was made); the store revision whose changes it last read and when; `generation`
     *  counts the jobs that finished and `fresh` says one did since the last frame was put together.
     *  @typedef {{key:string, dimensionId:string, layerY:number, fallbacks:number[], base:number, tileView:import('./tile-view.js').TileView,
     *  revision:number, checkTick:number, generation:number, fresh:boolean}} TileSet */
    /** @type {Map<string, TileSet>} */
    const tileSets = new Map();
    let tileCursor = 0;
    /** Join warm-up (JOIN_WARMUP): the players seen since they joined, the first tick the service ran and the tick the
     *  last join's warm-up ends. @type {Set<string>} */
    const joined = new Set();
    /** @type {Map<string,number>} Per join, briefly finish one real grid at the player's feet
     * before fanning out. Never paint a synthetic terrain frame or raise the scan budget. */
    const firstGridUntil = new Map();
    /** @type {number|undefined} */ let loadTick;
    let warmUntil = -Infinity;
    /** @param {number} tick */
    const warming = tick => warmup !== null && (tick < warmUntil || loadTick === undefined || tick < loadTick + warmup.ticks);
    /** The undressed picture of the last frame painted per player, the set and view it was put together from, the player's own cell and
     *  reference then, and how many of its tiles were not drawn yet. It is kept while the view and its tiles stay the same, and it fills
     *  the tiles a new view misses, moved to where that view is. Cleared with the player state and on a minimap disable. `masked` is a copy
     *  of its rows with the holes of the mask `maskShape` (the style's), stamped once and dressed on every repaint of the frame.
     *  @type {Map<string,{lines:string[], set:TileSet, view:import('./live-tiles.js').LiveView, flatX:number, flatZ:number, ref:number, missing:number, masked?:string[], maskShape?:'circle'|'rounded'}>} */
    const frames = new Map();
    /** Last encoded glyph frame sent per player. The actionbar
     *  is only rewritten when rows, facing octant or crouch zoom really changed:
     *  an identical keep-alive frame made the minimap look like it reloaded every
     *  couple of seconds (native feedback, P15). Cleared with the rest of the
     *  player state.
     *  @type {Map<string,string>} */
    const sent = new Map();
    // The ray origin follows the player: the world top in the open air, just
    // above them underground (caves, and whole dimensions under a ceiling).
    /** @type {Map<string,number>} */
    const origin = new Map();
    /** @type {Map<string,number>} */
    const originTick = new Map();
    /** The cave bands each player left in this dimension, most recent first (a handful): what a new band draws while its own chunks
     *  are still being scanned (`bandFallbacks`). Cleared with the origin on a dimension change.
     *  @type {Map<string,number[]>} */
    const leftBands = new Map();
    /** The tick the scan's burst after a layer or dimension change ends (BURST_TICKS). */
    let burstUntil = -Infinity;
    const LEFT_BANDS = 4;
    /** The band a player's feet moved to and the tick it was first seen: shown once the next sample (BAND_SWITCH_TICKS later) agrees.
     *  @type {Map<string,{band:number,tick:number}>} */
    const pendingBand = new Map();
    /** Where each player stood at the last origin sample, to tell a teleport from a fall. @type {Map<string,{x:number,y:number,z:number}>} */
    const sampledAt = new Map();
    // Every 4 ticks since 2026-11-20 (10 before): a cave entered, a teleport or a band settled on waited up to 10 ticks before the scan and
    // the picture moved to it, as long as the new band then took to draw (the bench: 10 ticks to see the change, 4 to 7 to draw it). A
    // sample is a getTopmostBlock and a block or two.
    const ORIGIN_TICKS = 4;
    let paintCursor = 0;
    let originCursor = 0;
    /** @type {Map<string,string>} */ const dimensions = new Map();
    /** Velocity follows observed displacement, never the camera direction.
     * Teleports reset prediction instead of aiming a scan hundreds of blocks away.
     * @type {Map<string,{x:number,z:number,tick:number,dimension:string,vx:number,vz:number}>} */
    const motion = new Map();
    /** @param {import('@minecraft/server').Player} player */
    function movement(player) {
        const now = snapshot(player);
        const tick = system.currentTick, {x, z} = now.location, dimension = now.dimensionId;
        const previous = motion.get(player.id);
        const dt = previous ? tick - previous.tick : 0;
        let vx = 0, vz = 0;
        if (previous && dimension === previous.dimension && dt > 0 && dt <= 20) {
            const dx = x - previous.x, dz = z - previous.z;
            if (Math.hypot(dx, dz) <= 4 * dt) {
                vx = previous.vx * 0.35 + dx / dt * 0.65;
                vz = previous.vz * 0.35 + dz / dt * 0.65;
            }
        }
        motion.set(player.id, {x, z, tick, dimension, vx, vz});
        return {x: vx, z: vz};
    }
    /** The layer both the scanner and the painter use: the player's origin, or
     *  the dimension fallback before the first sample lands.
     *  @param {import('@minecraft/server').Player} player @returns {number} */
    function layerOf(player) {
        const layer = origin.get(player.id);
        return layer !== undefined ? layer : surfaceLayer(snapshot(player).dimension);
    }
    /** Points the scanner at the player: the chunks round them, as far as their view reaches (48 blocks each side and a chunk more for the
     *  rows north of it the 3D view reads), on the layer the painter draws; its visible chunks reach the 2-block grid before any of them is
     *  read whole, so the view fills in first and sharpens after. The staged startup tick and the steady tick both focus here.
     *  @param {import('@minecraft/server').Player} player @param {import('./snapshot.js').PlayerSnapshot} snap
     *  @param {{x:number, z:number}} location */
    function focus(player, snap, location) {
        const moving = movement(player);
        const layer = layerOf(player), cx = Math.floor(location.x / CHUNK), cz = Math.floor(location.z / CHUNK);
        const until = firstGridUntil.get(player.id);
        if (until !== undefined && system.currentTick < until && !store.peekWholeKey(chunkKey(snap.dimensionId, layer, cx, cz))
            && (store.peekPreviewKey(chunkKey(snap.dimensionId, layer, cx, cz))?.samples ?? 0) < GRID_PREVIEW_SAMPLES) {
            scanner.center(player.id, snap.dimensionId, cx * CHUNK + 8, cz * CHUNK + 8, 0, layer, undefined, 4, true);
        } else {
            firstGridUntil.delete(player.id);
            scanner.center(player.id, snap.dimensionId, location.x, location.z, SCAN_RADIUS, layer, moving,
                Math.max(MINIMAP_COLS, MINIMAP_ROWS) * MINIMAP_SCALE / 2, true);
        }
        try {
            lookahead.update(player.id, { dimension: snap.dimension, dimensionId: snap.dimensionId, x: location.x, z: location.z,
                vx: moving.x, vz: moving.z, tick: system.currentTick });
        } catch (error) { report('minimap lookahead', error); }
    }
    /** @param {import('@minecraft/server').Player} player */
    function refreshOrigin(player) {
        const now = system.currentTick;
        const current = snapshot(player);
        if (dimensions.get(player.id) !== current.dimensionId) {
            origin.delete(player.id);
            leftBands.delete(player.id);
            pendingBand.delete(player.id);
            sampledAt.delete(player.id);
            originTick.delete(player.id);
            frames.delete(player.id);
            tileSets.delete(player.id);
            parkedSets.delete(player.id);
            if (dimensions.has(player.id)) burstUntil = now + BURST_TICKS;
            dimensions.set(player.id, current.dimensionId);
        }
        if (now - (originTick.get(player.id) ?? -1000) < ORIGIN_TICKS) return;
        originTick.set(player.id, now);
        let next;
        try {
            next = scanOrigin(current.dimension, current, origin.get(player.id));
        } catch (error) {
            // Just after a teleport the chunk over the player is not loaded yet: the origin is read again in ORIGIN_TICKS.
            if (!isUnloadedError(error)) report('minimap origin', error);
            return;
        }
        // The origin is also the cache layer: chunks sampled at another layer
        // stay cached under their own key, so moving between the surface and a
        // cave never invalidates the terrain already scanned.
        const held = origin.get(player.id);
        const here = current.location, last = sampledAt.get(player.id);
        sampledAt.set(player.id, { x: here.x, y: here.y, z: here.z });
        // The surface origin sits two blocks under the build limit (scan.js scanOrigin); every other origin is a cave band.
        const surfaceY = surfaceLayer(current.dimension);
        if (held !== undefined && held !== next && held < surfaceY && next < surfaceY) {
            // Band to band only: keep showing the current band until the feet have stayed on the new one for BAND_SWITCH_TICKS (two
            // samples agree). Entering or leaving a cave is one clear change and shows at once: debounced, the surface stayed drawn
            // for up to 20 ticks inside the cave. A teleport, the first origin and a dimension change (no held band) switch at once.
            const teleported = last !== undefined && Math.hypot(here.x - last.x, here.y - last.y, here.z - last.z) > TELEPORT_BLOCKS;
            const pending = pendingBand.get(player.id);
            if (!teleported && !(pending?.band === next && now - pending.tick >= BAND_SWITCH_TICKS)) {
                if (pending?.band !== next) pendingBand.set(player.id, { band: next, tick: now });
                return;
            }
        }
        pendingBand.delete(player.id);
        if (held !== undefined && held !== next) {
            const left = [held, ...(leftBands.get(player.id) ?? []).filter(band => band !== held && band !== next)];
            leftBands.set(player.id, left.slice(0, LEFT_BANDS));
            burstUntil = now + BURST_TICKS;
            log.layerChanged(player.id, held, next, now);
        }
        origin.set(player.id, next);
    }
    /** The layers a view of this band falls back to cell by cell while its own chunks are incomplete: the bands the player left
     *  within BAND_FALLBACK_BLOCKS, nearest first. Only cave bands take part; the surface layer and the bands of a different place
     *  would draw terrain that reads as an error (images/12.png, 2026-10-15).
     *  @param {string} playerId @param {number} layerY @param {number} max the dimension's height limit @returns {number[]} */
    function bandFallbacks(playerId, layerY, max) {
        const left = leftBands.get(playerId);
        if (!left?.length || layerY >= max - 2) return [];
        return left.filter(band => band < max - 2 && Math.abs(band - layerY) <= BAND_FALLBACK_BLOCKS)
            .sort((a, b) => Math.abs(a - layerY) - Math.abs(b - layerY));
    }
    /** The ground the 3D minimap draws at its own row, per player: the block under their feet, or the ground under them while they fly
     *  (ground.js heldReference), held through REF_HOLD_BLOCKS standing and REF_HOLD_FLYING flying or the layer changes, so a jump, a step or a tree does not shift
     *  the whole map a row. @type {Map<string, {dimensionId:string, layerY:number, ref:number, target:number, tick:number, bx:number, by:number, bz:number, revision:number}>} */
    const groundRefs = new Map();
    /** @param {import('@minecraft/server').Player} player @param {string} dimensionId @param {number} layerY
     *  @param {import('@minecraft/server').Vector3} location the player's, from this tick's snapshot (snapshot.js: one native read a tick)
     *  @returns {number} */
    function groundRef(player, dimensionId, layerY, location) {
        const bx = Math.floor(location.x), by = Math.floor(location.y), bz = Math.floor(location.z);
        const held = groundRefs.get(player.id);
        // The ground is looked up again only when the player stands on another block or the store changed.
        const same = held !== undefined && held.dimensionId === dimensionId && held.layerY === layerY;
        if (same && held.ref === held.target && held.bx === bx && held.by === by && held.bz === bz && held.revision === store.revision()) return held.ref;
        // Held through steps, and while flying through the bumps of the land under the flight and over land not known yet (ground.js).
        const dimension = snapshot(player).dimension;
        const surface = dimensionId === 'minecraft:overworld' && layerY === surfaceLayer(dimension);
        const nearby = same && Math.max(Math.abs(bx-held.bx), Math.abs(bz-held.bz), Math.abs(by-held.by)) <= TELEPORT_BLOCKS;
        let ground = groundAt(store, dimensionId, layerY, location.x, location.z);
        // On a cold airborne join the feet are not the ground: initializing at flight altitude
        // made the entire picture snap when the first grid arrived. One read, camera only.
        if (surface && !nearby && ground === undefined && typeof dimension.getBlockFromRay === 'function') {
            try {
                const hit = dimension.getBlockFromRay(location, { x: 0, y: -1, z: 0 }, { maxDistance: 256, includeLiquidBlocks: true });
                const y = hit?.block?.location?.y;
                if (Number.isFinite(y)) ground = y;
            } catch { quiet('minimap ground'); /* The spawn chunk may not be ready; the normal scanner supplies the ground. */ }
        }
        const target = heldReference(nearby ? held.target : undefined, by - 1, ground);
        const flying = by - 1 - (ground ?? target) > AIRBORNE_BLOCKS;
        const tick = system.currentTick;
        const keep = surface && nearby && flying ? advanceReference(held.ref, target, tick - held.tick) : target;
        if (held && held.layerY === layerY && keep !== held.ref) stats.refMoves++;
        groundRefs.set(player.id, { dimensionId, layerY, ref: keep, target, tick, bx, by, bz, revision: store.revision() });
        return keep;
    }
    /** A new set of tiles for a player's picture: its jobs draw the layer and the bands it falls back to at one block a cell, with the
     *  reference `base` (angled.js: every tile of a set stands on the same reference, so they join into one picture).
     *  @param {string} key @param {string} dimensionId @param {number} layerY @param {number[]} fallbacks @param {number} base @returns {TileSet} */
    function createTileSet(key, dimensionId, layerY, fallbacks, base) {
        stats.setsMade++;
        /** @type {TileSet} */
        const set = { key, dimensionId, layerY, fallbacks, base, tileView: /** @type {any} */ (undefined), revision: store.revision(),
            checkTick: -Infinity, generation: 0, fresh: false };
        set.tileView = createTileView({ cap: MINIMAP_TILE_CAP, marginsOf: () => MINIMAP_MARGINS,
            jobOptions: (frame, _scale, use) => {
                /** @type {import('./view.js').GridOptions} */
                const options = { ...frame, scale: MINIMAP_SCALE, dimensionId, layerY,
                    // Only the layer the player is on paints, plus the cave bands just left within BAND_FALLBACK_BLOCKS while the new band
                    // fills in (a short climb moves the band and the view would blank). Borrowing the surface over a cave or the layers
                    // 16 above and below (the rock over the cave) drew terrain that read as errors in game (2026-10-15).
                    // The set's own list: a set taken back (PARKED_SETS) draws with the bands left since.
                    fallbacks: set.fallbacks,
                    fog: true, wholeChunks: true, exactChunks: true, store, tilt: TILT, refBlocks: base, margins: MINIMAP_MARGINS };
                // Options only looked at (what a tile has read under it or in its reach, its unexplored land) draw nothing: resolving
                // the chunks of a job's margins for them would cost more than the look.
                if (!use?.own) options.resolved = resolveSources(angledSource(options));
                return options;
            } });
        return set;
    }
    /** The sets each player left, most recent first (PARKED_SETS). @type {Map<string, TileSet[]>} */
    const parkedSets = new Map();
    /** The set for a picture: the current one when it still fits, else one the player left that fits (taken back with the store's changes
     *  since), else a new one; the one it replaces is kept for later.
     *  @param {string} playerId @param {string} key @param {string} dimensionId @param {number} layerY @param {number[]} fallbacks @param {number} ref
     *  @returns {TileSet} */
    function tileSetFor(playerId, key, dimensionId, layerY, fallbacks, ref) {
        const fits = (/** @type {TileSet} */ set) => set.dimensionId === dimensionId && set.layerY === layerY && Math.abs(ref - set.base) <= REBASE_BLOCKS;
        const current = tileSets.get(playerId);
        if (current !== undefined && current.key === key && fits(current)) return current;
        const parked = (parkedSets.get(playerId) ?? []).filter(set => set !== current);
        const at = parked.findIndex(fits);
        let set;
        if (at >= 0) {
            set = parked.splice(at, 1)[0];
            set.key = key;
            set.fallbacks = fallbacks;
            stats.setsReused++;
        } else set = createTileSet(key, dimensionId, layerY, fallbacks, ref);
        // Only sets of the same dimension are worth keeping (a dimension change forgets them all, refreshOrigin).
        if (current !== undefined && current.dimensionId === dimensionId) parked.unshift(current);
        parkedSets.set(playerId, parked.slice(0, PARKED_SETS));
        tileSets.set(playerId, set);
        return set;
    }
    /** The set of tiles a player's picture is put together from and the view of it now. The set is made anew for another dimension, layer
     *  or set of bands, or when the reference moved more than REBASE_BLOCKS from its base; within that the view reads the same tiles `shift`
     *  rows higher (land under a higher reference lies lower on the screen), so a climb draws nothing. `flatX` and `flatZ` are the player's
     *  own cell: the dressing's centre, where the land at the reference lies.
     *  @param {import('@minecraft/server').Player} player @param {import('./snapshot.js').PlayerSnapshot} snap @param {number} layerY */
    function pictureOf(player, snap, layerY) {
        // The tile section and the paint both ask in a tick: the second gets the first's answer (the same snapshot and layer).
        const held = pictures.get(player.id), tick = system.currentTick;
        if (held !== undefined && held.tick === tick && held.snap === snap && held.layerY === layerY) return held.picture;
        const picture = makePicture(player, snap, layerY);
        pictures.set(player.id, { tick, snap, layerY, picture });
        return picture;
    }
    /** pictureOf's last answer per player, for the rest of its tick.
     *  @type {Map<string, {tick:number, snap:import('./snapshot.js').PlayerSnapshot, layerY:number, picture:ReturnType<typeof makePicture>}>} */
    const pictures = new Map();
    /** @param {import('@minecraft/server').Player} player @param {import('./snapshot.js').PlayerSnapshot} snap @param {number} layerY */
    function makePicture(player, snap, layerY) {
        const dimensionId = snap.dimensionId;
        const fallbacks = bandFallbacks(player.id, layerY, heightRangeOf(snap.dimension).max);
        const key = `${dimensionId}|${layerY}|${fallbacks.join(',')}`;
        const location = snap.location, { x, z } = location;
        const ref = groundRef(player, dimensionId, layerY, location);
        const set = tileSetFor(player.id, key, dimensionId, layerY, fallbacks, ref);
        log.where(`${dimensionId.replace('minecraft:', '')} ${layerY}`);
        const flatX = Math.floor(x / MINIMAP_SCALE), flatZ = Math.floor(z / MINIMAP_SCALE);
        const shift = Math.round((ref - set.base) * TILT);
        return { set, ref, flatX, flatZ, view: { cellX: flatX, cellZ: flatZ - shift, scale: MINIMAP_SCALE } };
    }
    /** Marks the tiles over the chunks the store changed as out of date (every CHANGE_TICKS, live-map.js does the same): the chunks of the
     *  set's dimension on its layer or one of the bands it falls back to. @param {TileSet} set @param {number} tick */
    function readChanges(set, tick) {
        if (tick - set.checkTick < CHANGE_TICKS) return;
        set.checkTick = tick;
        const revision = store.revision();
        if (revision === set.revision) return;
        const delta = store.changesSince(set.revision);
        set.revision = revision;
        if (delta.overflow) { stats.wholeRedraws++; set.tileView.staleAll(); return; }
        for (const change of delta.changes) {
            // The minimap draws a chunk twice: when it reaches its 2-block grid and when it is read whole. A preview short of the grid
            // draws nothing (exact land only), and the previews past it (128 and 192 columns) only put exact columns over the grid's
            // 2 x 2 blocks: each drew its tiles again, a 3D job of 10 to 17 ms in the user's game, for a picture the whole chunk replaces a
            // few ticks later (2026-11-20: 500 tiles drawn in 30 s of flight).
            if (change.detail === 'preview' && (change.samples ?? GRID_PREVIEW_SAMPLES) !== GRID_PREVIEW_SAMPLES) continue;
            if (change.dimensionId !== set.dimensionId || (change.layerY !== set.layerY && !set.fallbacks.includes(change.layerY))) continue;
            // Land read for the first time (its grid, or the whole chunk over its grid or from the disk) draws again only the tiles its
            // own relief reaches (view.js chunkReach); the grid's columns are the whole chunk's, so what it drew lies within. An edit read
            // again and a chunk forgotten may take away land that reached farther: every tile in reach of any land.
            const raster = change.refinement === true && change.detail !== 'removed' ? store.peek(change.dimensionId, change.layerY, change.cx, change.cz) : undefined;
            const reach = raster !== undefined ? chunkReach(raster, set.base, TILT, MINIMAP_MARGINS) : undefined;
            if (reach !== undefined) stats.touchFitted++;
            set.tileView.touch(change.cx, change.cz, change.cx, change.cz, reach);
        }
    }
    /** The tile work of a tick, for the next player in turn who has some (one player a tick, like the paint): the store's changes, then up
     *  to `budget` ms of the job their view needs (tile-view.js: the missing tiles round the middle first, the out-of-date ones at most every
     *  TERRAIN_REFRESH_TICKS, then the ring ahead). A finished job is fresh terrain for their next paint.
     *  @param {import('@minecraft/server').Player[]} players @param {number} tick @param {number} budget @returns {boolean} whether a job ran */
    function tileSection(players, tick, budget) {
        for (let tried = 0; tried < players.length; tried++) {
            const player = players[tileCursor++ % players.length];
            try {
                const snap = snapshot(player);
                // A minimap nobody sees draws nothing: switched off, or held while the live map has the actionbar (its tile work kept
                // running under the live map's and the two together held the game's ticks at 10 to 14 ms, 2026-11-15).
                if (dimensions.get(player.id) !== snap.dimensionId || !minimapEnabled(player) || !actionBar.available(player)) continue;
                const { set, view } = pictureOf(player, snap, layerOf(player));
                readChanges(set, tick);
                // The last frame of the same land, moved to where the view is, shows the tiles not drawn yet (compose), and clouds where it
                // shows nothing. No flat drafts at all (2026-11-19, the user: "pinta cosas mal y cosas bien ... no tiene sentido"; their path
                // is gone since 2026-11-22): a draft and the 3D tile over it were the same land drawn twice (a climb past REBASE_BLOCKS: 3D,
                // then 2D, then 3D again, 2026-11-15; a flight's edge: 85 to 107 drafts in 30 s, 2026-11-16; 17 to 81 in the user's flights of
                // 2026-11-19).
                const before = set.tileView.job;
                // A refresh draws every out-of-date tile of the view, a round of rectangles: the minimap shows all of it at once. Running,
                // the ring ahead of the player comes first (its motion, as the scanner's focus measured it this tick).
                const moved = motion.get(player.id);
                const heading = moved === undefined ? undefined : { x: moved.vx / MINIMAP_SCALE, z: moved.vz / MINIMAP_SCALE };
                const emptiedBefore = set.tileView.emptied ?? 0;
                // The light of the set's layer (light-phase.js): the overworld's surface casts no sun shadow at night; a set drawn under the other light
                // draws its tiles again in its next refresh round.
                const shadows = sunShadows(lightPhaseNow(world, system), set.dimensionId, set.layerY);
                const finished = set.tileView.work(view, WINDOW, { tick, budget, stepRows: TILE_STEP_ROWS, refreshTicks: TERRAIN_REFRESH_TICKS, staleCover: true, heading, emptyFill: true, phases: log.phases, centerFirst: warming(tick) && set.dimensionId === 'minecraft:overworld' && set.layerY === surfaceLayer(snap.dimension), shadows });
                stats.tilesFilled += (set.tileView.emptied ?? 0) - emptiedBefore;
                const after = set.tileView.job;
                if ((after !== undefined && after !== before) || (finished?.job !== undefined && finished.job !== before)) stats.tileJobs++;
                if (finished !== undefined) {
                    stats.tiles += finished.tiles;
                    if (finished.job !== undefined) {
                        const why = /** @type {keyof typeof stats.tilesByWhy} */ (finished.job.why);
                        if (why in stats.tilesByWhy) stats.tilesByWhy[why] += finished.tiles;
                        stats.tileMs += finished.job.spent;
                        stats.worstTileMs = Math.max(stats.worstTileMs, finished.job.spent);
                    }
                    // Only tiles the frame shows make a new picture: the ring drawn ahead of a move is not on screen yet.
                    // Nor does a job whose tiles came out as they were (a refinement no cell of them shows).
                    if (finished.changed !== undefined && overlaps(finished.changed, windowTiles(view, MINIMAP_COLS, MINIMAP_ROWS))) {
                        set.generation++;
                        set.fresh = true;
                    }
                }
                if (before !== undefined || after !== undefined || finished !== undefined) return true;
            } catch (error) {
                report('minimap tiles', error);
            }
        }
        return false;
    }
    // Where nothing covers the window yet, the unexplored land of the set's layer: the clouds on the surface, a dark ground in a cave
    // band, the Nether and the End (unexplored.js).
    const { compose } = createFrameKit({ cols: MINIMAP_COLS, rows: MINIMAP_ROWS, scale: MINIMAP_SCALE, tilt: TILT, fill: TILE_FILL,
        unexploredAt: set => unexploredGlyphs(set.dimensionId, set.layerY) });
    /** Writes a frame to the player's actionbar: a native call with about 9,000 characters, measured inside the paint (tick-profile.js).
     *  @param {import('@minecraft/server').Player} player @param {string} text */
    function send(player, text) {
        const began = Date.now();
        player.onScreenDisplay.setActionBar(text);
        tickProfile.within('minimap send', Date.now() - began);
    }
    /** A frame sent, and the wait since the one before when that one was still on screen. @param {import('./style.js').HudStyle} style
     *  @param {number} tick @param {number} last @param {boolean} wanted */
    function counted(style, tick, last, wanted) {
        stats.sent++;
        stats.byStyle[style]++;
        if (wanted && last >= 0 && tick - last > stats.worstGap) stats.worstGap = tick - last;
    }
    /** The longest wait now of a frame on screen for the next (ticks). @param {number} tick */
    function openGap(tick) {
        let worst = 0;
        for (const [id, entry] of state) if (sent.has(id) && entry.sentTick >= 0 && tick - entry.sentTick > worst) worst = tick - entry.sentTick;
        return worst;
    }
    /** @param {import('@minecraft/server').Player} player @param {number} facing @param {number} tick @returns {boolean} whether this call used the render slot */
    function paint(player, facing, tick) {
        const now = snapshot(player);
        let entry = state.get(player.id);
        if (entry === undefined) {
            entry = { cellX: NaN, cellZ: NaN, flatZ: NaN, facing: -1, sneak: false, style: DEFAULT_HUD_STYLE, color: DEFAULT_HUD_COLOR, tick: -1, sentTick: -1000, idleTick: -1000 };
            state.set(player.id, entry);
        }
        // The HUD style (style.js) and the border colour (color.js) are one cached read each; a change repaints like a new facing would.
        // Only the automatic colour asks about water (hud-colors.js), from the snapshot the compass shares.
        const style = hudStyle(player), chosen = hudColor(player);
        const color = chosen === 'auto' ? effectiveHudColor(chosen, { dimensionId: now.dimensionId, underwater: now.inWater }) : chosen;
        const layerY = layerOf(player);
        const picture = pictureOf(player, now, layerY);
        const { set, view } = picture;
        const base = frames.get(player.id);
        // A job that finished since the last frame is fresh terrain; another set (layer, bands, or a reference past REBASE_BLOCKS) is a new
        // picture, and so is a view that moved (a cell walked, or rows of a climb).
        const changed = set.fresh || base === undefined || base.set !== set || entry.cellX !== view.cellX || entry.cellZ !== view.cellZ
            || entry.flatZ !== picture.flatZ || entry.facing !== facing || entry.sneak !== now.sneaking || entry.style !== style || entry.color !== color || !sent.has(player.id);
        if (!changed && tick - entry.tick < REFRESH_TICKS) return false;
        if (tick - entry.tick < (warming(tick) ? /** @type {typeof JOIN_WARMUP} */ (warmup).paintTicks : RENDER_MIN_TICKS)) return false;
        if (!actionBar.available(player)) {
            sent.delete(player.id);
            return false;
        }
        const keepAliveDue = tick - (entry.sentTick ?? -1000) >= SEND_KEEPALIVE_TICKS;
        // Idle backoff: a refresh with no change flag waits for the idle check or the keep-alive.
        if (!changed && !keepAliveDue && tick - entry.idleTick < IDLE_CHECK_TICKS) return false;
        const dimensionId = now.dimensionId;
        let rotationY = 0;
        try {
            rotationY = now.rotationY;
        } catch (error) {
            report('minimap rotation', error);
        }
        // Crouching doubles the frame: the wire carries the zoom marker and the HUD swaps size and type scale for it.
        const sneaking = now.sneaking;
        // A failing marker source must never cost the terrain: paint the map first and let the markers be the optional part.
        /** @type {import('./view.js').Marker[]|undefined} */
        let markers;
        try {
            markers = markersOf?.(player);
        } catch (error) {
            report('minimap markers', error);
        }
        // The rim pins of the places and deaths outside the view (0.8.3.27), unless the player turned them off.
        let pins = false;
        try { pins = pinsOf?.(player) === true; } catch (error) { report('minimap pins', error); }
        // Nothing the frame is made of changed: no dressing, no join, no compare. The keep-alive resends the frame already on screen.
        const viewSignature = `${dimensionId}|${layerY}|${octant(rotationY)}|${sneaking}|${style}|${color}|${pins}|${markerSignature(markers)}`;
        const signature = `${set.generation}|${viewSignature}`;
        if (!changed && entry.text !== undefined && entry.signature === signature) {
            entry.idleTick = tick;
            if (!keepAliveDue) return false;
            send(player, entry.text);
            counted(style, tick, entry.sentTick, true);
            stats.keepAlive++;
            entry.sentTick = tick;
            entry.tick = tick;
            return true;
        }
        // The same set, view and tiles keep the picture put together last; anything else puts it together again (slices of the tiles, no
        // terrain drawn here: tileSection draws the tiles).
        const hold = base !== undefined && base.set === set && !set.fresh && base.view.cellX === view.cellX && base.view.cellZ === view.cellZ;
        let frame = base;
        if (frame === undefined || !hold) {
            const composed = compose(set, view, base);
            stats.composed++;
            set.fresh = false;
            frame = { lines: composed.lines, set, view, flatX: picture.flatX, flatZ: picture.flatZ, ref: picture.ref, missing: composed.missing };
            frames.set(player.id, frame);
        }
        const facingNow = octant(rotationY);
        if (hold && entry.text !== undefined && entry.viewSignature === viewSignature && sent.has(player.id)) {
            // Nothing this frame shows changed: the rows are the stored ones and the dressing inputs are the same, so the frame is the one
            // on screen. No dressing, no row join, no compare; only the keep-alive resends it.
            if (keepAliveDue) {
                send(player, entry.text);
                counted(style, tick, entry.sentTick, true);
                stats.keepAlive++;
                entry.sentTick = tick;
            }
        } else {
            // The dressing is stamped on a copy: the stored frame stays undressed so a later repaint does not carry old markers along. Its
            // centre is the player's own cell, not the view's among the tiles: the land at the reference lies on its flat row there, and so
            // do the markers.
            /** @type {import('./view.js').GridOptions} */
            const dressing = {
                // The vanilla style's thin hotbar frame is square, so its map has no cut corners; the round variant's ring takes the circle.
                mask: style === 'vanilla' ? undefined : style === 'vanilla_round' ? /** @type {const} */ ('circle') : /** @type {const} */ ('rounded'),
                premasked: true,
                cols: MINIMAP_COLS, rows: MINIMAP_ROWS, scale: MINIMAP_SCALE,
                centerX: picture.flatX * MINIMAP_SCALE, centerZ: picture.flatZ * MINIMAP_SCALE,
                dimensionId, layerY, store, markers, pins, iconCounts: log.icons,
            };
            // The mask's holes are stamped once a frame and shape, on a copy kept with the frame: its own rows stay unmasked, they fill the
            // tiles a moved view misses (minimap-frame.js compose). Every repaint of the frame dresses a copy of the masked rows.
            if (frame.masked === undefined || frame.maskShape !== dressing.mask) {
                frame.masked = maskLines(frame.lines, MINIMAP_COLS, MINIMAP_ROWS, dressing.mask);
                frame.maskShape = dressing.mask;
                if (dressing.mask !== undefined) stats.masks++;
            }
            const rows = frame.masked.slice();
            dressLines(dressing, rows, MINIMAP_COLS, MINIMAP_ROWS);
            stats.dressed++;
            // Compare the actual wire payload. It already includes style, colour, rotation and zoom.
            // Do not join 96 rows twice or retain a second full-frame key per player.
            const text = encode(rows, rotationY, sneaking, style, color);
            const shown = sent.get(player.id);
            if (keepAliveDue || shown !== text) {
                send(player, text);
                counted(style, tick, entry.sentTick, shown !== undefined);
                if (shown === text) stats.keepAlive++;
                sent.set(player.id, text);
                entry.text = text;
                entry.sentTick = tick;
            }
        }
        entry.viewSignature = viewSignature;
        entry.signature = signature;
        entry.idleTick = -1000;
        entry.cellX = view.cellX;
        entry.cellZ = view.cellZ;
        entry.flatZ = picture.flatZ;
        entry.facing = facingNow;
        entry.sneak = sneaking;
        entry.style = style;
        entry.color = color;
        entry.tick = tick;
        return true;
    }
    /** The sections of a startup tick, in the order they are tried; the first that has work and finds the tick free runs, and the others wait for the next tick. The probe of the vertical
     *  origin goes first until every player has one (the scan and the paint need the layer); the paint goes first while a player still has no frame or tiles of their view to draw
     *  (the first whole picture is what the player waits for); otherwise the order turns so that none starves: the scan, the busiest, comes first in two of the four rows. @type {ReadonlyArray<ReadonlyArray<'origin'|'scan'|'paint'>>} */
    const STAGED_ORDERS = [['origin', 'scan', 'paint'], ['scan', 'paint', 'origin'], ['paint', 'scan', 'origin'], ['scan', 'origin', 'paint']];
    let tablesWarm = false;
    /** The origin probe of the next player in turn. @param {import('@minecraft/server').Player[]} players @returns {boolean} whether it sampled (a probe that was not due did nothing) */
    function sampleOrigin(players) {
        const player = players[originCursor++ % players.length];
        const before = originTick.get(player.id);
        refreshOrigin(player);
        return originTick.get(player.id) !== before;
    }
    /** Points the scanner at every player in the dimension it last sampled. @param {import('@minecraft/server').Player[]} players */
    function focusAll(players) {
        for (const player of players) {
            try {
                const snap = snapshot(player);
                // Both the scan focus and the paint read the same layer, so a failed origin sample never scans a phantom layer.
                if (dimensions.get(player.id) !== snap.dimensionId) continue;
                focus(player, snap, snap.location);
            } catch (error) {
                report('minimap focus', error);
            }
        }
    }
    /** One scan step at the tier's budget, lowered by the join warm-up's caps. @param {typeof JOIN_WARMUP|undefined} limits
     *  @param {number|undefined} reads the saved-chunk reads the scanner may make (the warm-up shares them with the hydration)
     *  @param {boolean} [held] nobody sees the minimap: an urgent tick gets HELD_SCAN_MS
     *  @returns {number} the columns scanned */
    function scanStep(limits, reads, held = false) {
        /** @type {import('./scanner.js').ScanTier} */
        let tier = 'background';
        try {
            tier = scanner.tier();
        } catch (error) {
            report('minimap scan tier', error);
        }
        lastScanTier = tier;
        timing?.tier?.(tier);
        if (timing?.urgentBy || timing?.incomplete) {
            const { reasons, incomplete } = scanner.diagnosis();
            timing.urgentBy?.(reasons);
            timing.incomplete?.(incomplete);
        }
        const urgent = tier === 'urgent';
        const urgentMs = held ? HELD_SCAN_MS : system.currentTick < burstUntil ? BURST_SCAN_MS : URGENT_TICK_MS;
        const columns = Math.min(urgent ? Math.round(URGENT_TICK_COLUMNS * urgentMs / URGENT_TICK_MS) : BACKGROUND_TICK_COLUMNS, limits?.rays ?? Infinity);
        try {
            return scanner.step(Date.now() + (urgent ? urgentMs : BACKGROUND_TICK_MS), { columns, ...(reads === undefined ? {} : { reads }) });
        } catch (error) {
            report('minimap scan', error);
            return 0;
        }
    }
    /** The hydration of saved chunks, the focus of the scanner and one scan step under the join warm-up caps. @param {import('@minecraft/server').Player[]} players @param {typeof JOIN_WARMUP} limits
     *  @returns {number} the chunks hydrated and columns scanned */
    function scanSection(players, limits) {
        // The colour tables are decoded on first use (about 1 ms in a cold mock run, more in the game's interpreter): the first scan
        // section of a session does only that.
        if (!tablesWarm) {
            tablesWarm = true;
            extraBlockColors();
            blockColors();
            return 1;
        }
        const hydrateReads = limits.chunkReads >> 1;
        let loaded = 0;
        try { loaded = store.hydrate(hydrateReads, Date.now() + 1); } catch (error) { report('store hydrate', error); }
        focusAll(players);
        return loaded + scanStep(limits, limits.chunkReads - hydrateReads);
    }
    /** One paint for the next player in turn that has one to make: one painter globally per tick, rotated fairly across viewers, so the
     *  scan progress of another player never forces N paints. A player who switched the minimap off still scans (chunks are
     *  shared) but holds no frame. @param {import('@minecraft/server').Player[]} players @param {number} now
     *  @returns {boolean} whether it used the render slot */
    function paintSection(players, now) {
        for (let tried = 0; tried < players.length; tried++) {
            const player = players[paintCursor++ % players.length];
            try {
                const snap = snapshot(player);
                if (dimensions.get(player.id) !== snap.dimensionId) continue;
                if (!minimapEnabled(player)) { sent.delete(player.id); frames.delete(player.id); tileSets.delete(player.id); parkedSets.delete(player.id); continue; }
                if (paint(player, octant(snap.rotationY), now)) return true;
            } catch (error) {
                report('minimap paint', error);
            }
        }
        return false;
    }
    /** A tick of the startup window (atlas/startup.js, JOIN_WARMUP): the same work as the steady-state tick, but one heavy section of it a tick, shared with the compass, and no write to the
     *  store (that counts the saved chunks by enumerating every world property, and waits for the end of the window). @param {import('@minecraft/server').Player[]} players @param {number} now
     *  @param {typeof JOIN_WARMUP} limits @returns {number} columns scanned this tick */
    function stagedTick(players, now, limits) {
        if (startup === null) return 0;
        const order = players.some(player => !origin.has(player.id)) ? STAGED_ORDERS[0]
            : players.some(player => !frames.has(player.id)) ? STAGED_ORDERS[2]
            : players.some(player => firstGridUntil.has(player.id) && now < (firstGridUntil.get(player.id) ?? 0)) ? STAGED_ORDERS[1]
            : players.some(player => (frames.get(player.id)?.missing ?? 1) > 0) ? STAGED_ORDERS[now % 3 === 0 ? 1 : 2] : STAGED_ORDERS[now % STAGED_ORDERS.length];
        let scanned = 0;
        for (const section of order) {
            if (!startup.free(now)) break;
            if (section === 'origin') {
                if (sampleOrigin(players)) { stats.startupOrigin++; startup.spend(now); }
            } else if (section === 'scan') {
                const work = scanSection(players, limits);
                if (work > 0) { scanned = work; stats.startupScan++; startup.spend(now); }
            } else {
                // The paint section: the tile work of the player in turn at the warm-up's budget, then the paint of what it drew.
                const worked = tileSection(players, now, limits.tileMs);
                if (paintSection(players, now) || worked) { stats.startupPaint++; startup.spend(now); }
            }
        }
        return scanned;
    }
    /** One tick of the minimap service: scan a little, flush a little, paint
     *  only what changed. The scan budget is fixed.
     *  @returns {number} columns scanned this tick, 0 when nothing ran */
    function tick() {
        let players;
        try {
            players = playersNow(world, system);
        } catch (error) {
            report('minimap players', error);
            return 0;
        }
        if (!players.length) return 0;
        const started = Date.now();
        const tickNow = system.currentTick;
        if (loadTick === undefined) loadTick = tickNow;
        log.logWork(tickNow);
        const profiled = tickProfile.line(tickNow);
        // And the health line (diag.js) of the same window: each area's verdict.
        if (profiled !== undefined) { console.warn(`${LOG_TAG} ${profiled}`); log.health(tickNow); }
        if (warmup !== null) for (const player of players) if (!joined.has(player.id)) { joined.add(player.id); if (startup) firstGridUntil.set(player.id, tickNow + 22); warmUntil = tickNow + warmup.ticks; startup?.open(tickNow); }
        const limits = warmup !== null && warming(tickNow) ? warmup : undefined;
        // The startup window: one heavy section a tick, in turn (see stagedTick). The steady-state tick below is the one of before.
        if (startup !== null && limits !== undefined) {
            const scanned = stagedTick(players, tickNow, limits);
            tickProfile.add('minimap startup', Date.now() - started, tickNow);
            return scanned;
        }
        // The warm-up shares its saved-chunk reads between the hydration and the scanner.
        const hydrateReads = limits ? limits.chunkReads >> 1 : 8;
        // The store's sections are guarded on their own: a failure skips that section and the rest of the tick runs.
        try { store.hydrate(hydrateReads, Date.now() + 1); } catch (error) { report('store hydrate', error); }
        const hydrated = Date.now();
        // The switch controls the corner display, not exploration: a player who turns the minimap off and back on finds the terrain they
        // walked through. Sky and cave probing crosses the engine boundary too: one player's vertical ray a tick, in turn.
        refreshOrigin(players[originCursor++ % players.length]);
        focusAll(players);
        const scanStarted = Date.now();
        const held = players.every(player => !actionBar.available(player) || !minimapEnabled(player));
        const scanned = scanStep(limits, limits ? limits.chunkReads - hydrateReads : undefined, held);
        const scanEnded = Date.now();
        // In a development build (its meters, timing): a measurement, not work the release does.
        if (timing && system.currentTick % WAITING_TICKS === 0) for (const player of players) {
            try { if (minimapEnabled(player) && actionBar.available(player)) log.countWaiting(player, layerOf(player)); } catch { quiet('minimap waiting'); /* a player in transit */ }
        }
        // The first write counts the store by enumerating every world property: never during the warm-up.
        if (!limits) try { store.flush(FLUSH_BUDGET); } catch (error) { report('store flush', error); }
        const flushed = Date.now();
        // The tiles first, so a job that finishes is painted in the same tick: with what the tick has left of its target.
        const tileBudget = limits ? limits.tileMs : withinTick(TILE_BUDGET_MS, Date.now() - started, MIN_TILE_MS);
        tileSection(players, system.currentTick, tileBudget);
        const tiled = Date.now();
        paintSection(players, system.currentTick);
        const painted = Date.now();
        // Every tick, into the add-on's profile (tick-profile.js: one line a minute in the content log), and into the dev meters.
        const scan = scanEnded - scanStarted, storeMs = (hydrated - started) + (flushed - scanEnded);
        tickProfile.add('scan', scan, tickNow);
        tickProfile.add('store', storeMs, tickNow);
        tickProfile.add('origin', scanStarted - hydrated, tickNow);
        tickProfile.add('minimap tiles', tiled - flushed, tickNow);
        tickProfile.add('minimap paint', painted - tiled, tickNow);
        if (timing) {
            timing.record('scan', scan);
            timing.record('store', storeMs);
            timing.record('minimap', Math.max(0, painted - started - scan - storeMs));
        }
        return scanned;
    }
    /** @param {string} playerId */
    function forget(playerId) {
        joined.delete(playerId);
        firstGridUntil.delete(playerId);
        tileSets.delete(playerId);
        parkedSets.delete(playerId);
        lookahead.forget(playerId);
        pendingBand.delete(playerId);
        sampledAt.delete(playerId);
        log.forget(playerId);
        pictures.delete(playerId);
        groundRefs.delete(playerId);
        state.delete(playerId);
        sent.delete(playerId);
        frames.delete(playerId);
        origin.delete(playerId);
        originTick.delete(playerId);
        leftBands.delete(playerId);
        dimensions.delete(playerId);
        motion.delete(playerId);
        scanner.drop(playerId);
        forgetSnapshot(playerId);
    }
    /** In Bedrock the first join can precede the next interval by several hundred ms. Take
     * only the origin slot here; the regular painter still owns the next free tick and sends a real frame.
     * @param {import('@minecraft/server').Player} player */
    function primeJoin(player) {
        if (!startup || !warmup || origin.has(player.id) || !minimapEnabled(player)) return;
        const t = system.currentTick;
        startup.open(t);
        if (!startup.free(t)) return;
        refreshOrigin(player);
        startup.spend(t);
    }
    /** Snapshot of existing work only; no world probes or property enumeration.
     * @param {import('@minecraft/server').Player} player */
    function health(player) {
        return {enabled:minimapEnabled(player),layer:layerOf(player),
            frameChars:sent.get(player.id)?.length??0,cache:store.size(),revision:store.revision(),...scanner.health()};
    }
    /** Invalidate only the marker overlay, never terrain or scanner state.
     * @param {import('@minecraft/server').Player} player */
    function refreshMarkers(player) { sent.delete(player.id); }
    return { tick, store, scanner, forget, primeJoin, layerOf, health, refreshMarkers, scanTier: () => lastScanTier, stats: () => ({ ...stats }),
        /** The report of /atlas3d:diag (minimap-log.js). */
        diag: () => log.report(system.currentTick) };
}
