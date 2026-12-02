// Progressive terrain scanner. A four-column overview covers each visible
// chunk, then a sixteen-column stage covers every visible chunk, before any
// chunk is refined further (breadth first, nearest and leading edge first).
// Visible first: while the player stands or walks, the chunks the minimap shows reach their full 256 columns before a
// look-ahead, distant, coarse or reserve chunk gets one (previews of those would only delay the picture the player is
// looking at). Past FAST_SPEED the movement lane keeps its share: visible detail owns seven of eight service turns and
// distant previews cannot continually postpone it as the player moves.
import { COARSE_SAMPLES, COARSE_STEP, GRID_SAMPLES, GRID_STEP, OVERVIEW_SAMPLES, SAMPLE_ORDER as ORDER, SAMPLE_RANK } from './sample-order.js';
export { COARSE_SAMPLES, COARSE_STEP, GRID_SAMPLES, GRID_STEP, OVERVIEW_SAMPLES, SAMPLE_ORDER } from './sample-order.js';
import { queuePlan } from './scan-queue-plan.js';
import { heightRangeOf, isSurfaceLayer } from './layers.js';
import { CHUNK, createRaster, heightOf, setPixel } from './raster.js';
import { chunkKey, PREVIEW_CAP } from './store.js';
import { BIOME_LOOKS } from './biome-colors.generated.js';

/** The saved chunks a session remembers having looked at the biome of (scanner recolour); past it the set starts over. */
export const LOOKED_CAP = 16384;
/** The saved chunks waiting to be read again for the colours of their biome; past it the oldest waiting is given up. */
export const RECOLOUR_CAP = 4096;
/** How many of them are marked for a rescan at once (each marking rebuilds the scan's queues). */
export const RECOLOUR_BATCH = 8;
/** The cell in the middle of a chunk, whose ground the biome of a saved chunk is read at. */
const MIDDLE_CELL = 8 * 16 + 8;
import { isUnloadedError, sampleColumn, surfaceOrigin, UNKNOWN_HEIGHT, RAY_ORIGIN_Y } from './scan.js';

export const CHECK_EVERY = 4;
// Columns a tick may sample: measured in game, a surface ray is 39.1 us, so 40 rays are about 1.6 ms of native time, inside the
// 2 ms deadline, which stays the authority: a slow tick stops early whatever the cap says.
export const RAY_MODE_COLUMNS = 40;
export const MAX_CACHE_READS = 32;
// Tiered scan budget. A tick's scan is URGENT while the picture the player is looking at is not complete: a visible chunk still
// lacks its 256 columns, the layer (band) or dimension changed, the player teleported, or moves fast enough that the look-ahead
// lane matters. It then gets the big budget. Once everything visible is complete the remaining work (distant, reserve and
// look-ahead chunks) is BACKGROUND and gets a small one: measured in game, the same scan kept spending 1.6-3.9 ms per tick long
// after nothing visible was missing. The wall-time deadline stays the authority; the columns are a second cap (the interval's
// native-time budget scales with them, see `step`).
/** @typedef {'urgent'|'background'|'idle'} ScanTier `idle`: nothing is waiting, so the tick only keeps the retry of skipped chunks alive. */
// Doubled 2026-11-16 at the user's request ("duplicar el tema de los ticks para que sea mucho más rápido"): loading first, cost after.
// Half as much again 2026-11-19 ("DEBES AUMENTAR LA VELOCIDAD DE PINTADO MUCHISIMO MAS ... INTENTA DUPLICARLO O CUADRUPLICARLO"): only
// while the land on screen or about to be is missing (the urgent tier); a column costs a fifth of what it did (skyTop, the sea's surface).
export const URGENT_TICK_MS = 11;
export const URGENT_TICK_COLUMNS = 360;
// The land round the view the ticking area around the player loads (lookahead.js) is background work: four times the earlier 0.5 ms.
export const BACKGROUND_TICK_MS = 2;
export const BACKGROUND_TICK_COLUMNS = 32;
/** The longest a chunk the game keeps not loading waits between two tries: its waits double from NEAR_RETRY_TICKS (the game loads only
 *  the chunks close to the player for scripts; tried every four ticks, the ones round its edge took half the scan's time, 2026-11-16). */
export const UNLOADED_RETRY_MAX_TICKS = 4;
/** A change of layer, dimension or a jump of more than this many blocks in one tick (a teleport: sprinting is 0.28 blocks a tick,
 *  an elytra about 3) keeps the scan urgent for URGENT_HOLD_TICKS even if the cache already answers the new place. */
export const TELEPORT_BLOCKS = 16;
export const URGENT_HOLD_TICKS = 2;
/** Slack of the fractional native-time budget (40 reads of 1/40 must add up to exactly one tick). */
const BUDGET_EPSILON = 1e-9;
export const SKIP_RETRY_TICKS = 40;
export const NEAR_RETRY_TICKS = 4;
/** Blocks per tick above which a player counts as moving fast (sprinting is 0.28, a sprint jump about 0.33, elytra and boats
 *  more): the look-ahead lane then shares the budget with the visible area instead of waiting for it. */
export const FAST_SPEED = 0.3;
/** A chunk's preview is published when a stage completes (OVERVIEW_SAMPLES, COARSE_SAMPLES, GRID_SAMPLES), and past the grid only when
 *  its work is dropped half read (retire), so it goes on from there. Every 16 columns it was 16 previews a chunk (2026-11-15), every
 *  PREVIEW_STEP until 2026-11-20: each a raster built and copied, a summary worked out again, and a change the minimap drew its tiles
 *  again for, a few ticks before the whole chunk drew them once more. */
export const PREVIEW_STEP = 64;
/** @param {number} count the chunk's measured columns */
const previewDue = count => count === OVERVIEW_SAMPLES || count === COARSE_SAMPLES || count === GRID_SAMPLES;
const QUANTUM = 16;
/** The layers a focus remembers (a few bands left), and how far above a band one may be to give it its columns (inheritable). */
const LEFT_LAYERS = 4;
export const INHERIT_BLOCKS = 32;
/**
 * Copies a column of the band above into a band's raster when it is this band's too: the ray of the band above went down through the
 * blocks under it to a floor under this band (the air, and the plants it hops: their tops are higher), so this band's ray, cast from
 * inside that air, stops on the same floor; a liquid stops a ray, so none lies over that floor either. Known columns of the band above
 * only (a preview's first `samples` of ORDER), not its walls (a top at the band itself). Going down a cave, most of the new band is
 * known before a read (2026-11-20: the user's band changes drew after 11 to 17 ticks). A plant hanging at the very height of the new band
 * would make its read a wall there; the floor under it is drawn instead.
 * @param {{raster:ReturnType<typeof createRaster>, band:number, samples:number}} source @param {number} at @param {number} band
 * @param {ReturnType<typeof createRaster>} into @returns {boolean} whether it was copied
 */
export function inheritable(source, at, band, into) {
    if (source.samples < CHUNK * CHUNK && SAMPLE_RANK[at] >= source.samples) return false;
    const { raster } = source, code = raster.heights[at];
    if (code === 0 || raster.colors[at] === 0) return false;
    const top = /** @type {number} */ (heightOf(code)) - ((raster.fine?.[at] ?? 0) & 1);
    if (!(top < band) || top >= source.band) return false;
    into.colors[at] = raster.colors[at]; into.heights[at] = code;
    into.walls[at] = raster.walls?.[at] ?? 0; into.fine[at] = raster.fine?.[at] ?? 0;
    return true;
}
const POSITION_STEP = 4;
/** The phases of a scan turn: visible only, the distant turn (one in eight), the usual turn; each without and with the 2-block grid stage
 *  (a view of two blocks a cell, `center`'s `grid`). Built once, not a turn.
 *  @type {ReadonlyArray<readonly [ReadonlyArray<Phase>, ReadonlyArray<Phase>]>} */
// With the grid (a view of two blocks a cell, the minimap's) the visible chunks are read straight to the grid, nearest first, before
// anything else: such a view draws a chunk only from its grid on (view.js resolveChunk exact), each once, when it is right (2026-11-19,
// the user: "sigue pintando zonas mal y luego las vuelve a pintar bien"); the ring the move is about to show is read straight to its grid
// with them (outside a visible-only turn the grid stage takes the reveal ring), never to the coarse stages alone, which it does not draw.
const GRID_PHASES = /** @type {Array<[Phase[], Phase[]]>} */ ([
    [['overview', 'stage16', 'fine'], ['stage64', 'fine']],
    [['distant', 'overview', 'stage16', 'fine', 'coarse', 'reserve'], ['stage64', 'distant', 'fine', 'coarse', 'reserve']],
    [['overview', 'stage16', 'fine', 'distant', 'coarse', 'reserve'], ['stage64', 'fine', 'distant', 'coarse', 'reserve']],
]).map(([plain, grid]) => /** @type {const} */ ([Object.freeze(plain), Object.freeze(grid)]));

/** @param {any} dimension @param {number} cx @param {number} cz */
function loaded(dimension, cx, cz) {
    try {
        const at = { x: cx * CHUNK + 8, y: heightRangeOf(dimension).min + 1, z: cz * CHUNK + 8 };
        // The engine's own answer (2.x: "loaded and valid for use with scripting"), without making a block of the bottom of the chunk.
        if (typeof dimension?.isChunkLoaded === 'function') return dimension.isChunkLoaded(at) === true;
        if (typeof dimension?.getBlock !== 'function') return true;
        return dimension.getBlock(at) !== undefined;
    } catch { return false; }
}
const PHASE_SAMPLES = Object.freeze({ overview: OVERVIEW_SAMPLES, distant: OVERVIEW_SAMPLES, coarse: COARSE_SAMPLES,
    stage16: COARSE_SAMPLES, stage64: GRID_SAMPLES, fine: CHUNK * CHUNK, reserve: CHUNK * CHUNK });
/** The phases of a player's queue, each with its own position in it. @type {ReadonlyArray<Phase>} */
const PHASE_NAMES = Object.freeze(['overview', 'stage16', 'stage64', 'coarse', 'fine', 'distant', 'reserve']);
/** @typedef {'overview'|'stage16'|'stage64'|'fine'|'distant'|'coarse'|'reserve'} Phase */
/** @typedef {{dimensionId:string,cx:number,cz:number,originY:number,key:string,priority:number,urgent:boolean,visible:boolean,near:boolean,reveal:boolean}} Candidate
 *  `near` is the view plus the strip the next four-block focus step exposes; `reveal` adds the whole look-ahead lane. */
/** @typedef {{dimensionId:string,x:number,z:number,radius:number,originY:number,leadX:number,leadZ:number,fast:boolean,urgentUntil:number,overview:number,stage16:number,stage64:number,coarse:number,fine:number,distant:number,reserve:number,turn:number,queue:Candidate[],revealQueue?:Candidate[],index?:Map<string,number>,half:number,grid:boolean,incompleteAt?:number,incomplete?:boolean,left?:number[]}} Focus */
/** One chunk scan: its raster, how far it got, and the biome tints its columns have read (undefined: the tint switch was off when it started).
 *  @typedef {{raster:ReturnType<typeof createRaster>,cursor:number,materials:Map<string,import('./scan.js').Material>,tints:import('./color-resolver.js').ChunkTints|undefined,candidate?:Candidate,published?:number,inherit?:{raster:ReturnType<typeof createRaster>, band:number, samples:number}}} Work */
/** `tint` answers whether biome tints are read; it is asked once per chunk scan, never per column. `diagnose` keeps the per-tick diagnosis
 *  (`diagnosis()`) that the development tick meters read; without it `tier()` decides the tier and keeps nothing else.
 *  @param {{store:ReturnType<typeof import('./store.js').createStore>,getDimension:(id:string)=>any,now:()=>number,tick?:()=>number,viewHalf?:number,report?:(scope:string,error:unknown)=>void,tint?:()=>boolean,diagnose?:boolean}} deps */
export function createScanner({ store, getDimension, now, tick = now, viewHalf = 32, report, tint = () => true, diagnose = false }) {
    let lastWarning = -Infinity;
    /** What the scan did (the minimap's half-minute line reads it): columns sampled, reads that failed, tries on a chunk the game had not
     *  loaded (a fast flight outruns the game's loading), chunks read whole; and the steps that stopped on their budget (columns, ray
     *  budget or deadline: work was left) and those that found nothing to read (`bound`, `idle`, for the health line, diag.js). */
    const health = {samples:0, failures:0, lastError:'', unloaded:0, completed:0, recoloured:0, inherited:0, bound:0, idle:0};
    /** How far from the player (in chunks, the larger of the two axes) the game had chunks loaded for scripts, and the nearest it had
     *  one not loaded, since the last `reach()`: the land a minimap can be drawn from depends on the world's simulation distance. */
    let reach = { loaded: -1, unloaded: Infinity };
    /** The saved chunks whose biome this session looked at (lookAt), those of them waiting to be read again for its colours, oldest
     *  first, and (health.recoloured) how many were marked for it. @type {Set<string>} */
    const looked = new Set();
    /** @type {Map<string, Candidate>} */
    const recolours = new Map();
    /** @type {Map<string,Focus>} */
    const centers = new Map();
    /** @type {Map<string,Work>} */
    const active = new Map();
    /** Bumped whenever a chunk is done or skipped or the queues are rebuilt: what visibleIncomplete's answer depends on. */
    let progress = 0;
    /** @type {Map<string,number>} */
    const skipped = new Map();
    /** The tries in a row each chunk was found not loaded: its next wait doubles with them, up to UNLOADED_RETRY_MAX_TICKS.
     *  @type {Map<string,number>} */
    const misses = new Map();
    /** The wait before a chunk is tried again. @param {string} key @param {boolean} urgent */
    const retryAfter = (key, urgent) => (urgent
        ? Math.min(UNLOADED_RETRY_MAX_TICKS, NEAR_RETRY_TICKS * 2 ** Math.min(4, Math.max(0, (misses.get(key) ?? 1) - 1))) : SKIP_RETRY_TICKS);
    /** The skipped chunks whose last attempt failed on a native read (abandoned), as opposed to a chunk that is not loaded: only the
     *  diagnosis tells them apart, both back off the same way. @type {Set<string>} */
    const failedKeys = new Set();
    /** @type {Set<string>} */
    let interests = new Set();
    const done = new Set();
    let playerCursor = 0;
    let stale = true;
    let invalidated = store.invalidationRevision?.() ?? 0;
    /** Motion is measured displacement in blocks/tick, not camera direction.
     * @param {string} id @param {string} dimensionId @param {number} centerX @param {number} centerZ @param {number} radius @param {number} [originY] @param {{x:number,z:number}} [motion]
     * @param {number} [half] the blocks the player's view reaches each side of them (the scanner's `viewHalf` unless the view says)
     * @param {boolean} [grid] the view draws two blocks a cell: its visible chunks reach the 2-block grid (GRID_SAMPLES) before any of them
     *  is refined to all 256 columns */
    function center(id, dimensionId, centerX, centerZ, radius, originY = RAY_ORIGIN_Y, motion, half = viewHalf, grid = false) {
        const x = Math.floor(centerX / POSITION_STEP) * POSITION_STEP;
        const z = Math.floor(centerZ / POSITION_STEP) * POSITION_STEP;
        const speed = Math.hypot(motion?.x ?? 0, motion?.z ?? 0);
        const lead = speed >= 0.05 && Number.isFinite(speed) ? Math.min(96, Math.max(48, speed * 160)) : 0;
        // Quantize the look-ahead as well: small velocity noise never rebuilds
        // and sorts every player's queue on every tick.
        const leadX = lead ? Math.round((motion?.x ?? 0) / speed * lead / 8) * 8 : 0;
        const leadZ = lead ? Math.round((motion?.z ?? 0) / speed * lead / 8) * 8 : 0;
        const fast = speed >= FAST_SPEED;
        const current = centers.get(id);
        // A layer or dimension change or a teleport is urgent by itself, not only through the incomplete chunks it exposes.
        const jumped = current !== undefined && (current.dimensionId !== dimensionId || current.originY !== originY
            || Math.hypot(x - current.x, z - current.z) > TELEPORT_BLOCKS);
        const urgentUntil = jumped ? tick() + URGENT_HOLD_TICKS : current?.urgentUntil ?? -Infinity;
        const samePaintLead = current !== undefined && (current.fast && current.grid) === (fast && grid);
        if (current) { current.fast = fast; current.grid = grid; }
        if (samePaintLead && current && current.dimensionId === dimensionId && current.x === x && current.z === z && current.half === half
            && current.radius === radius && current.originY === originY && current.leadX === leadX && current.leadZ === leadZ) return;
        // The layers the player was on in this dimension, most recent first (a few): a band under one of them takes its columns from it
        // (inheritable).
        const left = current === undefined || current.dimensionId !== dimensionId ? []
            : current.originY === originY ? current.left ?? [] : [current.originY, ...(current.left ?? []).filter(y => y !== originY && y !== current.originY)].slice(0, LEFT_LAYERS);
        centers.set(id, { dimensionId, x, z, radius, originY, leadX, leadZ, fast, urgentUntil,
            overview: 0, stage16: 0, stage64: 0, coarse: 0, fine: 0, distant: 0, reserve: 0, turn: current?.turn ?? 0, queue: [], half, grid, left });
        stale = true;
    }
    /** @param {string} id */
    function drop(id) { if (centers.delete(id)) stale = true; }
    function rebuild() {
        const all = new Set();
        const urgent = new Set();
        for (const entry of centers.values()) {
            const { x, z, dimensionId, originY, half, radius, leadX, leadZ } = entry;
            const bx = Math.floor(x / CHUNK), bz = Math.floor(z / CHUNK);
            const plan = queuePlan(x - bx * CHUNK, z - bz * CHUNK, radius, half, leadX, leadZ, POSITION_STEP, entry.fast && entry.grid);
            entry.queue = []; entry.revealQueue = []; entry.index = new Map();
            for (const p of plan) {
                const cx = bx + p.cx, cz = bz + p.cz, key = chunkKey(dimensionId, originY, cx, cz);
                const c = { dimensionId, originY, cx, cz, key, priority:p.priority, visible:p.visible, urgent:p.urgent, near:p.near, reveal:p.reveal };
                entry.index.set(key, entry.queue.length); entry.queue.push(c);
                if (p.reveal) entry.revealQueue.push(c);
                if (p.urgent) urgent.add(key);
                all.add(key);
            }
            entry.overview = 0; entry.stage16 = 0; entry.stage64 = 0; entry.coarse = 0; entry.fine = 0; entry.distant = 0; entry.reserve = 0;
        }
        interests = all;
        for (const key of active.keys()) if (!all.has(key)) retire(key);
        for (const key of failedKeys) if (!all.has(key)) failedKeys.delete(key);
        for (const [key, retry] of skipped) {
            if (!all.has(key)) skipped.delete(key);
            else if (urgent.has(key)) skipped.set(key, Math.min(retry, tick() + retryAfter(key, true)));
        }
        for (const key of misses.keys()) if (!all.has(key)) misses.delete(key);
        store.retainPreviews?.(all);
        for (const key of done) if (!all.has(key)) done.delete(key);
        progress++;
        stale = false;
    }
    /** Whether a chunk of the player's view still lacks its 256 columns.
     *  @param {Focus} player */
    function visibleIncomplete(player) {
        // Asked at every turn of a step (each QUANTUM columns) and by the tier of every tick, it walked the whole queue each time: the
        // answer only changes when a chunk is done or skipped, or the queue is rebuilt (`progress`).
        if (player.incompleteAt === progress) return /** @type {boolean} */ (player.incomplete);
        let incomplete = false;
        for (const candidate of player.queue) if (candidate.visible && !done.has(candidate.key) && !skipped.has(candidate.key)) { incomplete = true; break; }
        player.incompleteAt = progress;
        player.incomplete = incomplete;
        return incomplete;
    }
    /** @param {Candidate} candidate @param {boolean} [failed] the native read failed (not just an unloaded chunk) */
    function abandon(candidate, failed = false) {
        if (failed) {
            // A native read that failed: what it read is not trusted.
            failedKeys.add(candidate.key);
            active.delete(candidate.key);
            store.dropPreview?.(candidate.dimensionId, candidate.originY, candidate.cx, candidate.cz);
        } else {
            // Not loaded (yet, or no longer): what was read of it stays, its preview on the maps and its work for when it loads. Both were
            // dropped, and a chunk at the edge of the land the game loads was read again and again from nothing while the maps showed
            // clouds where it had been drawn (2026-11-16).
            failedKeys.delete(candidate.key);
            misses.set(candidate.key, (misses.get(candidate.key) ?? 0) + 1);
        }
        skipped.set(candidate.key, tick() + retryAfter(candidate.key, candidate.urgent));
        progress++;
    }
    /** A saved chunk whose biome in its middle is drawn in a colour of its own (biome-colors.generated.js) is read again: it may have been
     *  saved before the map knew those colours, and a saved chunk is never read again otherwise (2026-11-19, the user's dappled forest
     *  stayed green). Once per chunk a session, one biome read at the chunk's ground; such a chunk waits in `recolours` and is marked for a
     *  rescan as an edit is (the saved picture shows until the new one replaces it) one at a time, only while no player's visible chunks
     *  are incomplete (releaseRecolour): land not seen yet comes first. Not without the biome tint (tint off), which these colours are.
     *  A chunk the store knows is in its biome's colours already (store.js recoloured: read whole with the tints, or of a biome without
     *  colours of its own, in this or an earlier session) is not looked at; one of a biome without colours of its own is remembered so.
     *  @param {Candidate} candidate @param {import('./raster.js').Raster} raster */
    function lookAt(candidate, raster) {
        if (!tint() || typeof store.invalidate !== 'function' || looked.has(candidate.key)) return;
        if (looked.size >= LOOKED_CAP) looked.clear();
        looked.add(candidate.key);
        const { dimensionId, originY, cx, cz } = candidate;
        if (store.recoloured?.(dimensionId, originY, cx, cz) === true) return;
        const y = heightOf(raster.heights[MIDDLE_CELL]);
        if (y === undefined) return;
        let biome;
        try { biome = getDimension(dimensionId).getBiome({ x: cx * CHUNK + 8, y, z: cz * CHUNK + 8 })?.id; } catch { return; }
        if (biome === undefined) return;
        if (!Object.prototype.hasOwnProperty.call(BIOME_LOOKS, biome)) { store.markRecoloured?.(dimensionId, originY, cx, cz, true); return; }
        if (recolours.size >= RECOLOUR_CAP) recolours.delete(/** @type {string} */ (recolours.keys().next().value));
        recolours.set(candidate.key, candidate);
    }
    /** Marks the next chunk waiting in `recolours` for a rescan (lookAt). */
    function releaseRecolour() {
        const next = recolours.entries().next();
        if (next.done) return;
        const [key, at] = next.value;
        recolours.delete(key);
        health.recoloured++;
        store.invalidate(at.dimensionId, at.originY, at.cx, at.cz);
    }
    /**
     * The band above a cave band the player was on, whose chunk here is read, to take columns from (inheritable): the nearest within
     * INHERIT_BLOCKS, read whole or to its grid. Undefined on the surface, and where none is.
     * @param {Candidate} candidate @param {Focus|undefined} player
     * @returns {{raster:ReturnType<typeof createRaster>, band:number, samples:number}|undefined}
     */
    function inheritSource(candidate, player) {
        if (player === undefined || !(player.left?.length) || isSurfaceLayer(candidate.originY)) return undefined;
        let best;
        for (const band of player.left) {
            // Cave bands only: the surface never draws in a cave (images/12.png, 2026-10-15), not even where its ray would be the band's.
            if (band <= candidate.originY || band - candidate.originY > INHERIT_BLOCKS || isSurfaceLayer(band)) continue;
            if (best !== undefined && band >= best.band) continue;
            // One key, the whole chunk first, then its preview (the scanner's candidates carry theirs: no key built twice).
            const key = chunkKey(candidate.dimensionId, band, candidate.cx, candidate.cz);
            const whole = store.peekWholeKey?.(key), preview = whole === undefined ? store.peekPreviewKey?.(key) : undefined;
            const raster = whole ?? preview;
            if (raster === undefined) continue;
            const samples = whole !== undefined ? CHUNK * CHUNK : /** @type {any} */ (preview).samples ?? 0;
            if (samples < GRID_SAMPLES) continue;
            best = { raster, band, samples };
        }
        return best;
    }
    /** @param {Candidate} candidate @param {Focus} [player] the focus it is read for (its bands left) @returns {Work} */
    function workFor(candidate, player) {
        let work = active.get(candidate.key);
        if (work) return work;
        // A fresh tint cache per chunk scan: the tint belongs to a place, so a chunk never borrows another's,
        // and a rescan after an edit reads again.
        work = { raster: createRaster(), cursor: 0, materials:new Map(), tints: tint() ? new Map() : undefined };
        const preview = store.peekPreviewKey ? store.peekPreviewKey(candidate.key)
            : store.peekPreview?.(candidate.dimensionId, candidate.originY, candidate.cx, candidate.cz);
        if (preview) {
            const count = preview.samples;
            for (let i = 0; i < count; i++) {
                const at = ORDER[i];
                work.raster.colors[at] = preview.colors[at]; work.raster.heights[at] = preview.heights[at];
                work.raster.walls[at] = preview.walls?.[at] ?? 0; work.raster.fine[at] = preview.fine?.[at] ?? 0;
            }
            work.cursor = count;
        }
        work.candidate = candidate;
        work.inherit = inheritSource(candidate, player);
        active.set(candidate.key, work);
        while (active.size > PREVIEW_CAP) retire(/** @type {string} */ (active.keys().next().value));
        return work;
    }
    /** Drops a chunk's work, its progress past the grid kept as a preview first (only the 4, 16 and 64 columns are published as the scan
     *  goes): a chunk taken up again goes on from it. @param {string} key */
    function retire(key) {
        const work = active.get(key);
        active.delete(key);
        if (work?.candidate !== undefined && work.cursor > GRID_SAMPLES && work.cursor < CHUNK * CHUNK && work.cursor !== work.published) publishPreview(work.candidate, work);
    }
    /** @param {Candidate} candidate @param {Work} work */
    function publishPreview(candidate, work) {
        const preview = createRaster();
        const count = work.cursor;
        const { colors, heights, walls, fine } = work.raster;
        // The block fill of the last complete stage: 8 x 8 blocks a sample of the overview, 4 x 4 of the coarse stage, 2 x 2 of the grid
        // (with its faces and its canopy: at the grid the 3D view draws the preview as it is, view.js flattened).
        const coarse = count < COARSE_SAMPLES ? OVERVIEW_SAMPLES : count < GRID_SAMPLES ? COARSE_SAMPLES : GRID_SAMPLES;
        const stride = coarse === OVERVIEW_SAMPLES ? 8 : coarse === COARSE_SAMPLES ? COARSE_STEP : GRID_STEP;
        for (let i = 0; i < coarse; i++) {
            const at = ORDER[i], bx = Math.floor(at % CHUNK / stride) * stride, bz = Math.floor(Math.floor(at / CHUNK) / stride) * stride;
            for (let dz = 0; dz < stride; dz++) for (let dx = 0; dx < stride; dx++) {
                const target = (bz + dz) * CHUNK + bx + dx;
                preview.colors[target] = colors[at]; preview.heights[target] = heights[at];
                if (coarse === GRID_SAMPLES) { preview.walls[target] = walls[at]; preview.fine[target] = fine[at]; }
            }
        }
        // Reveal each batch of measured block columns immediately. Only the
        // unsampled cells keep their approximation; persistence still requires
        // all 256 measurements. These positions also recover interrupted work.
        for (let i = 0; i < count; i++) {
            const at = ORDER[i];
            preview.colors[at] = colors[at]; preview.heights[at] = heights[at];
            preview.walls[at] = walls[at]; preview.fine[at] = fine[at];
        }
        work.published = count;
        store.putPreview?.(candidate.dimensionId, candidate.originY, candidate.cx, candidate.cz, preview, count, true);
    }
    /** Applies an edit invalidation and rebuilds a stale queue: what `step` and `tier` both need to be looking at current work. */
    function refresh() {
        const nextInvalidated = store.invalidationRevision?.() ?? 0;
        if (nextInvalidated !== invalidated) {
            // Restart the partial samples of the edited chunks, so an edit is never cleared by older data; every other chunk keeps its
            // work (an edit used to restart every player's scan and hold the tier urgent while two players mined).
            const since = store.invalidatedSince?.(invalidated);
            if (since && !since.overflow) for (const key of since.keys) { active.delete(key); done.delete(key); }
            else { active.clear(); done.clear(); }
            progress++;
            invalidated = nextInvalidated;
            stale = true;
        }
        if (stale) rebuild();
    }
    /** Why the last `tier()` call was urgent, and what the visible chunks that were not complete were doing (counts of chunks, summed
     *  over the players). @type {{reasons:{fast:boolean,hold:boolean,visible:boolean}, incomplete:{progress:number,skipped:number,abandoned:number,other:number}}} */
    let diagnosed = { reasons: { fast: false, hold: false, visible: false }, incomplete: { progress: 0, skipped: 0, abandoned: 0, other: 0 } };
    /** What the next scan tick should spend (see the tier constants): `urgent` while any player's visible area is incomplete, a
     *  layer, dimension or teleport change is fresh, or the player moves fast over a lane that is still incomplete; otherwise
     *  `background` while chunks of the radius still wait, `idle` when none does. Chunks backing off after an unloaded or failed read
     *  (`skipped`) are not waiting, and a fast player over complete terrain (a creative flight over explored land) is not urgent.
     *  The reasons are not exclusive; `diagnosis()` reports every one that applied (when the scanner was created with `diagnose`).
     *  @returns {ScanTier} */
    /** The columns a chunk has been read at so far: its work in progress or its published preview. @param {string} key */
    function samplesOf(key) {
        return Math.max(active.get(key)?.cursor ?? 0, (store.peekPreviewKey?.(key) ?? undefined)?.samples ?? 0);
    }
    function tierOf() {
        refresh();
        const at = tick();
        let fast = false, hold = false, visible = false;
        const incomplete = diagnose ? { progress: 0, skipped: 0, abandoned: 0, other: 0 } : undefined;
        for (const player of centers.values()) {
            if (player.urgentUntil > at) hold = true;
            let lane = false;
            for (const candidate of player.revealQueue ?? []) {
                if (done.has(candidate.key)) continue;
                // Moving fast, a chunk of a 2-block view read to its grid is drawn as it is (view.js flattened): what is left of it is
                // detail for the background. Its refinement kept the scan urgent for the whole of a flight (4.5 ms a tick, the minimap's
                // tiles starved and drew flat drafts, 2026-11-16).
                if (player.fast && player.grid && samplesOf(candidate.key) >= GRID_SAMPLES) continue;
                const waiting = !skipped.has(candidate.key);
                if (waiting) lane = true;
                if (!candidate.visible) continue;
                if (!waiting) { if (incomplete) incomplete[failedKeys.has(candidate.key) ? 'abandoned' : 'skipped']++; }
                else {
                    visible = true;
                    if (incomplete) incomplete[active.has(candidate.key) ? 'progress' : 'other']++;
                }
            }
            if (player.fast && lane) fast = true;
        }
        if (incomplete) diagnosed = { reasons: { fast, hold, visible }, incomplete };
        if (fast || hold || visible) return 'urgent';
        return interests.size - done.size - skipped.size > 0 ? 'background' : 'idle';
    }
    /** @param {number} deadline @param {{columns?:number,reads?:number}} [limits] caps for this call (a scan tier or the join
     *  warm-up): columns (each is 1 / RAY_MODE_COLUMNS of a tick's native time in the ray budget, so 120 columns may hold three
     *  ticks' worth of rays, and the deadline is what stops a slow one) and saved-chunk reads; without them a tick holds the native
     *  time of RAY_MODE_COLUMNS rays and MAX_CACHE_READS saved-chunk reads
     *  @returns {number} sampled columns */
    function step(deadline, limits = {}) {
        const maxColumns = limits.columns ?? Infinity;
        const maxReads = Math.min(MAX_CACHE_READS, limits.reads ?? MAX_CACHE_READS);
        refresh();
        const players = [...centers.values()];
        if (!players.length) return 0;
        // Saved chunks waiting for the colours of their biome are marked for a rescan, a few at a time, once no player's visible land is
        // incomplete: land not seen yet comes first.
        if (recolours.size > 0 && !players.some(player => visibleIncomplete(player))) {
            for (let n = 0; n < RECOLOUR_BATCH && recolours.size > 0; n++) releaseRecolour();
            refresh();
        }
        // Revisit only unloaded work whose game-tick backoff expired.
        for (const [key, retry] of skipped) if (tick() >= retry) {
            skipped.delete(key);
            progress++;
            // Only the phases past it go back to it: every phase back to the start made the selection walk the whole queue again at each
            // retry, every tick while chunks round the edge of the loaded land were retried.
            for (const player of players) {
                const at = player.index?.get(key);
                if (at === undefined) continue;
                for (const phase of PHASE_NAMES) if (player[phase] > at) player[phase] = at;
            }
        }
        let scanned = 0, reads = 0, probes = 0, idleTurns = 0, timeUp = false;
        /** @type {import('./scan.js').RayBudget} */
        // A tick is one unit of native time; a read takes 1 / the cap of its dimension's sampler (set per column below).
        const rayBudget = { remaining: Number.isFinite(maxColumns) ? maxColumns / RAY_MODE_COLUMNS : 1, cost: 1 / RAY_MODE_COLUMNS, unavailable: false, exhausted: false };
        while (now() < deadline && scanned < maxColumns && reads < maxReads && probes < MAX_CACHE_READS && rayBudget.remaining > BUDGET_EPSILON) {
            const player = players[playerCursor++ % players.length];
            /** @type {Candidate|undefined} */
            let selected;
            /** @type {Phase} */ let phase = 'overview';
            // Keep this counter across focus rebuilds: movement must neither
            // starve exact detail nor restart the distant-work allowance.
            const turn = ++player.turn;
            // Standing or walking: nothing but the visible chunks (and the strip the focus's next four-block step exposes,
            // which only previews) until the visible ones are all complete. An unloaded one waits in `skipped` and does
            // not hold the rest back.
            const visibleOnly = !player.fast && visibleIncomplete(player);
            /** @type {ReadonlyArray<Phase>} */
            const phases = (visibleOnly ? GRID_PHASES[0] : turn % 8 === 0 ? GRID_PHASES[1] : GRID_PHASES[2])[player.grid ? 1 : 0];
            let phaseIndex = 0;
            let checked = 0, outOfTime = false;
            while (reads < maxReads) {
                phase = phases[phaseIndex];
                const index = player[phase];
                if (index >= player.queue.length) { if (++phaseIndex >= phases.length) break; continue; }
                const candidate = player.queue[index];
                // Skip out-of-scope, complete and backed-off entries before reading their preview:
                // a cursor may cross a whole ring looking for just one eligible chunk.
                const inScope = (phase !== 'overview' && phase !== 'stage16' || (visibleOnly ? candidate.near : candidate.reveal))
                    && (phase !== 'fine' || candidate.visible)
                    && (phase !== 'stage64' || candidate.visible || (!visibleOnly && candidate.reveal));
                if (inScope && !done.has(candidate.key) && !skipped.has(candidate.key)) {
                    const work = active.get(candidate.key);
                    const preview = store.peekPreviewKey ? store.peekPreviewKey(candidate.key)
                        : store.peekPreview?.(candidate.dimensionId, candidate.originY, candidate.cx, candidate.cz);
                    const target = PHASE_SAMPLES[phase];
                    if (target === CHUNK * CHUNK || Math.max(work?.cursor ?? 0, preview?.samples ?? 0) < target) {
                        if (work || preview) { selected = candidate; break; }
                        reads++;
                        const dirty = store.isDirtyKey ? store.isDirtyKey(candidate.key)
                            : store.isDirty(candidate.dimensionId, candidate.originY, candidate.cx, candidate.cz);
                        const saved = dirty ? undefined : store.get(candidate.dimensionId, candidate.originY, candidate.cx, candidate.cz);
                        if (saved === undefined) { selected = candidate; break; }
                        lookAt(candidate, saved);
                        done.add(candidate.key); progress++;
                    }
                }
                player[phase]++;
                if (++checked % CHECK_EVERY === 0 && now() >= deadline) { outOfTime = true; break; }
            }
            if (outOfTime || reads >= maxReads && !selected) { timeUp = outOfTime; break; }
            // The visible chunks may have just completed under this turn's phase list: the player's other work is next.
            if (!selected && visibleOnly && !visibleIncomplete(player)) continue;
            if (!selected) { if (++idleTurns >= players.length) break; continue; }
            idleTurns = 0;
            probes++;
            let dimension;
            try { dimension = getDimension(selected.dimensionId); } catch { abandon(selected, true); continue; }
            const away = Math.max(Math.abs(selected.cx - Math.floor(player.x / CHUNK)), Math.abs(selected.cz - Math.floor(player.z / CHUNK)));
            if (!dimension || !loaded(dimension, selected.cx, selected.cz)) {
                health.unloaded++; if (away < reach.unloaded) reach.unloaded = away;
                abandon(selected); continue;
            }
            if (away > reach.loaded) reach.loaded = away;
            misses.delete(selected.key);
            const work = workFor(selected, player);
            const end = Math.min(PHASE_SAMPLES[phase], work.cursor + QUANTUM);
            const surface = surfaceOrigin(dimension, selected.originY), x0 = selected.cx * CHUNK, z0 = selected.cz * CHUNK;
            rayBudget.unavailable = false; rayBudget.exhausted = false;
            while (work.cursor < end && scanned < maxColumns && rayBudget.remaining > BUDGET_EPSILON) {
                const at = ORDER[work.cursor];
                // A column the band above saw down to a floor under this band is this band's too, with no read (inheritable).
                if (work.inherit !== undefined && inheritable(work.inherit, at, selected.originY, work.raster)) {
                    work.cursor++; health.inherited++;
                    if (previewDue(work.cursor)) publishPreview(selected, work);
                    continue;
                }
                const sample = sampleColumn(dimension, x0 + (at & 15), z0 + (at >> 4), selected.originY, rayBudget, work.tints, surface, work.materials);
                if (rayBudget.unavailable) {
                    health.failures++;
                    health.lastError = String(rayBudget.error ?? 'unavailable').slice(0,240);
                    // Chunk unloads are expected. An API/configuration failure is
                    // not an unloaded chunk: retain its cause without log spam.
                    if (rayBudget.error && !isUnloadedError(health.lastError) && tick()-lastWarning>=200) {
                        lastWarning=tick(); report?.('terrain ray',health.lastError);
                    }
                    abandon(selected, !isUnloadedError(health.lastError)); break;
                }
                if (rayBudget.exhausted) break;
                setPixel(work.raster, at, sample?.packed ?? 0, sample?.height ?? UNKNOWN_HEIGHT, sample?.wall ?? 0, sample?.canopy === true, sample?.water === true);
                work.cursor++; scanned++; if (sample) health.samples++;
                if (previewDue(work.cursor)) publishPreview(selected, work);
                if (now() >= deadline) { outOfTime = true; break; }
            }
            // Backpressure can leave a completed work item waiting to publish.
            if (work.cursor === CHUNK * CHUNK) {
                if (store.put(selected.dimensionId, selected.originY, selected.cx, selected.cz, work.raster) === false) break;
                active.delete(selected.key); done.add(selected.key); progress++; health.completed++;
                // In its biome's colours when it was read with the tints and had no band above to take columns from (which may be older).
                store.markRecoloured?.(selected.dimensionId, selected.originY, selected.cx, selected.cz, work.tints !== undefined && work.inherit === undefined);
            }
            if (outOfTime || rayBudget.exhausted) { timeUp = outOfTime; break; }
        }
        // No clock read here: a deadline is known only where a loop above saw it (timeUp).
        if (scanned >= maxColumns || rayBudget.exhausted || rayBudget.remaining <= BUDGET_EPSILON || timeUp) health.bound++;
        else if (scanned === 0) health.idle++;
        return scanned;
    }
    return { center, drop, step, tier: tierOf, diagnosis: () => diagnosed, pending: () => interests.size - done.size, health:()=>({...health}),
        /** The reach of the loaded land since the last call (see `reach`), then it starts over. */
        reach: () => { const seen = reach; reach = { loaded: -1, unloaded: Infinity }; return seen; } };
}
