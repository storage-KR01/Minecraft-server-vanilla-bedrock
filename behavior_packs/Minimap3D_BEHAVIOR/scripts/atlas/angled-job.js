// Projects collected terrain in bounded slices and encodes finished rows as HUD glyphs.
import { fineOf, heightCode } from './raster.js';
import { DEFAULT_MARGINS, NOTHING, TOP, UNDER, UNKNOWN, WALL, WIDE_SCALE,
    createProjection, faceColor, projectColumns, createWaterPass, crownPass, reliefPass, resetProjection, sourceRows, sunHorizon } from './angled.js';
import { angledGlyph } from './angled-light.js';
import { unexploredGlyphs } from './unexplored.js';

import { createGrid, createRowCollector } from './terrain-grid.js';
/** @typedef {import('./view.js').GridOptions} GridOptions */

/** What a job writes in a cell of unknown land at a world block: the caller's glyph (the book and the live map: their sheet of cloud shows
 *  through), else the unexplored land of the layer (unexplored.js: the clouds on the surface, a dark ground in a cave band, the Nether
 *  and the End). One place for the kinds of rows that draw it. @param {GridOptions} options @returns {(x:number, z:number)=>string} */
function unknownCells(options) {
    const own = options.unknownGlyph;
    return own !== undefined ? () => own : unexploredGlyphs(options.dimensionId, options.layerY);
}

/** The source grid a 3D view reads: the view's columns over its rows plus the margins (angled.js; `options.margins` or the default),
 *  as grid options whose origin (view.js collectRows: floor(centre) - half the count) lands `north` rows north of the view's. Also what the
 *  minimap resolves its chunks for. @param {GridOptions} options @returns {GridOptions} */
export function angledSource(options) {
    const margins = options.margins ?? DEFAULT_MARGINS;
    const rows = sourceRows(options.rows, margins);
    const shift = (rows >> 1) - (options.rows >> 1) - margins.north;
    return { ...options, rows, centerZ: Math.floor(options.centerZ) + shift * options.scale };
}
/** The height drawn at its own row when the caller does not give one: the column at the centre of the view, or the nearest known column
 *  on the centre row, or sea level when the row is unknown; as a raster code and its one-block correction.
 *  @param {{cols:number, rows:number, heights:ArrayLike<number>, fine:ArrayLike<number>}} grid @param {import('./angled.js').Margins} margins
 *  @returns {{code:number, fine:number}} */
function centreReference(grid, margins) {
    const row = margins.north + ((grid.rows - margins.north - margins.south) >> 1), centre = grid.cols >> 1;
    for (let d = 0; d <= centre; d++) {
        for (const col of [centre - d, centre + d]) {
            const at = row * grid.cols + col;
            const code = col >= 0 && col < grid.cols ? grid.heights[at] : -1;
            if (code > 0) return { code, fine: grid.fine[at] & 1 };
        }
    }
    return { code: heightCode(64), fine: 0 };
}

/** The picture of a view with nothing explored in reach: each cell the clouds of its own block (or the caller's glyph), as a 3D job
 *  draws unknown land, with no row read (tile-view.js fills the tiles with nothing in reach with it). @param {GridOptions} options
 *  @returns {string[]} */
export function cloudLines(options) {
    const { cols, rows, scale } = options;
    const originX = Math.floor(options.centerX) - ((cols >> 1) * scale), originZ = Math.floor(options.centerZ) - ((rows >> 1) * scale);
    const unknownAt = unknownCells(options);
    const lines = /** @type {string[]} */ (new Array(rows)), chars = new Array(cols);
    for (let row = 0; row < rows; row++) {
        const worldZ = originZ + (row + 0.5) * scale;
        // All four unexplored patterns change only at even block boundaries. At 1:1,
        // reuse the identical neighbouring row and evaluate a horizontal pair once.
        if (scale === 1) {
            if (row > 0 && (Math.floor(worldZ) & 1)) { lines[row] = lines[row - 1]; continue; }
            for (let col = 0; col < cols;) {
                const x = originX + col, ch = unknownAt(x + 0.5, worldZ);
                chars[col++] = ch;
                if ((x & 1) === 0 && col < cols) chars[col++] = ch;
            }
        } else for (let col = 0; col < cols; col++) chars[col] = unknownAt(originX + (col + 0.5) * scale, worldZ);
        lines[row] = chars.join('');
    }
    return lines;
}
/** @param {GridOptions} options
 */
export function createAngledJob(options) {
    const margins = options.margins ?? DEFAULT_MARGINS;
    const source = angledSource(options);
    const { cols, rows, scale } = options;
    const size = cols * source.rows;
    // Tile jobs discard their western shadow context; its heights still cast shadows and its
    // projection still supplies outline depths and the cloud bounds used by the scheduler.
    const left = options.discardWest ?? 0;
    const unknownAt = unknownCells(options);
    // What collectRows fills (view.js Grid) and the projection reads, with the chunks it resolved: kept for the whole job, its slices of
    // one row each looked the same chunks up again (three store lookups a chunk a slice, 2026-11-15).
    const grid = { ...createGrid(cols, source.rows), sources: new Map() };
    const collect = createRowCollector(source, grid);
    // The sun's horizon of every source cell, for the shadows it casts. `shadows: false` (the overworld's surface at night, light-phase.js)
    // casts none: no horizon is worked out, and the cells are drawn as by day but in no shadow (the canopy's shade stays: angled.js UNDER).
    const horizon = options.shadows === false ? undefined : new Float32Array(size);
    const view = createProjection(cols, rows);
    const lines = /** @type {string[]} */ (new Array(rows)), chars = new Array(cols).fill(" ");
    const originX = Math.floor(options.centerX) - ((cols >> 1) * scale);
    const originZ = Math.floor(source.centerZ) - ((source.rows >> 1) * scale);
    const viewOriginZ = originZ + margins.north * scale;
    /** @type {'collect'|'relief'|'project'|'lines'|'done'} */
    let phase = 'collect';
    let next = 0;
    /** Nothing explored in the job's rows: every cell is the clouds, and nothing is projected (unexplored land lies flat at the
     *  reference height under them, so each view cell shows the clouds over its own ground). A tile of the ring ahead of an unexplored
     *  edge cost almost two thirds of a tile of land for that picture (2026-11-15). */
    let clouds = false;
    /** The first and last column of each view row drawn as clouds (-1: none), for `cloudsIn`. */
    const cloudFirst = new Int16Array(rows).fill(-1), cloudLast = new Int16Array(rows).fill(-1);
    /** @type {import('./angled.js').AngledSource|undefined} */
    let projecting;
    /** Every source cell's height in blocks (angled.js blockHeights), filled band by band as the rows are collected. */
    const blocks = new Float32Array(size);
    /** The heights the land stands by, worked out in two passes over the source rows between the collection and the projection: zoomed
     *  out, by its ground (angled.js reliefPass); closer in, on a view that asks for it (`crownBlocks`: the live map), with the crowns
     *  capped over the ground round them (crownPass). They place the tops and give their slope, shadows and occlusion; the colours keep
     *  each cell's own height. */
    const wide = (options.blockScale ?? scale) >= WIDE_SCALE;
    const crown = !wide && (options.crownBlocks ?? 0) > 0 ? /** @type {number} */ (options.crownBlocks) : 0;
    const shaped = wide || crown > 0;
    const lowered = shaped ? new Float32Array(size) : undefined, relief = shaped ? new Float32Array(size) : undefined;
    /** One sheet of water, not blotches of the floor's colour under it (angled.js createWaterPass): along the rows as they are collected,
     *  down the columns with the projection's bands. */
    // Its dither is anchored to the world's cells, so the tiles of a view meet without a seam in it.
    const water = createWaterPass(grid, undefined, blocks, { x: Math.round(originX / scale), z: Math.round(originZ / scale) });
    /** @param {number} rowStart @param {number} rowEnd */
    function buildRows(rowStart, rowEnd) {
        const { kind, from, light, shadow, near, flatStep, outlineNear } = view;
        const { packed, walls } = grid;
        if (clouds) {
            for (let row = rowStart; row <= rowEnd; row++) {
                cloudFirst[row] = 0; cloudLast[row] = cols - 1;
                const worldZ = viewOriginZ + (row + 0.5) * scale;
                for (let col = left; col < cols; col++) chars[col] = unknownAt(originX + (col + 0.5) * scale, worldZ);
                lines[row] = chars.join('');
            }
            return;
        }
        const last = rows - 1, lastCol = cols - 1;
        for (let row = rowStart; row <= rowEnd; row++) {
            // The scheduler records each row's first and last unknown cell, including the
            // cropped context. Preserve that conservative interval so reveal timing stays unchanged.
            for (let c = 0, i = row * cols; c < left; c++, i++) {
                if (kind[i] === NOTHING || kind[i] === UNKNOWN || from[i] < 0) {
                    if (cloudFirst[row] < 0) cloudFirst[row] = c;
                    cloudLast[row] = c;
                }
            }
            // The last cell's inputs and glyph: runs of flat ground repeat them, and a comparison is cheaper than the cache's lookup.
            let lastBase = -1, lastKind = -1, lastShade = false, lastLight = -1, lastHeight = NaN, lastEdge = false, lastGlyph = '';
            for (let col = left, at = row * cols + left; col < cols; col++, at++) {
                const shows = kind[at], cell = from[at];
                if (shows === NOTHING || shows === UNKNOWN || cell < 0) {
                    if (cloudFirst[row] < 0) cloudFirst[row] = col;
                    cloudLast[row] = col;
                    // Unexplored land is drawn anchored where it stands, not where it lands on screen (unknownCells: the caller's glyph,
                    // or the clouds or the dark ground of the layer).
                    const worldX = originX + (col + 0.5) * scale;
                    const worldZ = (cell < 0 ? viewOriginZ + row * scale : originZ + Math.floor(cell / cols) * scale) + 0.5 * scale;
                    chars[col] = unknownAt(worldX, worldZ);
                    continue;
                }
                const base = shows === WALL ? faceColor(packed[cell], walls[cell]) : packed[cell];
                // angled.js outlined, in place (a call a cell is most of its cost in the game's interpreter): a neighbour more than
                // outlineNear nearer than flat ground there would be.
                const self = near[at] + outlineNear;
                const edge = self !== -Infinity && ((row > 0 && near[at - cols] + flatStep > self) || (row < last && near[at + cols] - flatStep > self)
                    || (col > 0 && near[at - 1] > self) || (col < lastCol && near[at + 1] > self));
                // Under a canopy (angled.js UNDER) the leaves' colour lies in deep shade: trunks and the dark ground under the crowns.
                const shade = shadow[at] === 1 || shows === UNDER, lit = light[at], height = blocks[cell];
                if (base !== lastBase || (shows === TOP) !== (lastKind === TOP) || shade !== lastShade || lit !== lastLight || height !== lastHeight
                    || edge !== lastEdge) {
                    lastGlyph = angledGlyph(base, shows !== TOP, shade, lit, height, edge);
                    lastBase = base; lastKind = shows; lastShade = shade; lastLight = lit; lastHeight = height; lastEdge = edge;
                }
                chars[col] = lastGlyph;
            }
            lines[row] = chars.join('');
        }
    }
    return {
        /** Does the next `count` view rows' worth of work: collecting their share of the source rows, projecting their share of the
         *  columns, or building `count` rows. @param {number} count @returns {number} */
        step(count) {
            if (phase === 'done') return 0;
            const share = Math.max(1, count) / rows;
            const all = count >= rows;
            if (phase === 'collect') {
                const end = all ? source.rows - 1 : Math.min(source.rows, next + Math.ceil(share * source.rows)) - 1;
                collect(next, end);
                // The heights in blocks and the water's sums along the rows, in one walk of the rows just collected.
                water.rows(next, end);
                next = end + 1;
                if (next < source.rows) return Math.max(1, Math.ceil(count));
                let unknown = 0;
                for (let row = 0; row < source.rows; row++) unknown += grid.unknownRows[row];
                if (unknown === size) {
                    clouds = true; phase = 'lines';
                } else {
                    // The height drawn at its own row: the ground under the player's feet when the caller knows it (the minimap: the column
                    // under the player can be a tree's crown, and the whole map jumped as they walked under trees), else the centre column.
                    const ref = typeof options.refBlocks === 'number' && Number.isFinite(options.refBlocks)
                        ? { code: heightCode(options.refBlocks), fine: fineOf(options.refBlocks) } : centreReference(grid, margins);
                    projecting = { cols, rows: source.rows, heights: grid.heights, packed: grid.packed, fine: grid.fine, walls: grid.walls,
                        blocks: relief ?? blocks, refCode: ref.code, refFine: ref.fine, tilt: options.tilt, horizon, scale: options.blockScale ?? scale,
                        marginNorth: margins.north };
                    resetProjection(view);
                    phase = shaped ? 'relief' : 'project';
                }
                next = 0;
                if (!all) return Math.max(1, Math.ceil(count));
            }
            if (phase === 'relief' && lowered !== undefined && relief !== undefined) {
                // The first pass over every row, then the second: `next` counts the rows of both.
                const total = 2 * source.rows;
                const end = all ? total : Math.min(total, next + 2 * Math.ceil(share * source.rows));
                if (next < source.rows) {
                    const last = Math.min(end, source.rows) - 1;
                    if (wide) reliefPass(blocks, lowered, cols, source.rows, next, last, 'low');
                    else crownPass(blocks, lowered, grid.fine, cols, source.rows, next, last, 'across');
                }
                if (end > source.rows) {
                    const first = Math.max(next, source.rows) - source.rows, last = end - source.rows - 1;
                    if (wide) reliefPass(lowered, relief, cols, source.rows, first, last, 'mean');
                    else crownPass(lowered, relief, grid.fine, cols, source.rows, first, last, 'down', blocks, crown);
                }
                next = end;
                if (next < total) return Math.max(1, Math.ceil(count));
                phase = 'project'; next = 0;
                if (!all) return Math.max(1, Math.ceil(count));
            }
            if (phase === 'project') {
                const end = all ? cols : Math.min(cols, next + Math.ceil(share * cols));
                const band = /** @type {import('./angled.js').AngledSource} */ (projecting);
                // The sun shines from the west: the horizon of a band needs only the bands west of it, done on the steps before.
                if (horizon !== undefined) sunHorizon(band, horizon, next, end);
                water.columns(Math.max(left, next), end);
                projectColumns(band, view, next, end);
                next = end;
                if (next < cols) return Math.max(1, Math.ceil(count));
                phase = 'lines'; next = 0;
                if (!all) return Math.max(1, Math.ceil(count));
            }
            const end = all ? rows - 1 : Math.min(rows, next + Math.max(1, Math.ceil(count))) - 1;
            buildRows(next, end);
            next = end + 1;
            if (next >= rows) phase = 'done';
            return Math.max(1, Math.ceil(count));
        },
        get done() { return phase === 'done'; },
        /** The phase the next step runs (collect, relief, project, lines, done): a development build times the steps by it (tile-view.js). */
        get phase() { return phase; },
        get rows() { return phase === 'done' ? rows : phase === 'lines' ? next : 0; },
        /** Whether a cell of view rows row0..row1 between columns col0 and col1 was drawn as clouds (each row's first to last: a tile
         *  that shows none needs no redraw when a chunk lands in its margins). @param {number} col0 @param {number} col1 @param {number} row0
         *  @param {number} row1 @returns {boolean} */
        cloudsIn(col0, col1, row0, row1) {
            for (let row = Math.max(0, row0); row <= Math.min(rows - 1, row1); row++) {
                if (cloudFirst[row] >= 0 && cloudFirst[row] <= col1 && cloudLast[row] >= col0) return true;
            }
            return false;
        },
        /** The chunks the job read and found nothing of, as cx, cz pairs: the owner draws the tiles that show clouds again when one of
         *  them lands (tile-view.js). @returns {number[]} */
        get holes() {
            const out = [];
            for (const [key, raster] of grid.sources) {
                if (raster !== undefined) continue;
                const comma = key.indexOf(',');
                out.push(Number(key.slice(0, comma)), Number(key.slice(comma + 1)));
            }
            return out;
        },
        lines,
    };
}
