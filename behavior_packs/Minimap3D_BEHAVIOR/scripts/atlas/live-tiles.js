// The live map's picture (atlas/live-map.js) kept as tiles of the world: squares of TILE x TILE cells at one zoom, all drawn with one
// reference height (the session's), so a tile is the same piece of picture wherever the view stands and the view is put together from
// the tiles it covers with string slices. A drag then draws only the tiles it uncovers (ahead of it: the ring round the view is drawn
// before it shows), a drag back draws nothing, and fresh terrain redraws only the tiles over the chunks that changed. Pure: no game
// imports.
//
// A tile is drawn as part of a rectangle of tiles by one terrain job (angled-job.js), with TILE_WEST more columns west of it (the sun's
// shadows come from the west) and the rows of liveMargins north and south (land standing far above or below the reference reaches into
// the tile from the next one), so the seams between tiles drawn apart are rare: a shadow longer than TILE_WEST cells, or a peak more than
// RISE_BLOCKS above the reference.
import { reliefTilt } from './angled.js';

/** Cells a tile side, the columns of context west of a job, and the source rows past its top and bottom. */
export const TILE = 32;
export const TILE_WEST = 12;
/** Land this many blocks under the reference still reaches a tile from the north (instead of leaving its top rows to the clouds), and a
 *  peak this many over it from the south: in rows, at each zoom, by its relief (angled.js reliefTilt), so a zoomed-out job reads only
 *  the rows its relief can reach (32 rows north at one block a cell, 5 at sixteen). */
export const DROP_BLOCKS = 35, RISE_BLOCKS = 44;
/** The source rows past the top and bottom of a job at `scale` blocks a cell. @param {number} scale @returns {{north:number, south:number}} */
export function liveMargins(scale) {
    let margins = MARGINS.get(scale);
    if (margins === undefined) {
        const tilt = reliefTilt(scale);
        margins = Object.freeze({ north: Math.max(4, Math.ceil(DROP_BLOCKS * tilt)), south: Math.max(4, Math.ceil(RISE_BLOCKS * tilt)) });
        MARGINS.set(scale, margins);
    }
    return margins;
}
/** @type {Map<number, {north:number, south:number}>} */
const MARGINS = new Map();
/** The margins at one block a cell. */
export const LIVE_MARGINS = liveMargins(1);
/** Tiles kept per session (all zooms together; a tile is TILE strings of TILE glyphs), least recently shown dropped first: the fine
 *  window and its ring are 88 tiles a zoom, four zooms of them fit. */
export const TILE_CAP = 480;
/** The widest and tallest rectangle of tiles one job draws, round the middle of the view first: 3 x 2 tiles. A job of the whole window
 *  (5 x 4 tiles) cost 118-256 ms in the user's game and showed nothing until its last row; six tiles at a time, nearest first, show the
 *  middle of the screen at once and spread the rest. */
export const JOB_COLS_MAX = 3;
export const JOB_ROWS_MAX = 2;
/** A view moving at least this many cells a tick heads somewhere (nextTiles): walking at one block a cell is 0.22. */
export const HEADING_SPEED = 0.1;

/** @typedef {{cellX:number, cellZ:number, scale:number}} LiveView the cell at the middle of the screen and the blocks a cell */
/** @typedef {{x0:number, y0:number, x1:number, y1:number}} TileRect tiles, both ends included */
/** @typedef {{lines:string[], stale:boolean, holes?:number[]|true, reveal?:number, relight?:true}} Tile `holes`: the chunks in its reach it was drawn
 *  without (cx, cz pairs, or `true`: all of them, a tile with nothing explored); `reveal`: the tick one of them landed, since when the
 *  tile shows clouds over land that is known (tile-view.js); `relight`: drawn under the other light (light-phase.js), out of date */

/** @param {number} value @param {number} by @returns {number} */
const floorDiv = (value, by) => Math.floor(value / by);
/** @param {number} scale @param {number} tx @param {number} ty */
export const tileKey = (scale, tx, ty) => `${scale}:${tx}:${ty}`;

/** The north-west cell of a window of `cols` x `rows` cells centred on the view. @param {LiveView} view @param {number} cols @param {number} rows */
export function windowCorner(view, cols, rows) {
    return { x: view.cellX - (cols >> 1), y: view.cellZ - (rows >> 1) };
}
/** The tiles a window covers, and `ring` tiles more round it. @param {LiveView} view @param {number} cols @param {number} rows
 *  @param {number} [ring] @returns {TileRect} */
export function windowTiles(view, cols, rows, ring = 0) {
    const { x, y } = windowCorner(view, cols, rows);
    return { x0: floorDiv(x, TILE) - ring, y0: floorDiv(y, TILE) - ring, x1: floorDiv(x + cols - 1, TILE) + ring, y1: floorDiv(y + rows - 1, TILE) + ring };
}
/** Whether two rectangles of tiles share a tile. @param {TileRect} a @param {TileRect} b @returns {boolean} */
export function overlaps(a, b) {
    return a.x0 <= b.x1 && a.x1 >= b.x0 && a.y0 <= b.y1 && a.y1 >= b.y0;
}
/** The tiles whose job reads a chunk (its TILE_WEST columns of context and its margins included): those to draw again when it changes.
 *  @param {number} cx @param {number} cz @param {number} scale @param {{north:number, south:number}} [margins] @returns {TileRect} */
export function tilesOfChunk(cx, cz, scale, margins = liveMargins(scale)) {
    const xMin = floorDiv(cx * 16, scale), xMax = floorDiv(cx * 16 + 15, scale);
    const zMin = floorDiv(cz * 16, scale), zMax = floorDiv(cz * 16 + 15, scale);
    return { x0: floorDiv(xMin, TILE), x1: floorDiv(xMax + TILE_WEST, TILE), y0: floorDiv(zMin - margins.south, TILE), y1: floorDiv(zMax + margins.north, TILE) };
}
/** Where a job of a rectangle of tiles stands: its grid options' columns, rows and centre (blocks), so that its first TILE_WEST columns are
 *  the context west of the rectangle and its view rows are the rectangle's. @param {TileRect} rect @param {number} scale */
export function tileJobFrame(rect, scale) {
    const cols = (rect.x1 - rect.x0 + 1) * TILE + TILE_WEST, rows = (rect.y1 - rect.y0 + 1) * TILE;
    const cellX = rect.x0 * TILE - TILE_WEST, cellZ = rect.y0 * TILE;
    // view.js collectRows: the origin is floor(centre) - half the count; whole cells keep it on the tile grid.
    return { cols, rows, centerX: (cellX + (cols >> 1)) * scale, centerZ: (cellZ + (rows >> 1)) * scale };
}
/** The tiles of a finished job, cut out of its rows. @param {TileRect} rect @param {string[]} lines @returns {Array<{tx:number, ty:number, lines:string[]}>} */
export function cutTiles(rect, lines) {
    const out = [];
    for (let ty = rect.y0; ty <= rect.y1; ty++) for (let tx = rect.x0; tx <= rect.x1; tx++) {
        const start = TILE_WEST + (tx - rect.x0) * TILE, top = (ty - rect.y0) * TILE;
        const tile = new Array(TILE);
        for (let r = 0; r < TILE; r++) tile[r] = lines[top + r].slice(start, start + TILE);
        out.push({ tx, ty, lines: tile });
    }
    return out;
}

/** @param {number} [cap] */
export function createTileCache(cap = TILE_CAP) {
    /** @type {Map<string|number, Tile>} */
    const tiles = new Map();
    // Exact integer address for the usual zooms across the playable world; keep the general
    // string key outside that range. Nothing about the persisted map uses this key.
    /** @param {number} scale @param {number} x @param {number} z */
    const cacheKey = (scale, x, z) => ((x | 0) === x && (z | 0) === z && (scale | 0) === scale &&
        x >= -1048576 && x < 1048576 && z >= -1048576 && z < 1048576 && scale >= 0 && scale <= 256)
        ? (scale * 2097152 + x + 1048576) * 2097152 + z + 1048576 : tileKey(scale, x, z);
    /** The zooms tiles were drawn at (for invalidation). @type {Set<number>} */
    const scales = new Set();
    return {
        /** A tile, without marking it used. @param {number} scale @param {number} tx @param {number} ty */
        peek: (scale, tx, ty) => tiles.get(cacheKey(scale, tx, ty)),
        /** A tile shown now: it becomes the most recently used. @param {number} scale @param {number} tx @param {number} ty */
        use(scale, tx, ty) {
            const key = cacheKey(scale, tx, ty), tile = tiles.get(key);
            if (tile !== undefined) { tiles.delete(key); tiles.set(key, tile); }
            return tile;
        },
        /** @param {number} scale @param {number} tx @param {number} ty @param {string[]} lines @param {number[]|true} [holes] the chunks
         *  it was drawn without (Tile) */
        set(scale, tx, ty, lines, holes = undefined) {
            const key = cacheKey(scale, tx, ty);
            tiles.delete(key);
            tiles.set(key, holes === undefined ? { lines, stale: false } : { lines, stale: false, holes });
            scales.add(scale);
            while (tiles.size > cap) tiles.delete(/** @type {string|number} */ (tiles.keys().next().value));
        },
        /** Marks the cached tiles of a rectangle as out of date: they are still shown until they are drawn again.
         *  @param {number} scale @param {TileRect} rect */
        stale(scale, rect) {
            for (let ty = rect.y0; ty <= rect.y1; ty++) for (let tx = rect.x0; tx <= rect.x1; tx++) {
                const tile = tiles.get(cacheKey(scale, tx, ty));
                if (tile) tile.stale = true;
            }
        },
        /** Every cached tile out of date (the store's change log overflowed). */
        staleAll() { for (const tile of tiles.values()) tile.stale = true; },
        /** The light changed (light-phase.js): every cached tile with land in reach is out of date and marked as drawn under the other light;
         *  a tile with nothing explored in reach (holes `true`: its unexplored land alone) casts no shadow and stays. @returns {number} the tiles marked */
        relight() {
            let marked = 0;
            for (const tile of tiles.values()) {
                if (tile.holes === true) continue;
                tile.stale = true; tile.relight = true; marked++;
            }
            return marked;
        },
        scales: () => [...scales],
        get size() { return tiles.size; },
    };
}
/** @typedef {ReturnType<typeof createTileCache>} TileCache */

/** The window of the view put together from the cached tiles: one string a row. Where a tile is missing the row takes `fallback`'s cells
 *  (the last picture moved to where the view is, live-map.js) or `fill`. @param {TileCache} cache @param {LiveView} view @param {number} cols
 *  @param {number} rows @param {string} fill @param {string[]|undefined} fallback @returns {string[]} */
export function composeWindow(cache, view, cols, rows, fill, fallback) {
    const { x: x0, y: y0 } = windowCorner(view, cols, rows);
    const tx0 = floorDiv(x0, TILE), tx1 = floorDiv(x0 + cols - 1, TILE);
    const out = new Array(rows);
    /** @type {Array<Tile|undefined>} */
    let rowTiles = [];
    let cachedTy = NaN;
    for (let r = 0; r < rows; r++) {
        const y = y0 + r, ty = floorDiv(y, TILE), ry = y - ty * TILE;
        if (ty !== cachedTy) {
            cachedTy = ty;
            rowTiles = [];
            for (let tx = tx0; tx <= tx1; tx++) rowTiles.push(cache.use(view.scale, tx, ty));
        }
        let line = '';
        for (let tx = tx0, i = 0; tx <= tx1; tx++, i++) {
            const start = Math.max(x0, tx * TILE), end = Math.min(x0 + cols, tx * TILE + TILE);
            const tile = rowTiles[i];
            if (tile !== undefined) line += tile.lines[ry].slice(start - tx * TILE, end - tx * TILE);
            else if (fallback !== undefined) line += fallback[r].slice(start - x0, end - x0);
            else line += fill.repeat(end - start);
        }
        out[r] = line;
    }
    return out;
}
/**
 * A finished picture moved to where the view is now, in the window it is shown in: at the same scale the rows shift whole (string
 * slices), at another scale it is sampled cell by cell; what it does not cover is `fill`. A new array: the picture is not changed.
 * @param {string[]} lines @param {LiveView} from the view the picture was made for @param {{cols:number, rows:number}} fromGrid its window
 * @param {LiveView} to @param {{cols:number, rows:number}} toGrid @param {string} fill one cell @returns {string[]}
 */
export function placePicture(lines, from, fromGrid, to, toGrid, fill) {
    const { cols, rows } = toGrid;
    const out = new Array(rows);
    const was = windowCorner(from, fromGrid.cols, fromGrid.rows), now = windowCorner(to, cols, rows);
    if (from.scale === to.scale) {
        // The old picture's column under the new window's first one, and the part of each row the old picture covers.
        const dx = now.x - was.x, start = Math.max(0, dx), end = Math.min(fromGrid.cols, dx + cols);
        const left = Math.max(0, -dx);
        for (let row = 0; row < rows; row++) {
            const line = lines[now.y + row - was.y];
            if (line === undefined || end <= start) out[row] = fill.repeat(cols);
            else if (dx === 0 && end - start === cols) out[row] = line.length === cols ? line : line.slice(0, cols);
            else out[row] = fill.repeat(left) + line.slice(start, end) + fill.repeat(cols - left - (end - start));
        }
        return out;
    }
    for (let row = 0; row < rows; row++) {
        const line = lines[Math.floor(((now.y + row + 0.5) * to.scale) / from.scale) - was.y];
        if (line === undefined) { out[row] = fill.repeat(cols); continue; }
        let text = '';
        for (let col = 0; col < cols; col++) {
            const source = Math.floor(((now.x + col + 0.5) * to.scale) / from.scale) - was.x;
            text += source >= 0 && source < fromGrid.cols ? line[source] : fill;
        }
        out[row] = text;
    }
    return out;
}
/** How many tiles of a rectangle `test` picks. @param {TileRect} rect @param {(tx:number, ty:number)=>boolean} test */
export function countTiles(rect, test) {
    let count = 0;
    for (let ty = rect.y0; ty <= rect.y1; ty++) for (let tx = rect.x0; tx <= rect.x1; tx++) if (test(tx, ty)) count++;
    return count;
}
/** The out-of-date tiles one job draws again, at most (a refresh is background work: the scanner touches the land round a standing
 *  player all the time, and a refresh of the whole window every second was a first picture's cost every second). */
export const STALE_COLS_MAX = 3;
export const STALE_ROWS_MAX = 2;
/** The smallest rectangle round the tiles `test` picks, at most `maxCols` x `maxRows` round `near`; undefined when none.
 *  @param {TileRect} rect @param {(tx:number, ty:number)=>boolean} test @param {{tx:number, ty:number}} near @param {number} [maxCols]
 *  @param {number} [maxRows] @returns {TileRect|undefined} */
function boundsOf(rect, test, near, maxCols = JOB_COLS_MAX, maxRows = JOB_ROWS_MAX) {
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (let ty = rect.y0; ty <= rect.y1; ty++) for (let tx = rect.x0; tx <= rect.x1; tx++) {
        if (!test(tx, ty)) continue;
        x0 = Math.min(x0, tx); x1 = Math.max(x1, tx); y0 = Math.min(y0, ty); y1 = Math.max(y1, ty);
    }
    if (x0 > x1) return undefined;
    if (x1 - x0 + 1 > maxCols) { x0 = Math.max(x0, Math.min(near.tx - (maxCols >> 1), x1 - maxCols + 1)); x1 = x0 + maxCols - 1; }
    if (y1 - y0 + 1 > maxRows) { y0 = Math.max(y0, Math.min(near.ty - (maxRows >> 1), y1 - maxRows + 1)); y1 = y0 + maxRows - 1; }
    // Clamped round `near`, the rectangle may have lost every tile it was for: then the nearest picked tile alone.
    if (countTiles({ x0, y0, x1, y1 }, test) === 0) {
        let best, bestDistance = Infinity;
        for (let ty = rect.y0; ty <= rect.y1; ty++) for (let tx = rect.x0; tx <= rect.x1; tx++) {
            const distance = Math.hypot(tx - near.tx, ty - near.ty);
            if (test(tx, ty) && distance < bestDistance) { bestDistance = distance; best = { x0: tx, y0: ty, x1: tx, y1: ty }; }
        }
        return best;
    }
    return { x0, y0, x1, y1 };
}
/**
 * The next rectangle of tiles to draw for a view, in this order: the tiles the window shows that are missing (one job, so the first
 * picture of a session or a zoom is one job); then, when `refresh` allows it, the ones it shows that are out of date; then the ring of
 * tiles round the window that are missing, nearest first, as a run along the side it lies on (a drag uncovers a whole side).
 * With a `heading` (the view's motion, cells a tick) the ring is taken nearest the point a tile past the window's edge the way it heads, its tiles
 * behind the middle are left (the view leaves them), and a missing tile of the ring on the side it heads to comes before the refresh: running, the refresh rounds of the land being scanned took
 * the budget while the ring ahead waited, and the player ran into tiles with nothing drawn (82 holes in 40 s of a sprint, 2026-11-15).
 * A moving view also leaves the ring's tiles that have no land read yet (`ready` false): drawn ahead of the scan they were clouds, drawn
 * again when it got there (most of a flight's jobs, 2026-11-16). (A view standing still takes them, and its owner may fill those with
 * nothing in reach without a job: tile-view.js fillEmpty.)
 * @param {TileCache} cache @param {LiveView} view @param {number} cols @param {number} rows @param {boolean} refresh
 * @param {{x:number, z:number}} [heading] @param {(tx:number, ty:number)=>boolean} [ready]
 * @returns {{rect:TileRect, why:'missing'|'stale'|'ahead'}|undefined}
 */
export function nextTiles(cache, view, cols, rows, refresh, heading, ready) {
    const scale = view.scale;
    const near = { tx: floorDiv(view.cellX, TILE), ty: floorDiv(view.cellZ, TILE) };
    const visible = windowTiles(view, cols, rows);
    const missing = (/** @type {number} */ tx, /** @type {number} */ ty) => cache.peek(scale, tx, ty) === undefined;
    let rect = boundsOf(visible, missing, near);
    if (rect) return { rect, why: 'missing' };
    const speed = heading === undefined ? 0 : Math.hypot(heading.x, heading.z);
    const moving = speed >= HEADING_SPEED;
    const ring = windowTiles(view, cols, rows, 1);
    // The ring's tiles are taken nearest the point a tile past the window's edge the way the view moves, else nearest the middle.
    const reach = moving ? Math.max(cols, rows) / 2 + TILE : 0;
    const aimX = view.cellX + (moving ? /** @type {{x:number}} */ (heading).x / speed * reach : 0);
    const aimZ = view.cellZ + (moving ? /** @type {{z:number}} */ (heading).z / speed * reach : 0);
    /** @type {{tx:number, ty:number}|undefined} */
    let best;
    let bestDistance = Infinity, bestAhead = false;
    for (let ty = ring.y0; ty <= ring.y1; ty++) for (let tx = ring.x0; tx <= ring.x1; tx++) {
        const inside = tx >= visible.x0 && tx <= visible.x1 && ty >= visible.y0 && ty <= visible.y1;
        if (inside || !missing(tx, ty)) continue;
        const x = (tx + 0.5) * TILE, z = (ty + 0.5) * TILE;
        const toward = moving ? (x - view.cellX) * /** @type {{x:number}} */ (heading).x + (z - view.cellZ) * /** @type {{z:number}} */ (heading).z : 0;
        if (toward < 0 || (moving && ready !== undefined && !ready(tx, ty))) continue;
        const distance = Math.hypot(x - aimX, z - aimZ);
        if (distance < bestDistance) { bestDistance = distance; best = { tx, ty }; bestAhead = toward > 0; }
    }
    if (refresh && !bestAhead) {
        rect = boundsOf(visible, (tx, ty) => cache.peek(scale, tx, ty)?.stale === true, near, STALE_COLS_MAX, STALE_ROWS_MAX);
        if (rect) return { rect, why: 'stale' };
    }
    if (!best) return undefined;
    // A tile on the west or east side of the ring runs down that column, one on the north or south side along that row.
    const column = best.tx === ring.x0 || best.tx === ring.x1;
    // The run keeps to the tiles a moving view heads to as well.
    const wanted = (/** @type {number} */ tx, /** @type {number} */ ty) => missing(tx, ty) && (!moving
        || (((tx + 0.5) * TILE - view.cellX) * /** @type {{x:number}} */ (heading).x + ((ty + 0.5) * TILE - view.cellZ) * /** @type {{z:number}} */ (heading).z >= 0
            && (ready === undefined || ready(tx, ty))));
    rect = column
        ? boundsOf({ x0: best.tx, x1: best.tx, y0: ring.y0, y1: ring.y1 }, wanted, best)
        : boundsOf({ x0: ring.x0, x1: ring.x1, y0: best.ty, y1: best.ty }, wanted, best);
    return rect ? { rect, why: 'ahead' } : undefined;
}
