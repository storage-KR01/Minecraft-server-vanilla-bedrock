// A picture of the world kept as tiles (atlas/live-tiles.js) and drawn by terrain jobs spread over ticks: the tiles a view shows that
// are missing first (round its middle), then the out-of-date ones when a refresh is due, then the ring round it before a move uncovers
// it. The live map and the minimap draw from it: a move costs string slices of tiles already drawn, and fresh terrain redraws only the
// tiles over the chunks that changed. Pure of game imports: the owner gives each job's options.
// The light the tiles are drawn under (the sun's shadows, or none: the overworld's surface at night, light-phase.js) is part of what makes a
// tile current: a call under the other light marks every tile drawn under the old one out of date, and the refresh draws them again, a
// rectangle at a time, as it draws the tiles of changed chunks.
import { createTerrainJob, drawableTerrain, fitMargins } from './view.js';
import { lightCounts } from './light-phase.js';
import { cloudLines, angledSource } from './angled-job.js';
import { STALE_COLS_MAX, STALE_ROWS_MAX, TILE, TILE_CAP, TILE_WEST, countTiles, createTileCache, cutTiles, liveMargins, nextTiles, overlaps, tileJobFrame, tilesOfChunk,
    windowTiles } from './live-tiles.js';

/** Ticks a tile that shows clouds over a chunk that landed waits before it is drawn again: the chunks of a row land within a few ticks
 *  of each other (the scanner's stages go breadth first), and one job then draws them together instead of one job a chunk. */
export const REVEAL_DELAY = 4;
/** The widest zoom (blocks a cell) whose jobs fit their margins to the land in reach: past it the margins are a few rows and fitting
 *  them read thousands of chunks in one step. */
export const FIT_MAX_SCALE = 2;
/** @param {string[]} a @param {string[]} b */
function sameLines(a, b) {
    if (a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
    return true;
}
/** Where a tile's own cells stand, with no context: what tells whether it has land read under it, and where its unexplored land is
 *  drawn when it has none in reach. @param {number} tx @param {number} ty @param {number} scale */
export function ownFrame(tx, ty, scale) {
    return { cols: TILE, rows: TILE, centerX: (tx * TILE + (TILE >> 1)) * scale, centerZ: (ty * TILE + (TILE >> 1)) * scale };
}

/** @typedef {import('./live-tiles.js').LiveView} LiveView */
/** @typedef {import('./live-tiles.js').TileRect} TileRect */
/** @typedef {{run:ReturnType<typeof createTerrainJob>, rect:TileRect, scale:number, why:'missing'|'reveal'|'stale'|'ahead', spent:number, ticks:number,
 *  dirty:boolean, changedChunks?:TileRect, shadows:boolean}} TileJob a job in progress: what it draws and why, the script time and ticks it took, `dirty` once a
 *  chunk it reads changed while it ran (or the light did), and the light it draws under */
/** @typedef {{cols:number, rows:number}} TileWindow the cells a view shows */

/** The tiles of a window `picked` lays out as rectangles of up to STALE_COLS_MAX x STALE_ROWS_MAX from its north-west tile: of those not
 *  drawn yet in this round (`done`, by their north-west tile), the one nearest the middle of the view that holds picked tiles, cut down
 *  to them; undefined when none is left. The missing tiles take it too: a rectangle round the middle cut down to whatever was missing in
 *  it left single tiles for the next jobs, and a job of one tile costs half as much again a tile as one of six (2026-11-15).
 *  @param {ReturnType<typeof createTileCache>} tiles @param {LiveView} view @param {TileWindow} window @param {Set<string>} done
 *  @param {(tile:import('./live-tiles.js').Tile|undefined, tx:number, ty:number)=>boolean} picked @returns {{rect:TileRect, anchor:string}|undefined} */
function coverTiles(tiles, view, window, done, picked) {
    const visible = windowTiles(view, window.cols, window.rows);
    const near = { tx: Math.floor(view.cellX / TILE), ty: Math.floor(view.cellZ / TILE) };
    const stale = (/** @type {number} */ tx, /** @type {number} */ ty) => picked(tiles.peek(view.scale, tx, ty), tx, ty);
    /** @type {{rect:TileRect, anchor:string}|undefined} */
    let best;
    let bestDistance = Infinity;
    for (let y = visible.y0; y <= visible.y1; y += STALE_ROWS_MAX) for (let x = visible.x0; x <= visible.x1; x += STALE_COLS_MAX) {
        const anchor = `${x},${y}`;
        const rect = { x0: x, y0: y, x1: Math.min(visible.x1, x + STALE_COLS_MAX - 1), y1: Math.min(visible.y1, y + STALE_ROWS_MAX - 1) };
        if (done.has(anchor) || countTiles(rect, stale) === 0) continue;
        const distance = Math.hypot((rect.x0 + rect.x1) / 2 - near.tx, (rect.y0 + rect.y1) / 2 - near.ty);
        if (distance < bestDistance) { bestDistance = distance; best = { rect, anchor }; }
    }
    if (best === undefined) return undefined;
    const { rect } = best;
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (let ty = rect.y0; ty <= rect.y1; ty++) for (let tx = rect.x0; tx <= rect.x1; tx++) {
        if (!stale(tx, ty)) continue;
        x0 = Math.min(x0, tx); x1 = Math.max(x1, tx); y0 = Math.min(y0, ty); y1 = Math.max(y1, ty);
    }
    return { rect: { x0, y0, x1, y1 }, anchor: best.anchor };
}

/**
 * @param {object} deps
 * @param {(frame:{cols:number, rows:number, centerX:number, centerZ:number}, scale:number, use?:{own:boolean}) => import('./view.js').GridOptions} deps.jobOptions
 *  the options of the terrain job that draws a rectangle of tiles, placed by `frame` (live-tiles.js tileJobFrame) at `scale` blocks a
 *  cell; its margins must be marginsOf(scale). `use.own`: options only looked at, never drawn by a job (what a tile has read under it
 *  or in its reach, and its unexplored land), which need none of the job's chunks resolved
 * @param {(scale:number) => {north:number, south:number}} [deps.marginsOf] the source rows a job reads past its tiles (liveMargins)
 * @param {number} [deps.cap] the tiles kept
 */
export function createTileView({ jobOptions, marginsOf = liveMargins, cap = TILE_CAP }) {
    const tiles = createTileCache(cap);
    /** The tick of the last call to `work` (what `touch` stamps a revealed tile with). */
    let lastTick = 0;
    /** @type {TileJob|undefined} */
    let job;
    let refreshTick = -Infinity;
    /** A round of out-of-date tiles in progress (`staleCover`) and the rectangles it drew (coverStale). */
    let refreshing = false;
    /** @type {Set<string>} */
    const round = new Set();
    /** The light the tiles are drawn under: the sun's shadows (as every version before) or none. */
    let drawnShadows = true;
    /** Tiles of the other light wait: the next refresh is a round over every out-of-date tile of the window, as with `staleCover`, even on a
     *  view without it (the live map: its refresh of one rectangle round the middle and then single tiles, one every REFRESH_TICKS, would
     *  take some 35 refreshes to light its 40 tiles again). */
    let relighting = false;
    /** @param {number} scale @param {number} cx0 @param {number} cz0 @param {number} cx1 @param {number} cz1 @returns {TileRect} */
    /** @param {number} scale @param {number} cx0 @param {number} cz0 @param {number} cx1 @param {number} cz1
     *  @param {import('./angled.js').Margins} [reach] the rows the chunks' own land reaches (view.js chunkReach), else the zoom's margins */
    const span = (scale, cx0, cz0, cx1, cz1, reach) => {
        const margins = reach ?? marginsOf(scale), a = tilesOfChunk(cx0, cz0, scale, margins), b = tilesOfChunk(cx1, cz1, scale, margins);
        return { x0: a.x0, y0: a.y0, x1: b.x1, y1: b.y1 };
    };
    let emptied = 0;
    /** Whether each tile of a ring has land read under it, until a chunk lands (`ready` in work). @type {Map<string, boolean>} */
    const readyMemo = new Map();
    /** The tiles on screen with nothing at all and nothing read in reach of their 3D job are their unexplored land at once
     *  (angled-job.js cloudLines: the clouds, or a cave's dark ground), with no job: a job drew them cell for cell the same, and after a
     *  layer change every tile of the view was such a job, drawn again as soon as land came (2026-11-20). A chunk that lands in reach
     *  reveals them (`touch`). @param {LiveView} view @param {TileRect} visible @returns {number} the tiles filled */
    function fillEmpty(view, visible) {
        let filled = 0;
        for (let ty = visible.y0; ty <= visible.y1; ty++) for (let tx = visible.x0; tx <= visible.x1; tx++) {
            if (tiles.peek(view.scale, tx, ty) !== undefined) continue;
            // Whether anything is read in reach of its job, kept until a chunk lands (`touch`): a tile waiting for its job asked every tick.
            const key = `reach|${view.scale}|${tx}|${ty}`;
            let terrain = readyMemo.get(key);
            if (terrain === undefined) {
                terrain = drawableTerrain(angledSource(jobOptions(tileJobFrame({ x0: tx, y0: ty, x1: tx, y1: ty }, view.scale), view.scale, { own: true })));
                readyMemo.set(key, terrain);
            }
            if (terrain) continue;
            tiles.set(view.scale, tx, ty, cloudLines(jobOptions(ownFrame(tx, ty, view.scale), view.scale, { own: true })), true);
            filled++;
        }
        return filled;
    }
    return {
        tiles,
        /** The job in progress. */
        get job() { return job; },
        /** The tiles filled with their unexplored land without a job (fillEmpty), since the view was made. */
        get emptied() { return emptied; },
        /**
         * Works on the tiles `view` needs for up to `budget` ms of script (Date.now, read late so a test's clock applies): the 3D job,
         * starting the next one when none runs; a job a zoom or a move left off the screen and its ring is dropped. A tile has no picture
         * until its job lands (the owner shows its last picture, or clouds). Returns what this call drew (the job that finished, its tiles,
         * and the tiles whose picture changed: a refresh that drew the same picture again needs no new frame), or undefined when it drew
         * nothing.
         * @param {LiveView} view @param {TileWindow} window
         * @param {{tick:number, budget:number, stepRows:number, refreshTicks:number, onRefresh?:()=>void, before?:(job:{scale:number})=>void,
         *  staleCover?:boolean, heading?:{x:number, z:number}, emptyFill?:boolean, centerFirst?:boolean, phases?:{add:(phase:string, ms:number)=>void},
         *  shadows?:boolean}} pace
         *  `refreshTicks`: the least ticks between two redraws of out-of-date tiles (`onRefresh` is told when one starts); `before` sees
         *  the job before each call's steps. `staleCover`: a refresh is a round that draws every out-of-date tile of the window, in
         *  rectangles of up to STALE_COLS_MAX x STALE_ROWS_MAX laid over it (each drawn once a round, nearest the middle first), instead of
         *  the one rectangle round the middle (live-tiles.js nextTiles, whose next refresh falls back to the nearest single tile): the
         *  minimap shows the whole view, and after the scanner fills it a refresh a tile at a time took ten refreshes to show it all.
         *  `heading`: the view's motion in cells a tick; the ring ahead of it is drawn first, before a refresh (nextTiles). `phases` (a
         *  development build's minimap) is told the script of each step by the job's phase (minimap-log.js). `shadows`: the light to draw
         *  under (light-phase.js sunShadows; true when absent): a call under the other light marks every tile with land out of date, and the
         *  job in progress, and the next refresh draws the window again in a round of rectangles.
         * @returns {{job:TileJob|undefined, tiles:number, changed:TileRect|undefined}|undefined}
         */
        work(view, window, { tick, budget, stepRows, refreshTicks, onRefresh, before, staleCover = false, heading, emptyFill = false, centerFirst = false, phases,
            shadows = true }) {
            const began = Date.now();
            lastTick = tick;
            if (shadows !== drawnShadows) {
                // Dusk or dawn: every tile drawn under the old light is out of date, shown until it is drawn again (never all in one call).
                drawnShadows = shadows;
                const marked = tiles.relight();
                lightCounts.staled += marked;
                if (marked > 0) relighting = true;
                if (job !== undefined) job.dirty = true;
            }
            /** Whether a tile has any land read under it (its own cells): the ring waits for it (nextTiles). The answer is kept until a chunk
             *  lands (`touch`): asked for the whole ring of a view standing still, it looked its chunks up every tick. */
            const ready = (/** @type {number} */ tx, /** @type {number} */ ty) => {
                const key = `${view.scale}|${tx}|${ty}`;
                let answer = readyMemo.get(key);
                if (answer === undefined) {
                    answer = drawableTerrain(jobOptions(ownFrame(tx, ty, view.scale), view.scale, { own: true }));
                    readyMemo.set(key, answer);
                }
                return answer;
            };
            /** @type {TileRect|undefined} Newly cached cloud tiles for this call. */
            let filledRect;
            /** @param {TileJob|undefined} finished @param {number} drawn @param {TileRect} [changed] */
            const result = (finished, drawn, changed) => (finished !== undefined || filledRect !== undefined ? { job: finished, tiles: drawn, changed: filledRect ?? changed } : undefined);
            if (job !== undefined && (job.scale !== view.scale || !overlaps(job.rect, windowTiles(view, window.cols, window.rows, 1)))) job = undefined;
            const created = job === undefined;
            if (job === undefined) {
                // The tiles the view shows with no picture first, a whole rectangle of them at a time.
                const lacking = coverTiles(tiles, view, window, new Set(), tile => tile === undefined);
                // Then those on screen drawn with clouds over a chunk that has landed since (`touch`): REVEAL_DELAY after it, not at the next
                // refresh. Running, 100% of the clouds on screen lay over land already scanned, drawn before it was and waiting up to
                // TERRAIN_REFRESH_TICKS and a round of every out-of-date tile (2026-11-15).
                const revealed = lacking === undefined
                    ? coverTiles(tiles, view, window, new Set(), tile => tile?.reveal !== undefined && tick - tile.reveal >= REVEAL_DELAY) : undefined;
                let next = lacking !== undefined ? { rect: lacking.rect, why: /** @type {const} */ ('missing') }
                    : revealed !== undefined ? { rect: revealed.rect, why: /** @type {const} */ ('reveal') }
                    : nextTiles(tiles, view, window.cols, window.rows, refreshing || tick - refreshTick >= refreshTicks, heading, ready);
                // During a surface join only, finish the first real tile under the player rather than
                // waiting for its entire rectangle. Unexplored land never becomes a stand-in floor.
                if (centerFirst) {
                    const tx = Math.floor(view.cellX / TILE), ty = Math.floor(view.cellZ / TILE);
                    const tile = tiles.peek(view.scale, tx, ty);
                    if ((tile === undefined || (tile.reveal !== undefined && tick - tile.reveal >= REVEAL_DELAY)) && ready(tx, ty)) {
                        next = { rect: { x0: tx, y0: ty, x1: tx, y1: ty }, why: tile === undefined ? 'missing' : 'reveal' };
                    }
                }
                if (next?.why === 'stale' && (staleCover || relighting)) {
                    if (!refreshing) { refreshing = true; round.clear(); refreshTick = tick; onRefresh?.(); }
                    const cover = coverTiles(tiles, view, window, round, tile => tile?.stale === true);
                    if (cover !== undefined) { round.add(cover.anchor); next = { rect: cover.rect, why: 'stale' }; }
                    else { refreshing = false; relighting = false; next = nextTiles(tiles, view, window.cols, window.rows, false, heading, ready); }
                } else if (next?.why === 'stale') { refreshTick = tick; onRefresh?.(); }
                else if (next === undefined || next.why === 'ahead') refreshing = false;
                if (next === undefined) return result(undefined, 0);
                // The tiles of a new view (a new cave band) and the ring a view standing still draws: those with nothing in reach are their
                // unexplored land at once (fillEmpty), and no job is made for a rectangle of them.
                if (emptyFill && (next.why === 'ahead' || next.why === 'missing')) {
                    const count = fillEmpty(view, next.rect);
                    if (count > 0) { emptied += count; filledRect = next.rect; }
                    if (countTiles(next.rect, (tx, ty) => tiles.peek(view.scale, tx, ty) === undefined) === 0) return result(undefined, 0);
                }
                // Its margins fitted to the land in reach (view.js fitMargins): on gentle ground a third of the rows. Up to FIT_MAX_SCALE
                // only: it reads every chunk in reach at once, 2,365 of them at 8 blocks a cell for margins of 9 and 11 rows (a tick of
                // 77 ms of the live map zoomed out, 2026-11-16).
                const options = { ...jobOptions(tileJobFrame(next.rect, view.scale), view.scale), discardWest: TILE_WEST, shadows: drawnShadows };
                job = { rect: next.rect, scale: view.scale, why: next.why, spent: 0, ticks: 0, dirty: false, shadows: drawnShadows,
                    run: createTerrainJob(view.scale <= FIT_MAX_SCALE ? { ...options, margins: fitMargins(options) } : options) };
            }
            const current = job;
            before?.(current);
            // The job has the call's budget, and one step at least.
            const stepped = Date.now();
            if (phases === undefined) do current.run.step(stepRows); while (!current.run.done && Date.now() - began < budget);
            else {
                // A development build times each step by its phase, with the clock reads the loop makes anyway.
                if (created) phases.add('setup', stepped - began);
                let last = stepped, at = stepped;
                do {
                    const phase = current.run.phase;
                    current.run.step(stepRows);
                    at = Date.now();
                    phases.add(phase, at - last);
                    last = at;
                } while (!current.run.done && at - began < budget);
            }
            current.spent += Date.now() - stepped;
            current.ticks++;
            if (!current.run.done) return result(undefined, 0);
            job = undefined;
            const cut = cutTiles(current.rect, current.run.lines);
            const holes = current.run.holes, margins = marginsOf(current.scale);
            let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
            for (const tile of cut) {
                const old = tiles.peek(current.scale, tile.tx, tile.ty);
                if (old === undefined || !sameLines(old.lines, tile.lines)) {
                    x0 = Math.min(x0, tile.tx); x1 = Math.max(x1, tile.tx); y0 = Math.min(y0, tile.ty); y1 = Math.max(y1, tile.ty);
                }
                // The chunks it was drawn without, of those in its own reach, when it shows clouds (cutTiles: where its cells are).
                const start = TILE_WEST + (tile.tx - current.rect.x0) * TILE, top = (tile.ty - current.rect.y0) * TILE;
                const cloudy = current.run.cloudsIn(start, start + TILE - 1, top, top + TILE - 1);
                /** @type {number[]|undefined} */
                let own;
                for (let i = 0; cloudy && i < holes.length; i += 2) {
                    const reach = tilesOfChunk(holes[i], holes[i + 1], current.scale, margins);
                    if (tile.tx >= reach.x0 && tile.tx <= reach.x1 && tile.ty >= reach.y0 && tile.ty <= reach.y1) (own ??= []).push(holes[i], holes[i + 1]);
                }
                tiles.set(current.scale, tile.tx, tile.ty, tile.lines, own);
                // A job drawn under the light before dusk or dawn lands out of date (`dirty`), still of the other light; else a tile of the
                // other light is drawn again (diag: lightCounts).
                if (current.shadows !== drawnShadows) { const installed = tiles.peek(current.scale, tile.tx, tile.ty); if (installed) installed.relight = true; }
                else if (old?.relight === true) lightCounts.redrawn++;
                // A chunk can arrive after the job snapshots it but before its tile exists.
                // Installing the result must not erase the reveal that touch() would have set.
                const delta = current.changedChunks;
                if (own && delta) for (let i = 0; i < own.length; i += 2) {
                    if (own[i] < delta.x0 || own[i] > delta.x1 || own[i + 1] < delta.y0 || own[i + 1] > delta.y1) continue;
                    const installed = tiles.peek(current.scale, tile.tx, tile.ty);
                    if (installed) installed.reveal = tick;
                    break;
                }
            }
            // A chunk landed while the job ran: its tiles are shown, and drawn again with it.
            if (current.dirty) tiles.stale(current.scale, current.rect);
            return result(current, cut.length, x0 <= x1 ? { x0, y0, x1, y1 } : undefined);
        },
        /** The chunks from (cx0, cz0) to (cx1, cz1) changed: the tiles whose jobs read them are out of date, and so is the job in
         *  progress when it reads them (it collected its rows before, and would keep the old chunk as a fresh tile).
         *  @param {number} cx0 @param {number} cz0 @param {number} [cx1] @param {number} [cz1]
         *  @param {import('./angled.js').Margins} [reach] */
        touch(cx0, cz0, cx1 = cx0, cz1 = cz0, reach) {
            readyMemo.clear();
            for (const scale of tiles.scales()) {
                // The chunk's own reach holds at one block a cell (the minimap's), where its rows are its blocks.
                const rect = span(scale, cx0, cz0, cx1, cz1, scale === 1 ? reach : undefined);
                tiles.stale(scale, rect);
                // A tile drawn without one of these chunks shows clouds where there is land now.
                for (let ty = rect.y0; ty <= rect.y1; ty++) for (let tx = rect.x0; tx <= rect.x1; tx++) {
                    const tile = tiles.peek(scale, tx, ty);
                    if (tile?.holes === undefined || tile.reveal !== undefined) continue;
                    if (tile.holes === true) { tile.reveal = lastTick; continue; }
                    for (let i = 0; i < tile.holes.length; i += 2) {
                        const cx = tile.holes[i], cz = tile.holes[i + 1];
                        if (cx >= cx0 && cx <= cx1 && cz >= cz0 && cz <= cz1) { tile.reveal = lastTick; break; }
                    }
                }
            }
            if (job !== undefined && overlaps(job.rect, span(job.scale, cx0, cz0, cx1, cz1, job.scale === 1 ? reach : undefined))) {
                job.dirty = true;
                const d = job.changedChunks;
                if (!d) job.changedChunks = { x0: cx0, y0: cz0, x1: cx1, y1: cz1 };
                else { d.x0 = Math.min(d.x0, cx0); d.x1 = Math.max(d.x1, cx1); d.y0 = Math.min(d.y0, cz0); d.y1 = Math.max(d.y1, cz1); }
            }
        },
        /** Every tile out of date (a change log that overflowed), the job in progress too. */
        staleAll() {
            readyMemo.clear();
            tiles.staleAll();
            if (job !== undefined) job.dirty = true;
        },
    };
}
/** @typedef {ReturnType<typeof createTileView>} TileView */
