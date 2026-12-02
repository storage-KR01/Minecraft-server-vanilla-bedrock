// The live map: the whole screen turns into the 3D map of the explored world (the HUD draws it from the actionbar,
// RP/ui/hud_screen.json `$is_big`), and it stays alive while it is open: the land the scanner reads, the player, the mobs and the places
// are drawn as they change. The controls (atlas/input-session.js, shared with the model view):
//   sneak held + mouse   drags the map, as far as the player likes; the mouse alone does nothing (on a phone a finger drags it, on a
//                        controller the right stick: there the turn always drags)
//   sneak tapped         back to the player
//   WASD or the stick    pans it too (where the engine reports movement while walking is locked)
//   the mouse wheel      zooms: one block a big cell, then the fine window (half-size cells) at 1, 2, 4 or 8 blocks a cell (the
//                        hotbar slot is put back)
//   jump or the book     closes it; taking damage closes it too
// The drag is read through the player's turn: walking is locked, looking is not, so the turn between two ticks while sneak is held is
// the drag. Once it is let go the look is put back to level (a teleport to the same place), never during a drag: the teleport lands a
// tick or two late and its old turn would read as a jump of the map.
//
// The picture is kept as tiles of the world (atlas/live-tiles.js), drawn by the 3D job (angled-job.js) with one reference height for
// the whole session (the ground under the player when it opened). The view is put together from the tiles it covers, and the ring of
// tiles round it is drawn before a drag reaches it, so a drag shows land at once; tiles the store or the disk changed are drawn again.
// Chunks the minimap's memory does not hold are read from disk, a few a tick, into the cache the book's captures share
// (book/raster-cache.js), never into the minimap's own store, which they would churn. Unexplored land is left clear: the HUD lays the
// map on the book's sheet of clouds.
import { HudElement, HudVisibility, InputPermissionCategory, system, world } from '@minecraft/server';
import { dressLines } from './view.js';
import { CROWN_BLOCKS, reliefTilt } from './angled.js';
import { CLEAR_CELL } from './glyph.js';
import { decode } from './raster.js';
import { WANT_CAP, createLiveTerrain } from './live-terrain.js';
import { REGION_CHUNKS } from './region-store.js';
import { BLANK_ACTIONBAR, encodeLive } from './wire.js';
import { createInputSessions } from './input-session.js';
import { TILE_CAP, composeWindow, liveMargins, countTiles, placePicture, windowCorner, windowTiles } from './live-tiles.js';
import { createTileView } from './tile-view.js';
import { tickProfile, withinTick } from './tick-profile.js';
import { snapshot } from './snapshot.js';
import { groundAt, viewReference } from './ground.js';
import { tell } from './chat.js';
import { LOG_TAG } from './log.js';
import { LOCATOR_BADGE_BASE, locatorGlyphs } from '../map/map-markers.js';
import { mapLayers } from '../book/book-settings.js';
import { counts as diagCounts, guard } from './diag.js';
import { lightPhaseNow, sunShadows } from './light-phase.js';

/** The window: 256 x 144 cells (16:9), 36,864 glyphs, about 111 kB of actionbar text (the book's frame is 82,944 in one label). The HUD
 *  draws a cell 3.3 x 3.1 units (font scale 0.3875, minimap-layout.js GLYPH_UNITS), so the map covers a screen 843 units wide and 446 tall
 *  (measured in the user's video, 2026-11-14: a 2530 x 1398 window is 843 x 466 units); a narrower screen shows its middle, a wider one the
 *  sheet of clouds round it. At every zoom: 128 x 72 cells of twice the size showed a cell 20 pixels wide on that screen, and "muy pocos
 *  pixeles" (the user's videos, 2026-11-15). */
export const LIVE_COLS = 256;
export const LIVE_ROWS = 144;
/** The window as live-tiles.js takes it. */
export const LIVE_WINDOW = Object.freeze({ cols: LIVE_COLS, rows: LIVE_ROWS });
/** Blocks a cell at each zoom, closest first: each zoom out shows twice the land across. The farthest covers 2048 x 1152 blocks, about 20
 *  regions of summaries (region-store.js keeps 48). */
export const LIVE_SCALES = Object.freeze([1, 2, 4, 8]);
/** The map opens on the closest zoom: one block a cell, the most detail. */
export const DEFAULT_LIVE_ZOOM = 0;
/** Cells the map moves for a degree of turn (a sweep of the mouse across the mat is about the map's width). */
export const DRAG_CELLS_PER_DEGREE = 1.6;
/** Cells a tick at full stick. */
export const STICK_CELLS = 2.4;
/** Past this look up or down (degrees) the look is put back to level once the drag is let go; the turn modes that always drag (touch, a
 *  controller) are levelled past ALWAYS_LEVEL_PITCH. A sneak let go within TAP_TICKS that moved the map less than a cell is a tap. */
export const LEVEL_PITCH = 20;
export const ALWAYS_LEVEL_PITCH = 60;
export const TAP_TICKS = 6;
/** Script time a tick for the tiles in progress (ms); the first picture of a session gets more, it is what the player waits for. In the
 *  user's game (ContentLog 2026-11-14, 14:58) a job cost 31-46 ms of script and up to 256 ms, and the Watchdog flagged 187 ticks at
 *  12.4 ms on average while the map was open: the budget is smaller and a step finer, so a tick stays under it whatever the job. Since
 *  2026-11-15 the minimap draws nothing while the live map is open (its 3 ms a tick come here). */
// Doubled 2026-11-16 (6 and 10 before), with the tick target (tick-profile.js TICK_TARGET_MS): the user asked for twice the ticks.
export const RENDER_BUDGET_MS = 12;
export const FIRST_BUDGET_MS = 20;
/** The least a tick gives the tiles, whatever its disk reads took. */
export const MIN_RENDER_MS = 2;
/** Rows of a job's view a step does (the steps of a tick stop once the budget is spent): one, the finest, so a tick overshoots its
 *  budget by a fraction of a millisecond (a step of three rows was a few ms in the game, and every tick went over, 2026-11-15). */
export const STEP_ROWS = 1;
/** The least ticks between two writes of the actionbar while the map moves and while it stands, how often the markers (the player, the
 *  mobs) are drawn again, and how often an unchanged picture is sent again (the HUD lets a stale actionbar fade). A frame is 111 kB: while
 *  the map moves it is written every other tick. */
export const MOVING_PRESENT_TICKS = 2;
export const PRESENT_TICKS = 2;
export const MARKER_TICKS = 5;
export const KEEPALIVE_TICKS = 40;
/** The minimap stays quiet this long after each tick of the live map (actionbar.js), so it never paints over it. */
export const HOLD_TICKS = 20;
/** The store's changes are read this often; out-of-date tiles on screen are drawn again at most every REFRESH_TICKS, or every
 *  COLD_REFRESH_TICKS while chunks come in from disk. */
export const CHANGE_TICKS = 5;
export const REFRESH_TICKS = 20;
export const COLD_REFRESH_TICKS = 6;
/** Disk reads a tick (at most COLD_READS, and no more once COLD_READ_MS is spent) and the most chunks waiting to be read. */
export const COLD_READS = 12;
/** Region summaries read a tick, before the chunks: each holds 256 chunks of a zoomed-out view. */
export const REGION_READS = 2;
export const COLD_READ_MS = 2;
export { WANT_CAP };
/** From this many blocks a cell, the live map draws a chunk it does not hold from its region's summary (atlas/region-store.js, four
 *  blocks a cell) instead of reading the chunk: at 8 blocks a cell the fine window covers 9216 chunks. */
export const COARSE_SCALE = 8;
/** A job that took longer than this (script ms) is logged, at most once every LOG_TICKS. */
export const SLOW_JOB_MS = 60;
export const LOG_TICKS = 200;
/** Everything of the HUD but the touch controls (a phone's jump button is its way out). */
const HIDDEN_HUD = Object.freeze([HudElement.PaperDoll, HudElement.Armor, HudElement.ToolTips, HudElement.Crosshair, HudElement.Hotbar,
    HudElement.Health, HudElement.ProgressBar, HudElement.Hunger, HudElement.AirBubbles, HudElement.HorseHealth, HudElement.StatusEffects,
    HudElement.ItemText]);
const LOCKED = Object.freeze([InputPermissionCategory.MoveForward, InputPermissionCategory.MoveBackward,
    InputPermissionCategory.MoveLeft, InputPermissionCategory.MoveRight]);
/** The world's coordinates end at 30 million. */
const WORLD_LIMIT = 30_000_000;
/** A cell with nothing drawn: unexplored land, and a tile not drawn yet, show the HUD's sheet of clouds under the map (the book's,
 *  tools/clouds-art.mjs), soft and seamless however the picture moves, and cost nothing to fill. */
export const CLEAR = CLEAR_CELL;

/** @typedef {import('./live-tiles.js').LiveView} LiveView */

/** @param {number} x @param {number} z @param {number} scale @returns {LiveView} */
export function liveView(x, z, scale) {
    return { cellX: Math.floor(x / scale), cellZ: Math.floor(z / scale), scale };
}
/** The north-west corner of the window (blocks), as the terrain job lays it out (view.js collectRows). @param {LiveView} view
 */
export function viewOrigin(view) {
    const corner = windowCorner(view, LIVE_COLS, LIVE_ROWS);
    return { x: corner.x * view.scale, z: corner.y * view.scale };
}
/** @param {number} degrees @returns {number} the same turn within [-180, 180) */
function wrapDegrees(degrees) {
    return ((((degrees + 180) % 360) + 360) % 360) - 180;
}
/** The pan (blocks) of a turn of the view: the map follows the mouse (the turn to the right drags the map right, so the view moves
 *  west; looking down drags it down, so the view moves north).
 *  @param {{x:number,y:number}} before @param {{x:number,y:number}} after the rotations (x the look down, y the yaw)
 *  @param {number} scale blocks a cell @returns {{x:number,z:number}} */
export function dragPan(before, after, scale) {
    const yaw = wrapDegrees(after.y - before.y), pitch = after.x - before.x;
    return { x: -yaw * DRAG_CELLS_PER_DEGREE * scale, z: -pitch * DRAG_CELLS_PER_DEGREE * scale };
}
/** Whether the turn drags without sneak: a finger on a phone or a controller's stick turns the view only to drag it, a mouse also moves
 *  when the player only means to reach for something. @param {string|undefined} mode the engine's InputMode */
export function turnAlwaysDrags(mode) {
    return mode === 'Touch' || mode === 'Gamepad';
}
export { placePicture };
/** Writes one cell of a row array, clipped to it. @param {string[]} rows @param {number} row @param {number} col @param {string} cell */
function stampCell(rows, row, col, cell) {
    const line = rows[row];
    if (line === undefined || col < 0 || col >= line.length) return;
    rows[row] = line.slice(0, col) + cell + line.slice(col + 1);
}

/**
 * @param {object} deps
 * @param {{minimap:{store:any, layerOf:(player:any)=>number}, markersOf:(player:any)=>import('./view.js').Marker[]}} deps.atlas the map runtime
 * @param {ReturnType<import('./actionbar.js').createActionBarBus>} deps.actionBar
 * @param {{acquire:(player:any, categories:readonly any[])=>boolean, release:(player:any)=>void}} deps.input the input lock
 * @param {{get:(key:string)=>any, set:(key:string, raster:any)=>void}} deps.coldCache the decoded saved chunks (book/raster-cache.js)
 * @param {import('./saved-keys.js').SavedKeys} deps.savedKeys
 * @param {(scope:string, error:unknown)=>void} deps.report
 * @param {{isActive:(player:any)=>boolean, close:(player:any)=>unknown}} [deps.model] the model view: it holds the same lock
 */
export function installLiveMap({ atlas, actionBar, input, coldCache, savedKeys, report, model }) {
    const store = atlas.minimap.store;
    /** @typedef {ReturnType<typeof openState>} LiveState */
    const sessions = createInputSessions({
        input, report, scope: 'live map', locked: LOCKED,
        // Damage and a respawn close it without a chat line: the player sees why. A hurt player keeps their knockback (no teleport to
        // put their look back: a player's teleport cannot keep its velocity).
        onExit: (player, state, reason) => {
            finish(player, /** @type {LiveState} */ (state), true, reason !== 'hurt');
            sessions.end(player);
        },
        onJump: player => { close(player); },
        onSneak: (player, state, pressed) => grab(player, /** @type {LiveState} */ (state), pressed),
        onZoom: (_player, state, delta) => {
            const zoom = Math.max(0, Math.min(LIVE_SCALES.length - 1, state.zoom + delta));
            if (zoom !== state.zoom) { state.zoom = zoom; state.dirty = true; }
        },
        onLeave: (_playerId, state) => logSession(/** @type {LiveState} */ (state)),
    });
    let lastSlowLog = -LOG_TICKS;
    /** The state of each player's last session, kept for the next opening (open): its tiles, its store answers and its revision.
     *  Dropped when the player leaves. @type {Map<string, LiveState>} */
    const keptStates = new Map();
    world.afterEvents.playerLeave?.subscribe(guard('live map leave', ({ playerId }) => { keptStates.delete(playerId); }, report));
    let renderCursor = 0;
    /** A session's state, with the store its tiles read: the minimap's chunks first (its memory and its unsaved writes), then the saved
     *  ones already read; a saved chunk not read yet is queued, and the tiles over it are drawn again once it lands.
     *  @param {import('@minecraft/server').Player} player */
    function openState(player) {
        const snap = snapshot(player);
        const at = snap.location, rotation = player.getRotation();
        const dimensionId = snap.dimensionId, layerY = atlas.minimap.layerOf(player);
        const { terrain, wanted, regionsWanted } = createLiveTerrain({ store, coldCache, savedKeys, world, dimensionId, layerY });
        /** The reference height of every tile of the session: the ground under the player when it opened (ground.js: not their feet
         *  while they fly, which put the land far below and showed bands of clouds at the top of every row of tiles). */
        const ref = viewReference(Math.floor(at.y) - 1, groundAt(store, dimensionId, layerY, at.x, at.z));
        const tileView = createTileView({ cap: TILE_CAP,
            jobOptions: (frame, scale) => ({ ...frame, scale, dimensionId, layerY, fallbacks: [], fog: true, wholeChunks: true,
                margins: liveMargins(scale),
                // The store the job reads: the part of a store's interface view.js resolveChunk uses.
                store: /** @type {any} */ (terrain), unknownGlyph: CLEAR, tilt: reliefTilt(scale), refBlocks: ref,
                // On cells this large a tall crown over a clearing stood as a bar of shade: trees stand at most CROWN_BLOCKS over the ground.
                crownBlocks: CROWN_BLOCKS }) });
        return {
            dimensionId, layerY, terrain, wanted, regionsWanted, ref, tileView,
            /** The tiles drawn so far (tileView's). */
            tiles: tileView.tiles,
            /** Where the player looked (put back when the map closes) and the facing their marker shows. */
            rotation: { x: rotation.x, y: rotation.y },
            /** The turn read on the last tick; whether sneak is held (the drag), since when and how far it moved the map; the ticks left
             *  waiting for the levelling teleport to land. */
            base: { x: rotation.x, y: rotation.y }, dragging: false, dragTick: 0, dragMoved: 0, levelling: 0,
            zoom: DEFAULT_LIVE_ZOOM, x: at.x, z: at.z,
            /** The store revision the tiles were last checked against and when; whether chunks came in from disk since out-of-date tiles
             *  were last drawn (they are then drawn again sooner). */
            revision: store.revision(), checkTick: system.currentTick, coldLanded: false,
            /** The last window put together (undressed), its view and its window: what fills a tile not drawn yet, moved to where the
             *  view is. @type {{rows:string[], view:LiveView}|undefined} */
            last: undefined,
            /** @type {LiveView|undefined} the view last presented */
            shown: undefined,
            /** @type {string|undefined} */ text: undefined,
            sentTick: -1000, presentTick: -1000, markerTick: -1000, dirty: true,
            opened: system.currentTick,
            stats: { jobs: 0, tiles: 0, jobMs: 0, jobTicks: 0, worstMs: 0, firstMs: -1, presents: 0, presentMs: 0, sent: 0, chars: 0, reads: 0,
                readMs: 0, drags: 0, coverTicks: -1, kept: 0 },
        };
    }

    /** @param {import('@minecraft/server').Player} player @returns {boolean} */
    function open(player) {
        if (sessions.has(player.id)) return false;
        // The model view holds the same lock and gives it back once its camera has landed: it closes, and the next use opens the map.
        if (model?.isActive(player)) { model.close(player); return false; }
        let state;
        try { state = openState(player); } catch (error) { report('live map', error); return false; }
        // The tiles of the last session, when they stand on the same reference (the same dimension, layer and ground under the player):
        // the map opens on the 3D picture already drawn, and only the chunks the store changed since are drawn again (readChanges replays
        // them from its revision). Opened anew every time, the map showed a flat picture for seconds at every opening (2026-11-15).
        const kept = keptStates.get(player.id);
        if (kept !== undefined && kept.dimensionId === state.dimensionId && kept.layerY === state.layerY && kept.ref === state.ref) {
            Object.assign(state, { terrain: kept.terrain, tileView: kept.tileView, tiles: kept.tiles, wanted: kept.wanted,
                regionsWanted: kept.regionsWanted, revision: kept.revision });
            state.stats.kept = kept.tiles.size;
        }
        keptStates.delete(player.id);
        if (!sessions.begin(player, state)) { tell(player, 'live_busy'); return false; }
        try { player.onScreenDisplay.setHudVisibility(HudVisibility.Hide, [...HIDDEN_HUD]); }
        catch (error) { report('live map hud', error); }
        tell(player, 'live_on');
        diagCounts.liveOpens++;
        return true;
    }
    /** @param {import('@minecraft/server').Player} player @param {LiveState} state @param {boolean} quiet
     *  @param {boolean} [restore] put the player's look back where it was when the map opened */
    function finish(player, state, quiet, restore = true) {
        try { player.onScreenDisplay.setHudVisibility(HudVisibility.Reset, [...HIDDEN_HUD]); } catch (error) { report('live map hud', error); }
        // Looking where they looked before the drags turned them.
        if (restore) try { player.teleport(player.location, { rotation: state.rotation }); } catch (error) { report('live map', error); }
        try { player.onScreenDisplay.setActionBar(BLANK_ACTIONBAR); } catch { /* a player leaving has no HUD */ }
        // The minimap paints again on its next tick (it lost its frame while held).
        actionBar.hold(player, 0);
        logSession(state);
        keptStates.set(player.id, state);
        if (!quiet) tell(player, 'live_off');
    }
    /** @param {import('@minecraft/server').Player} player @param {boolean} [quiet] */
    function close(player, quiet = false) {
        const state = sessions.state(player.id);
        if (state === undefined) return false;
        sessions.end(player);
        finish(player, state, quiet);
        return true;
    }
    /** @param {import('@minecraft/server').Player} player @param {string} request on, off or nothing (switch) */
    function change(player, request) {
        if (request !== '' && request !== 'on' && request !== 'off') { tell(player, 'live_usage'); return false; }
        const want = request === '' ? !sessions.has(player.id) : request === 'on';
        return want ? open(player) : close(player);
    }

    /** One line in the content log per session: what its tiles cost, what it sent and what it read. @param {LiveState} state */
    function logSession(state) {
        const s = state.stats;
        const seconds = ((system.currentTick - state.opened) / 20).toFixed(1);
        const avg = (/** @type {number} */ total, /** @type {number} */ count) => (count ? (total / count).toFixed(1) : '0');
        console.warn(`${LOG_TAG} live map ${seconds} s: ${s.jobs} jobs drew ${s.tiles} tiles (${avg(s.jobMs, s.jobs)} ms script over `
            + `${avg(s.jobTicks, s.jobs)} ticks each, worst ${s.worstMs} ms, first picture ${s.firstMs} ms), ${s.kept} tiles kept from the last `
            + `session, window covered `
            + `after ${s.coverTicks} ticks, ${s.drags} drags, ${s.presents} presents `
            + `(${avg(s.presentMs, s.presents)} ms), ${s.sent} sent (${avg(s.chars, s.sent)} chars), ${s.reads} disk reads (${s.readMs} ms), `
            + `${state.tiles.size} tiles kept`);
    }
    /** Sneak pressed: the drag starts from the look of this moment; let go: a short tap without a move brings the map back to the
     *  player, and the look is put back to level for the next drag. @param {import('@minecraft/server').Player} player @param {LiveState} state
     *  @param {boolean} pressed */
    function grab(player, state, pressed) {
        const now = system.currentTick;
        if (pressed) {
            const rotation = player.getRotation();
            state.dragging = true; state.dragTick = now; state.dragMoved = 0;
            state.base = { x: rotation.x, y: rotation.y };
            state.stats.drags++;
            return;
        }
        if (!state.dragging) return;
        state.dragging = false;
        if (now - state.dragTick <= TAP_TICKS && state.dragMoved < 1) {
            state.x = player.location.x; state.z = player.location.z; state.dirty = true;
        }
        level(player, state, LEVEL_PITCH);
    }
    /** Puts the look back to level when it is past `limit`, by a teleport to the same place; its turn is not a drag until it lands.
     *  @param {import('@minecraft/server').Player} player @param {LiveState} state @param {number} limit */
    function level(player, state, limit) {
        const rotation = player.getRotation();
        if (Math.abs(rotation.x) <= limit || state.levelling > 0) return;
        player.teleport(player.location, { rotation: { x: 0, y: rotation.y } });
        state.levelling = 10;
    }
    /** The pan of a tick: the turn since the last tick while the drag is held (or always, on a phone or a controller), then the stick.
     *  @param {import('@minecraft/server').Player} player @param {LiveState} state */
    function steer(player, state) {
        const scale = LIVE_SCALES[state.zoom];
        const rotation = player.getRotation();
        let mode;
        try { mode = String(player.inputInfo.lastInputModeUsed); } catch { mode = undefined; }
        const always = turnAlwaysDrags(mode);
        if (state.levelling > 0) {
            // Until the levelling teleport lands (the look comes back near level) the turn is not a drag; past ten ticks it is anyway.
            state.levelling = Math.abs(rotation.x) <= LEVEL_PITCH / 2 ? 0 : state.levelling - 1;
            state.base = { x: rotation.x, y: rotation.y };
            return;
        }
        let dx = 0, dz = 0;
        if (state.dragging || always) {
            const pan = dragPan(state.base, rotation, scale);
            dx = pan.x; dz = pan.z;
        }
        state.base = { x: rotation.x, y: rotation.y };
        if (always && !state.dragging) level(player, state, ALWAYS_LEVEL_PITCH);
        try {
            const move = player.inputInfo.getMovementVector();
            // Forward goes north (up the screen), the stick's x is positive to the left.
            if (Math.hypot(move.x, move.y) > 0.05) { dx -= move.x * STICK_CELLS * scale; dz -= move.y * STICK_CELLS * scale; }
        } catch { /* no input info: the turn alone */ }
        if (dx === 0 && dz === 0) return;
        state.dragMoved += Math.hypot(dx, dz) / scale;
        state.x = Math.max(-WORLD_LIMIT, Math.min(WORLD_LIMIT, state.x + dx));
        state.z = Math.max(-WORLD_LIMIT, Math.min(WORLD_LIMIT, state.z + dz));
    }
    /** A chunk changed (the store's or the disk's): its answer is asked again, the tiles over it are drawn again, and so is the job in
     *  progress when it covers it (the job collected its rows before, and would keep the old chunk as a fresh tile).
     *  @param {LiveState} state @param {number} cx @param {number} cz */
    function touchChunk(state, cx, cz) {
        state.terrain.forgetChunk(cx, cz);
        state.tileView.touch(cx, cz);
    }
    /** A region summary came in: its chunks' answers are asked again and the tiles over the region are drawn again.
     *  @param {LiveState} state @param {number} rx @param {number} rz */
    function touchRegion(state, rx, rz) {
        const cx0 = rx * REGION_CHUNKS, cz0 = rz * REGION_CHUNKS, cx1 = cx0 + REGION_CHUNKS - 1, cz1 = cz0 + REGION_CHUNKS - 1;
        for (let cz = cz0; cz <= cz1; cz++) for (let cx = cx0; cx <= cx1; cx++) state.terrain.forgetChunk(cx, cz);
        state.tileView.touch(cx0, cz0, cx1, cz1);
    }
    /** Marks the tiles over the chunks the store changed as out of date (every CHANGE_TICKS). @param {LiveState} state @param {number} tick */
    function readChanges(state, tick) {
        if (tick - state.checkTick < CHANGE_TICKS) return;
        state.checkTick = tick;
        const revision = store.revision();
        if (revision === state.revision) return;
        const delta = store.changesSince(state.revision);
        state.revision = revision;
        if (delta.overflow) {
            state.tileView.staleAll();
            state.terrain.forgetAll();
            return;
        }
        for (const change of delta.changes) {
            if (change.dimensionId === state.dimensionId && change.layerY === state.layerY) touchChunk(state, change.cx, change.cz);
        }
    }
    /** Works on the job in progress for up to the budget less what the tick already spent on the disk (`spent`, ms), starting the next
     *  one the view needs (tile-view.js).
     *  @param {LiveState} state @param {number} tick @param {number} spent */
    function render(state, tick, spent) {
        // A zoom or a drag past it leaves a job's tiles off the screen: tile-view.js drops it, so the tiles the view needs start at once.
        // No flat picture: the map is 3D from its first tile, the middle first, and a zoom shows the last picture rescaled until its own
        // tiles land (the flat drafts of 2026-11-15 flipped from 2D to 3D everywhere and took more script than the 3D). The disk reads of
        // the tick come out of its budget.
        // The minimap's sections ran before in this tick (its scan above all): the map takes what they left of the tick's target, the first
        // picture excepted.
        const budget = state.stats.firstMs < 0 ? Math.max(MIN_RENDER_MS, FIRST_BUDGET_MS - spent)
            : withinTick(RENDER_BUDGET_MS - spent, tickProfile.spent(tick) + spent, MIN_RENDER_MS);
        const finished = state.tileView.work(liveView(state.x, state.z, LIVE_SCALES[state.zoom]), LIVE_WINDOW, {
            tick, budget, stepRows: STEP_ROWS,
            refreshTicks: state.coldLanded ? COLD_REFRESH_TICKS : REFRESH_TICKS, onRefresh: () => { state.coldLanded = false; },
            // Zoomed out, a chunk not in memory is drawn from its region's summary.
            before: job => { state.terrain.coarse = job.scale >= COARSE_SCALE; },
            // The light of the map's layer (light-phase.js): no sun shadow on the overworld's surface at night; tiles of the other light are drawn again.
            shadows: sunShadows(lightPhaseNow(world, system), state.dimensionId, state.layerY) });
        if (finished === undefined) return;
        const { job, tiles, changed } = finished;
        // A job whose tiles came out as they were sends no new frame (a frame is about 100 kB of actionbar).
        if (changed !== undefined) state.dirty = true;
        const s = state.stats;
        if (job === undefined) return;
        s.jobs++; s.tiles += tiles; s.jobMs += job.spent; s.jobTicks += job.ticks; s.worstMs = Math.max(s.worstMs, job.spent);
        if (s.firstMs < 0) s.firstMs = job.spent;
        if (job.spent > SLOW_JOB_MS && tick - lastSlowLog >= LOG_TICKS) {
            lastSlowLog = tick;
            console.warn(`${LOG_TAG} live map: slow job ${job.spent} ms script over ${job.ticks} ticks for ${tiles} ${job.why} tiles at `
                + `${job.scale} blocks a cell, ${state.wanted.size} chunks waiting for the disk`);
        }
    }
    /** Reads the queued region summaries (REGION_READS a tick: each is 256 chunks), then the queued saved chunks within the tick's budget;
     *  the tiles over each are drawn again. @param {LiveState} state */
    function readCold(state) {
        if (state.wanted.size === 0 && state.regionsWanted.size === 0) return;
        const began = Date.now();
        let reads = 0;
        for (const [key, { rx, rz }] of state.regionsWanted) {
            if (reads >= REGION_READS) break;
            state.regionsWanted.delete(key);
            if (store.summaryLoaded?.(state.dimensionId, state.layerY, rx * REGION_CHUNKS, rz * REGION_CHUNKS) === false) {
                reads++;
                try { store.summary?.(state.dimensionId, state.layerY, rx * REGION_CHUNKS, rz * REGION_CHUNKS); }
                catch (error) { report('live map region', error); }
            }
            touchRegion(state, rx, rz);
            state.coldLanded = true;
        }
        for (const [key, at] of state.wanted) {
            if (reads >= COLD_READS || (reads > 0 && Date.now() - began >= COLD_READ_MS)) break;
            state.wanted.delete(key);
            // Another reader (a book capture, another player's map) may have brought it in already: it lands here all the same.
            if (coldCache.get(key) !== undefined) { touchChunk(state, at.cx, at.cz); state.coldLanded = true; continue; }
            reads++;
            try {
                const text = world.getDynamicProperty(key);
                const raster = typeof text === 'string' ? decode(text) : undefined;
                if (!raster) continue;
                coldCache.set(key, raster);
                // Its region's summary learns it too: the next zoomed-out map of this land needs no read of it.
                store.noteSummary?.(state.dimensionId, state.layerY, at.cx, at.cz, raster);
                touchChunk(state, at.cx, at.cz);
                state.coldLanded = true;
            } catch (error) { report('live map read', error); }
        }
        state.stats.reads += reads;
        state.stats.readMs += Date.now() - began;
    }
    /** Shows the view put together from its tiles, with the markers, when anything of it changed.
     *  @param {import('@minecraft/server').Player} player @param {LiveState} state @param {number} tick */
    function present(player, state, tick) {
        const view = liveView(state.x, state.z, LIVE_SCALES[state.zoom]);
        const shown = state.shown;
        const moved = shown === undefined || shown.cellX !== view.cellX || shown.cellZ !== view.cellZ || shown.scale !== view.scale;
        const keepAlive = tick - state.sentTick >= KEEPALIVE_TICKS;
        if (!(moved || state.dirty || keepAlive || tick - state.markerTick >= MARKER_TICKS)) return;
        if (tick - state.presentTick < (moved ? MOVING_PRESENT_TICKS : PRESENT_TICKS) && !keepAlive) return;
        // Nothing to show before the first tiles land (a few ticks): the minimap's last frame stays until then.
        if (state.tiles.size === 0 && state.last === undefined) return;
        const began = Date.now();
        const visible = windowTiles(view, LIVE_COLS, LIVE_ROWS);
        const missing = countTiles(visible, (tx, ty) => state.tiles.peek(view.scale, tx, ty) === undefined);
        // How soon the opening view was whole (the content log's session line): every tile drawn in 3D.
        const s = state.stats;
        if (s.coverTicks < 0 && missing === 0) s.coverTicks = tick - state.opened;
        // A tile not drawn yet (a zoom, a drag faster than the ring) shows the last window moved or rescaled to where the view is: by one
        // zoom step at most (several steps at once blew each old cell up into a block of 4 x 4 to 16 x 16 cells, 2026-11-14).
        const last = state.last;
        const ratio = last === undefined ? Infinity : Math.max(last.view.scale / view.scale, view.scale / last.view.scale);
        const fallback = missing > 0 && last !== undefined && ratio <= 2
            ? placePicture(last.rows, last.view, LIVE_WINDOW, view, LIVE_WINDOW, CLEAR) : undefined;
        const rows = composeWindow(state.tiles, view, LIVE_COLS, LIVE_ROWS, CLEAR, fallback);
        state.last = { rows: rows.slice(), view };
        dress(player, state, view, rows);
        const text = encodeLive(rows);
        if (text !== state.text || keepAlive) {
            // About 37,000 characters through a native call: inside the present (tick-profile.js).
            const sending = Date.now();
            player.onScreenDisplay.setActionBar(text);
            tickProfile.within('live send', Date.now() - sending);
            state.text = text;
            state.sentTick = tick;
            state.stats.sent++;
            diagCounts.liveFrames++;
            state.stats.chars += text.length;
        }
        state.shown = view;
        state.dirty = false;
        state.presentTick = tick;
        state.markerTick = tick;
        state.stats.presents++;
        state.stats.presentMs += Date.now() - began;
    }
    /** The places, deaths and mobs (the mobs only close in: at 4 blocks a cell and more their faces would cover the land), the pins of
     *  places off the screen, and the player's own arrow at their ground's height, facing where they looked when the map opened.
     *  @param {import('@minecraft/server').Player} player @param {LiveState} state @param {LiveView} view @param {string[]} rows */
    function dress(player, state, view, rows) {
        /** @type {import('./view.js').Marker[]} */
        let markers = [];
        let pins = false;
        try {
            markers = atlas.markersOf(player);
            if (view.scale > 2) markers = markers.filter(marker => marker.stamp === 'place' || marker.stamp === 'death-x');
            pins = mapLayers(player).pins === true;
        } catch (error) { report('live map markers', error); }
        dressLines({ cols: LIVE_COLS, rows: LIVE_ROWS, centerX: view.cellX * view.scale, centerZ: view.cellZ * view.scale, scale: view.scale,
            dimensionId: state.dimensionId, layerY: state.layerY, store: /** @type {any} */ (state.terrain), markers, pins, compactPlaces: view.scale > 1 },
            rows, LIVE_COLS, LIVE_ROWS);
        const at = player.location, origin = viewOrigin(view);
        const lift = Math.round((Math.floor(at.y) - 1 - state.ref) * reliefTilt(view.scale));
        const col = Math.floor((at.x - origin.x) / view.scale), row = Math.floor((at.z - origin.z) / view.scale) - lift;
        // On its opaque plate: a glyph replaces its cell, and the plain arrow showed the sheet of clouds round it.
        const arrow = locatorGlyphs(state.rotation.y, LOCATOR_BADGE_BASE);
        if (arrow) for (let dr = -1; dr <= 1; dr++) for (let dc = -1; dc <= 1; dc++) stampCell(rows, row + dr, col + dc, arrow[dr + 1][dc + 1]);
    }

    system.runInterval(guard('live map tick', () => {
        if (sessions.size === 0) return;
        const tick = system.currentTick;
        const list = sessions.list();
        // One job in progress gets the tick's budget, in turn: two players with the map open do not double the tick.
        const turn = renderCursor++ % list.length;
        list.forEach(([id, state], n) => {
            const player = /** @type {import('@minecraft/server').Player|undefined} */ (world.getEntity(id));
            if (!player?.isValid) { sessions.forget(id); return; }
            try {
                // The map is of the dimension and the layer it opened on.
                if (snapshot(player).dimensionId !== state.dimensionId) { close(player, true); return; }
                actionBar.hold(player, HOLD_TICKS);
                const began = Date.now();
                steer(player, state);
                readChanges(state, tick);
                readCold(state);
                const read = Date.now();
                if (n === turn) render(state, tick, read - began);
                const rendered = Date.now();
                present(player, state, tick);
                // Into the add-on's profile (tick-profile.js: one line a minute in the content log).
                tickProfile.add('live reads', read - began, tick);
                tickProfile.add('live tiles', rendered - read, tick);
                tickProfile.add('live present', Date.now() - rendered, tick);
            } catch (error) { report('live map', error); }
        });
    }, report), 1);
    return { open, close, change, isActive: (/** @type {{id:string}} */ player) => sessions.has(player.id) };
}
