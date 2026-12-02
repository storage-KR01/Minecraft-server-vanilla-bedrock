// Turns cached chunk rasters into the glyph grid the HUD draws. collectRows() resolves every cell of a view to a packed colour and a
// height from the store (the layer's own chunks, the bands just left under them, smoothed previews of chunks still being sampled);
// the 3D job (angled-job.js) projects and lights them. dressLines() then stamps the mask (its shapes are in view-mask.js; maskLines()
// alone, for rows dressed more than once) and the markers on a copy of the finished rows, each row they touch rebuilt once.
import { CHUNK, PIXELS, fineOf, heightCode } from './raster.js';
import { resolveChunk } from './terrain-source.js';
export { resolveChunk, flattened } from './terrain-source.js';
export { collectRows } from './terrain-grid.js';
/** @typedef {import('./terrain-grid.js').Grid} Grid */
import { CLEAR_CELL, glyph, iconGlyph, ICON } from './glyph.js';
import { entityIconTile } from './entity-icons.js';
import { MOB_STAMP_REACH, mobStamp } from './mob-cells.js';
import { keepApart, stampBox } from './icon-spacing.js';
import { DEATH_PIN, DEATH_STAMP, PIN_REACH, PLACE_STAMP_REACH, placePin, placeStamp } from './place-stamps.js';
import { PIN_LIMIT, maskTable, pinCell, pinRoom } from './view-mask.js';
import { createAngledJob, angledSource } from './angled-job.js';
import { DEFAULT_MARGINS, ANGLED_TILT, HEIGHT_CODE_BLOCKS } from './angled.js';

/** @typedef {{x:number,z:number,icon?:keyof typeof ICON|string,size?:3,packed?:number,stamp?:'death-x'|'place'}} Marker
 *  A one-cell icon or dot, a death (`stamp: 'death-x'`, the skull stamp), a saved place (`stamp: 'place'`, drawn as the stamp of its icon, see placeStamp) or, with `size: 3`, a 3 x 3 mob portrait (`mob_<name>`). */
/** @typedef {{cols:number, rows:number, centerX:number, centerZ:number, scale:number, dimensionId:string, layerY:number, fallbacks?:number[], wholeChunks?:boolean, exactChunks?:boolean, store:ReturnType<typeof import('./store.js').createStore>, resolved?:Map<string,{raster:import('./raster.js').Raster|undefined}>, markers?:Marker[], mask?:'circle'|'rounded', premasked?:boolean, fog?:boolean, pins?:boolean, compactPlaces?:boolean, iconCounts?:{shown:number, hidden:number}, unknownGlyph?:string, tilt?:number, refBlocks?:number, blockScale?:number, margins?:import('./angled.js').Margins, crownBlocks?:number, discardWest?:number, shadows?:boolean}} GridOptions
 *  The terrain is drawn at an angle (angled.js) at `tilt` screen rows a block; the view reads source rows past its north and south edges
 *  (angled-job.js angledSource), `margins` of them (angled.js DEFAULT_MARGINS when absent). `fog`: a cell whose colour is 0 is unknown.
 *  `refBlocks`: the height drawn at its own row, the ground under the player; `blockScale`: the blocks a cell of the source spans when it
 *  is not `scale` (the book's frames are drawn from averaged cells at scale 1); `crownBlocks`: a tree stands at most this many blocks over
 *  the ground round it (angled.js crownPass: the live map, whose large cells showed every tall crown as a bar of shade).
 *  `shadows: false`: nothing casts the sun's shadow and its pass is skipped (light-phase.js: the overworld's surface at night).
 *  `premasked`: the rows already have the holes of `mask` (maskLines); the dressing only clips the markers to it.
 *  `pins`: a saved place or death outside the view is pinned to the inside of its edge (the minimap; the book's map never pins).
 *  `compactPlaces`: places and deaths in the view are drawn as their small pins instead of their stamps (the book's map).
 *  `iconCounts`: where the dressing adds the mobs it drew and the ones it left out next to a nearer one (icon-spacing.js), for the logs. */
// `resolved` are the chunks ("cx,cz") the caller has just resolved for exactly this view (the minimap's terrainSources): the render takes
// a raster from there instead of resolving the chunk again, and falls back to resolveChunk (which queues the disk read) for a chunk the
// caller found missing.
/** The box of a mob's 3 x 3 tile round its cell (icon-spacing.js). @type {import('./icon-spacing.js').Box} */
const TILE_BOX = Object.freeze(/** @type {const} */ ([-1, -1, 1, 1]));
/** Replaces one cell of a finished row with another glyph.
 *  @param {string} line @param {number} col @param {string} cell @returns {string} */
function spliceCell(line, col, cell) {
    return line.slice(0, col) + cell + line.slice(col + 1);
}
/** The glyph each column of the row being rebuilt takes (spliceCells), cleared as it is read: one array for every row.
 *  @type {Array<string|undefined>} */
const COLUMN_CELLS = [];
/**
 * Splices the cells a row is stamped with into it at once: `cells` are column and glyph pairs in draw order, and the row is rebuilt
 * once, with slices round its stamped columns, however many cells it takes. A mob face is up to ten rows of up to ten cells, and one
 * splice a cell rebuilt (and re-read) its row for each of them: the largest self time of the minimap's dressing (2026-11-22). A later
 * cell on a column wins, as it did. A glyph longer than one UTF-16 unit, or a column that is not a cell of the row (past its end, or
 * not a whole number: a marker at NaN), moves what follows it (no glyph of the dressing is longer: palette, icons, place and death
 * stamps, mob faces and tiles), so such a row is spliced one cell at a time, as before.
 * @param {string} line @param {ReadonlyArray<number|string>} cells @returns {string}
 */
export function spliceCells(line, cells) {
    const count = cells.length;
    if (count === 0) return line;
    if (count === 2) return spliceCell(line, /** @type {number} */ (cells[0]), /** @type {string} */ (cells[1]));
    let first = Infinity, last = -1;
    for (let i = 0; i < count; i += 2) {
        const col = /** @type {number} */ (cells[i]);
        if ((col | 0) !== col || col < 0 || col >= line.length || /** @type {string} */ (cells[i + 1]).length !== 1) {
            for (let j = 0; j < count; j += 2) line = spliceCell(line, /** @type {number} */ (cells[j]), /** @type {string} */ (cells[j + 1]));
            return line;
        }
        if (col < first) first = col;
        if (col > last) last = col;
    }
    for (let i = 0; i < count; i += 2) COLUMN_CELLS[/** @type {number} */ (cells[i])] = /** @type {string} */ (cells[i + 1]);
    let out = line.slice(0, first), cursor = first;
    for (let col = first; col <= last; col++) {
        const cell = COLUMN_CELLS[col];
        if (cell === undefined) continue;
        COLUMN_CELLS[col] = undefined;
        if (col > cursor) out += line.slice(cursor, col);
        out += cell;
        cursor = col + 1;
    }
    return out + line.slice(cursor);
}
/** Stamps the holes of a mask table on the rows it cuts, in place: a few slices a row (view-mask.js maskTable).
 *  @param {(string|undefined)[]} lines @param {import('./view-mask.js').MaskTable} table @param {number} rows */
function stampMask(lines, table, rows) {
    const hole = CLEAR_CELL;
    for (let row = 0; row < rows; row++) {
        const runs = table.spans[row];
        const line = lines[row];
        if (runs.length === 0 || line === undefined) continue;
        let out = '', cursor = 0;
        for (const [start, end] of runs) {
            out += line.slice(cursor, start) + hole.repeat(end - start);
            cursor = end;
        }
        lines[row] = out + line.slice(cursor);
    }
}
/**
 * Undressed rows with the holes of a mask, the cells outside its shape, as dressLines stamps them: a copy (the rows themselves are left
 * as they are), or the rows themselves without a mask. A style's mask never changes, so the minimap masks a frame once a shape and
 * dresses copies of that (`premasked`) on every repaint, where each repaint stamped the mask again.
 * @template {string|undefined} T @param {T[]} lines @param {number} cols @param {number} rows @param {'circle'|'rounded'|undefined} shape
 * @returns {T[]}
 */
export function maskLines(lines, cols, rows, shape) {
    if (shape !== 'circle' && shape !== 'rounded') return lines;
    const out = lines.slice();
    stampMask(out, maskTable(cols, rows, shape), rows);
    return out;
}
/** The rows the dressing rebuilt with stamped cells (every map), for /atlas3d:diag (diag.js). */
let stampedRows = 0;
export const stampedRowCount = () => stampedRows;
/** The map dressing: circle or rounded mask and markers, spliced into an already built row array (the minimap keeps its frame
 *  undressed and dresses a copy, so a repaint never carries old markers along). With `premasked` the rows already have the mask's holes
 *  (maskLines): the markers are still clipped to it. The cells a row is stamped with are gathered in draw order and the row is rebuilt
 *  once (spliceCells).
 *  @param {GridOptions} options @param {(string|undefined)[]} lines
 *  @param {number} cols @param {number} rows @returns {string[]} */
export function dressLines(options, lines, cols, rows) {
    /** The cells stamped on each row, in draw order (column, glyph, column, glyph...), and the rows that have any.
     *  @type {Array<Array<number|string>|undefined>} */
    const stamped = new Array(rows);
    /** @type {number[]} */
    const touched = [];
    /** Stamps one cell of one already-built row, clipped to the view.
     *  @param {number} row @param {number} col @param {string} cell */
    function stamp(row, col, cell) {
        if (row < 0 || col < 0 || row >= rows || col >= cols) return;
        if (lines[row] === undefined) return;
        const cells = stamped[row];
        if (cells === undefined) {
            stamped[row] = [col, cell];
            touched.push(row);
        } else cells.push(col, cell);
    }
    const shape = options.mask === 'circle' || options.mask === 'rounded' ? options.mask : undefined;
    const table = shape === undefined ? undefined : maskTable(cols, rows, shape);
    /** Whether a cell lies outside the mask (never, without the mask); cells off the view are never masked.
     *  @param {number} row @param {number} col @returns {boolean} */
    function masked(row, col) {
        if (table === undefined || row < 0 || col < 0 || row >= rows || col >= cols) return false;
        return table.cells[row * cols + col] === 1;
    }
    if (table !== undefined && options.premasked !== true) stampMask(lines, table, rows);
    /** Stamps one cell of a marker, clipped to the view and to the mask.
     *  @param {number} row @param {number} col @param {string} cell */
    function stampMarker(row, col, cell) {
        if (!masked(row, col)) stamp(row, col, cell);
    }
    // The things bigger than a cell wait until every one-cell marker is stamped. From the bottom up: the mob portraits, the saved places, the death skulls (a death on the
    // spot of a waypoint stays visible, and a mob never hides either); within a layer the list order is the draw order.
    /** The mobs in marker order (the nearest last): each as its face in map cells (mob-cells.js), or as the 3 x 3 tile of a mob without
     *  one (entity-icons.js); the tiles lie under the faces.
     *  @type {Array<[row:number, col:number, face:readonly import('./mob-cells.js').MobCell[]|undefined, tile:readonly string[]|undefined]>} */
    const mobs = [];
    /** @type {Array<[row:number, col:number, cells:readonly import('./place-stamps.js').StampCell[]]>} */
    const waypoints = [];
    /** @type {Array<[row:number, col:number, cells:readonly import('./place-stamps.js').StampCell[]]>} */
    const skulls = [];
    /** Places and deaths outside the view, pinned to its edge when `options.pins` asks for it.
     *  @type {Array<{distance:number, dx:number, dz:number, cells:readonly import('./place-stamps.js').StampCell[]}>} */
    const outside = [];
    for (const marker of options.markers ?? []) {
        if (typeof marker.x !== 'number' || typeof marker.z !== 'number') continue;
        const originX = Math.floor(options.centerX) - ((cols >> 1) * options.scale);
        const originZ = Math.floor(options.centerZ) - ((rows >> 1) * options.scale);
        const col = Math.floor((marker.x - originX) / options.scale);
        const row = Math.floor((marker.z - originZ) / options.scale);
        if (options.pins === true && (marker.stamp === 'place' || marker.stamp === 'death-x')
            && (col < 0 || row < 0 || col >= cols || row >= rows || masked(row, col))) {
            const pin = marker.stamp === 'place' ? placePin(marker.icon) : DEATH_PIN;
            const dx = (col - (cols >> 1)), dz = (row - (rows >> 1));
            if (pin !== undefined) outside.push({ distance: Math.hypot(dx, dz), dx, dz, cells: pin });
            continue;
        }
        if (marker.stamp === 'place' || marker.stamp === 'death-x') {
            // A saved place and a death are stamps of palette cells (place-stamps.js) that reach PLACE_STAMP_REACH cells past their own: one just outside the view still
            // shows its inner edge. The stamp is unshaded and has no cell where its picture has none, so it reads on any terrain and the terrain shows through it.
            const compact = options.compactPlaces === true;
            const cells = marker.stamp === 'place' ? (compact ? placePin(marker.icon) : placeStamp(marker.icon)) : (compact ? DEATH_PIN : DEATH_STAMP);
            const reach = compact ? PIN_REACH : PLACE_STAMP_REACH;
            if (cells !== undefined && col >= -reach && row >= -reach && col < cols + reach && row < rows + reach) (marker.stamp === 'place' ? waypoints : skulls).push([row, col, cells]);
            continue;
        }
        if (marker.size === 3) {
            // A vanilla mob: its face in map cells, about the size of the player's locator (2026-11-16, the 3 x 3 tiles were four pixels).
            // The book's map (compact) at half resolution: its cells are larger, the face as large as the minimap's.
            const face = typeof marker.icon === 'string' ? mobStamp(marker.icon, options.compactPlaces === true) : undefined;
            if (face !== undefined) {
                if (col >= -MOB_STAMP_REACH && row >= -MOB_STAMP_REACH && col < cols + MOB_STAMP_REACH && row < rows + MOB_STAMP_REACH) mobs.push([row, col, face, undefined]);
                continue;
            }
            // A 3x3 tile reaches one cell past its centre: a mob just outside the view still shows its inner edge.
            const tile = typeof marker.icon === 'string' ? entityIconTile(marker.icon) : undefined;
            if (tile !== undefined && col >= -1 && row >= -1 && col <= cols && row <= rows) mobs.push([row, col, undefined, tile]);
            continue;
        }
        if (col < 0 || row < 0 || col >= cols || row >= rows) continue;
        if (typeof marker.packed === 'number') {
            // Coloured dot: an RGB444 colour straight from the caller, no
            // shading, drawn by its palette glyph (exact for the primaries).
            stampMarker(row, col, glyph(marker.packed & 0xfff));
            continue;
        }
        if (marker.icon !== undefined && Object.hasOwn(ICON, marker.icon)) stampMarker(row, col, iconGlyph(/** @type {keyof typeof ICON} */ (marker.icon)));
    }
    // Mobs never pile up (icon-spacing.js): the nearest is drawn whole, one that would cover part of a face already placed is left out.
    const { kept, hidden } = keepApart(mobs, ([row, col, face]) => [row, col, face ? stampBox(face) : TILE_BOX]);
    if (options.iconCounts) { options.iconCounts.shown += kept.length; options.iconCounts.hidden += hidden; }
    for (const [row, col, , tile] of kept) {
        if (tile) for (let dr = -1; dr <= 1; dr++) for (let dc = -1; dc <= 1; dc++) stampMarker(row + dr, col + dc, tile[(dr + 1) * 3 + dc + 1]);
    }
    for (const [row, col, face] of kept) if (face) for (const point of face) stampMarker(row + point.dz, col + point.dx, point.cell);
    for (const [row, col, cells] of [...waypoints, ...skulls]) for (const point of cells) stampMarker(row + point.dz, col + point.dx, point.cell);
    if (outside.length) {
        // The nearest PIN_LIMIT, drawn farthest first so the nearest lies on top where two meet.
        const room = pinRoom(cols, rows, shape);
        const nearest = outside.sort((a, b) => a.distance - b.distance).slice(0, PIN_LIMIT).reverse();
        for (const { dx, dz, cells } of nearest) {
            const at = pinCell(room, cols, rows, dx, dz);
            if (at !== undefined) for (const point of cells) stampMarker(at[0] + point.dz, at[1] + point.dx, point.cell);
        }
    }
    stampedRows += touched.length;
    for (const row of touched) lines[row] = spliceCells(/** @type {string} */ (lines[row]), /** @type {Array<number|string>} */ (stamped[row]));
    return /** @type {string[]} */ (lines);
}
/** One-shot terrain, undressed. @param {GridOptions} options @returns {string[]} one string per row */
export function renderTerrain(options) {
    const job = createAngledJob(options);
    job.step(options.rows);
    return job.lines;
}
// Stable entry points for callers of the terrain renderer.
export { createAngledJob as createTerrainJob } from './angled-job.js';
/** The lowest and highest explored top of a chunk in blocks (the one-block correction counted), worked out once a raster.
 *  @type {WeakMap<import('./raster.js').Raster, {low:number, high:number}>} */
const SPANS = new WeakMap();
/** @param {import('./raster.js').Raster} raster */
function heightSpan(raster) {
    let span = SPANS.get(raster);
    if (span !== undefined) return span;
    let low = Infinity, high = -Infinity;
    const { heights, colors, fine } = raster;
    for (let i = 0; i < PIXELS; i++) {
        const code = heights[i];
        if (code === 0 || colors[i] === 0) continue;
        const top = code * HEIGHT_CODE_BLOCKS;
        if (top > high) high = top;
        if (top - (fine ? fine[i] & 1 : 0) < low) low = top - (fine ? fine[i] & 1 : 0);
    }
    span = { low, high };
    SPANS.set(raster, span);
    return span;
}
/** The fewest rows a margin is cut to. */
const MIN_MARGIN = 4;
/** The source rows a job of `options` must read past its view, fitted to the land in reach of it: land under the reference shows south
 *  of its place (the rows north of the view reach in), land over it north (the rows south of it), `tilt` rows a block. The margins of a
 *  zoom (`options.margins`) cover the most any land may need; the lowest and highest tops of the chunks they read cut them down to what
 *  this land needs: on gentle ground a third of the rows, and every row read is collected, projected and shaded (a tile cost 14 ms of
 *  script in the user's game, 2026-11-15). @param {GridOptions} options @returns {import('./angled.js').Margins} */
export function fitMargins(options) {
    const full = options.margins ?? DEFAULT_MARGINS;
    if (typeof options.refBlocks !== 'number' || !Number.isFinite(options.refBlocks)) return full;
    // The reference as the job measures it (angled-job.js: a height code and its one-block correction), in the rasters' blocks.
    const ref = heightCode(options.refBlocks) * HEIGHT_CODE_BLOCKS - fineOf(options.refBlocks);
    const tilt = options.tilt ?? ANGLED_TILT, scale = options.scale;
    const source = angledSource({ ...options, margins: full });
    const x0 = Math.floor(source.centerX) - ((source.cols >> 1) * scale), z0 = Math.floor(source.centerZ) - ((source.rows >> 1) * scale);
    const cx0 = Math.floor(x0 / CHUNK), cx1 = Math.floor((x0 + (source.cols - 1) * scale) / CHUNK);
    const cz0 = Math.floor(z0 / CHUNK), cz1 = Math.floor((z0 + (source.rows - 1) * scale) / CHUNK);
    let low = Infinity, high = -Infinity;
    for (let cz = cz0; cz <= cz1; cz++) for (let cx = cx0; cx <= cx1; cx++) {
        // A chunk the caller resolved is its answer, a missing one included (looked up again it cost the store's lookups twice).
        const entry = options.resolved?.get(`${cx},${cz}`);
        const raster = entry !== undefined ? entry.raster
            : resolveChunk(options.store, options.dimensionId, options.layerY, options.fallbacks ?? [], cx, cz, false, options.wholeChunks === true, options.exactChunks === true);
        if (raster === undefined) continue;
        const span = heightSpan(raster);
        if (span.low < low) low = span.low;
        if (span.high > high) high = span.high;
    }
    // Nothing explored in reach: the clouds lie flat at the reference.
    if (low === Infinity) return { north: Math.min(full.north, MIN_MARGIN), south: Math.min(full.south, MIN_MARGIN) };
    return marginsFor(low, high, ref, tilt, full);
}
/** The rows land from `low` to `high` (blocks) reaches past its place against the reference `ref`, `tilt` rows a block, within `full`.
 *  @param {number} low @param {number} high @param {number} ref @param {number} tilt @param {import('./angled.js').Margins} full
 *  @returns {import('./angled.js').Margins} */
function marginsFor(low, high, ref, tilt, full) {
    return { north: Math.min(full.north, Math.max(MIN_MARGIN, Math.ceil((ref - low) * tilt) + 1)),
        south: Math.min(full.south, Math.max(MIN_MARGIN, Math.ceil((high - ref) * tilt) + 1)) };
}
/**
 * The rows one chunk's land reaches past its own against a reference: the tiles that read it to draw anything of it are those within
 * these rows (live-tiles.js tilesOfChunk), the same rule a job's margins follow (fitMargins). A chunk that lands drew again every tile the
 * tallest peak and the deepest drop of any land could reach, 4 to 8 of them, each a 3D job (2026-11-20: a tile drawn about eight times
 * in a flight). @param {import('./raster.js').Raster} raster @param {number} refBlocks the tiles' reference (blocks)
 * @param {number} tilt rows a block @param {import('./angled.js').Margins} full @returns {import('./angled.js').Margins}
 */
export function chunkReach(raster, refBlocks, tilt, full) {
    const span = heightSpan(raster);
    if (span.low === Infinity) return { north: Math.min(full.north, MIN_MARGIN), south: Math.min(full.south, MIN_MARGIN) };
    return marginsFor(span.low, span.high, heightCode(refBlocks) * HEIGHT_CODE_BLOCKS - fineOf(refBlocks), tilt, full);
}
/** Whether any chunk of a grid's area has terrain to draw: its own, a band it falls back to or its region's summary (resolveChunk
 *  draws from those), with the disk read of a chunk not in memory asked for, as collectRows asks. Raw lookups: resolveChunk would mix
 *  each chunk with its fallbacks, more work than a yes or no needs in a band that falls back (2026-11-16).
 *  @param {GridOptions} options @returns {boolean} */
export function anyTerrain(options) {
    const { cols, rows, scale, store, dimensionId, layerY } = options;
    const fallbacks = options.fallbacks ?? [];
    const originX = Math.floor(options.centerX) - ((cols >> 1) * scale), originZ = Math.floor(options.centerZ) - ((rows >> 1) * scale);
    const cx0 = Math.floor(originX / CHUNK), cx1 = Math.floor((originX + (cols - 1) * scale) / CHUNK);
    const cz0 = Math.floor(originZ / CHUNK), cz1 = Math.floor((originZ + (rows - 1) * scale) / CHUNK);
    for (let cz = cz0; cz <= cz1; cz++) for (let cx = cx0; cx <= cx1; cx++) {
        if (store.peek(dimensionId, layerY, cx, cz) !== undefined) return true;
        store.request(dimensionId, layerY, cx, cz);
        for (const fallback of fallbacks) {
            if (typeof fallback === 'number' && fallback !== layerY && store.peek(dimensionId, fallback, cx, cz) !== undefined) return true;
        }
        if (store.peekSummary?.(dimensionId, layerY, cx, cz, true) !== undefined) return true;
    }
    return false;
}
/**
 * Whether any chunk under a grid's own cells draws something. A view that draws exact land only (`exactChunks`, the minimap) draws
 * nothing of a chunk short of its 2-block grid, so the ring a moving view draws ahead, which waited for any land (a coarse preview too),
 * was drawn all unexplored land and again as the chunks under it landed (2026-11-20). Waiting for every chunk drew it only once it was on
 * screen, with the unexplored land at the edge meanwhile. Other views: anyTerrain.
 * @param {GridOptions} options @returns {boolean}
 */
export function drawableTerrain(options) {
    if (options.exactChunks !== true) return anyTerrain(options);
    const { cols, rows, scale, store, dimensionId, layerY } = options;
    const originX = Math.floor(options.centerX) - ((cols >> 1) * scale), originZ = Math.floor(options.centerZ) - ((rows >> 1) * scale);
    const cx0 = Math.floor(originX / CHUNK), cx1 = Math.floor((originX + (cols - 1) * scale) / CHUNK);
    const cz0 = Math.floor(originZ / CHUNK), cz1 = Math.floor((originZ + (rows - 1) * scale) / CHUNK);
    for (let cz = cz0; cz <= cz1; cz++) for (let cx = cx0; cx <= cx1; cx++) {
        if (resolveChunk(store, dimensionId, layerY, options.fallbacks ?? [], cx, cz, true, options.wholeChunks === true, true) !== undefined) return true;
    }
    return false;
}
