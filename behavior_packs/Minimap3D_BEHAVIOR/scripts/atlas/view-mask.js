// The shapes of the masked minimap and the room of the pins at its edge (from atlas/view.js, 0.8.3.41): which cells of a view of a
// size lie outside its circle or its chamfered frame, and where a whole pin of a place or a death outside the view fits inside it.
// Each table is computed once per shape and size (the views come in a handful of sizes). Pure: no game imports.
import { CELL_PITCH, FRAME_CHAMFER, FRAME_INSET, GLYPH_UNITS, MASK_MARGIN, MINIMAP_FONT_SCALE, SEAM_COVER } from './minimap-layout.js';
import { PIN_REACH } from './place-stamps.js';

// The masked minimap: the cells outside the shape are stamped as the transparent hole glyph before the markers, and every
// marker goes through `stampMarker`, which leaves them as holes. Two shapes, both
// measured in GUI space because a glyph cell is wider than tall: `circle` uses native-calibrated cell centres, with
// the HUD's narrow metal rim concealing their corners; this calibration is from the user's GUI3 capture, not a
// universal engine font metric. The undressed/cache-owned rows have already been copied before this display seam.
// `rounded` (the shape's key, kept from the earlier frame) is cut against the HUD frame of the `minimap` style (minimap-layout.js):
// the map sits FRAME_INSET inside the frame, an octagon whose corners are cut at 45 degrees FRAME_CHAMFER units along each edge;
// a cell is drawn whole (an 8 x 8 unit a font scale quad, CELL_PITCH apart) and again by the seam cover, so it is kept only when
// that quad and its cover lie MASK_MARGIN inside the cut. The stair-step this leaves along the cut lies under the frame's corner
// facets, which are deeper than its sides for it.
/** Depth of a point inside a w x h rectangle whose corners are cut at 45 degrees c units along each edge (negative outside).
 *  @param {number} x @param {number} y @param {number} w @param {number} h @param {number} c */
function chamferDepth(x, y, w, h, c) {
    const side = Math.min(x, w - x, y, h - y);
    const cut = (Math.min(x, w - x) + Math.min(y, h - y) - c) / Math.SQRT2;
    return Math.min(side, cut);
}
/** Whether a cell lies outside the mask (never, without the mask).
 *  @param {'circle'|'rounded'|undefined} shape @param {number} cols @param {number} rows @param {number} row @param {number} col
 *  @returns {boolean} */
export function maskedCell(shape, cols, rows, row, col) {
    if (shape === 'circle') {
        // The cell's pitch on screen (1.445 x 1.36 units for the 48 cells it was calibrated on, half that for the 96 of 2026-11-15).
        const [pitchX, pitchY] = CELL_PITCH;
        const radius = Math.min(cols * pitchX, rows * pitchY) / 2;
        const dx = (col + 0.5 - cols / 2) * pitchX;
        const dz = (row + 0.5 - rows / 2) * pitchY;
        return dx * dx + dz * dz > radius * radius + 1e-9;
    }
    if (shape === 'rounded') {
        const quad = GLYPH_UNITS[1] * MINIMAP_FONT_SCALE;
        const width = cols * CELL_PITCH[0] + 2 * FRAME_INSET, height = rows * CELL_PITCH[1] + 2 * FRAME_INSET;
        const x0 = FRAME_INSET + col * CELL_PITCH[0], y0 = FRAME_INSET + row * CELL_PITCH[1];
        const x1 = x0 + quad + SEAM_COVER[0], y1 = y0 + quad + SEAM_COVER[1];
        const least = MASK_MARGIN - 1e-9;
        return !(chamferDepth(x0, y0, width, height, FRAME_CHAMFER) >= least && chamferDepth(x1, y0, width, height, FRAME_CHAMFER) >= least
            && chamferDepth(x0, y1, width, height, FRAME_CHAMFER) >= least && chamferDepth(x1, y1, width, height, FRAME_CHAMFER) >= least);
    }
    return false;
}
/** @typedef {{spans:Array<Array<[number, number]>>, cells:Uint8Array}} MaskTable */
/** One table per (shape, cols, rows): the views come in a handful of sizes, so the cache stays tiny.
 *  @type {Map<string, MaskTable>} */
const MASKS = new Map();
/** The mask of one view size, computed once: per row, the [start, end) runs of hole cells, plus one flag per cell
 *  for the markers. Stamping a row is then a few slices instead of one string splice per hole cell (the per-cell
 *  splice was the largest self time of the minimap tick). Both shapes are convex, so a row's holes are a run from each end: a row is
 *  read in from both ends to its first kept cell, not cell by cell (the 9,216 cells of the 96 x 96 minimap were most of its first
 *  frame, 2026-11-16).
 *  @param {number} cols @param {number} rows @param {'circle'|'rounded'|undefined} shape @returns {MaskTable} */
export function maskTable(cols, rows, shape) {
    const key = `${shape}|${cols}x${rows}`;
    let table = MASKS.get(key);
    if (table !== undefined) return table;
    /** @type {Array<Array<[number, number]>>} */
    const spans = [];
    const cells = new Uint8Array(cols * rows);
    for (let row = 0; row < rows; row++) {
        let left = 0;
        while (left < cols && maskedCell(shape, cols, rows, row, left)) left++;
        let right = cols;
        while (right > left && maskedCell(shape, cols, rows, row, right - 1)) right--;
        cells.fill(1, row * cols, row * cols + left);
        cells.fill(1, row * cols + right, (row + 1) * cols);
        /** @type {Array<[number, number]>} */
        const runs = [];
        if (left === cols) runs.push([0, cols]);
        else {
            if (left > 0) runs.push([0, left]);
            if (right < cols) runs.push([right, cols]);
        }
        spans.push(runs);
    }
    table = { spans, cells };
    MASKS.set(key, table);
    return table;
}
/** How many places and deaths outside the view are pinned to its edge at most: the nearest ones. */
export const PIN_LIMIT = 8;
/** One table per (shape, cols, rows): 1 where a whole pin (its picture and outline, PIN_REACH cells round its cell, corners
 *  left out) lies inside the view and off the mask. @type {Map<string, Uint8Array>} */
const PIN_ROOM = new Map();
/** @param {number} cols @param {number} rows @param {'circle'|'rounded'|undefined} shape @returns {Uint8Array} */
export function pinRoom(cols, rows, shape) {
    const key = `${shape}|${cols}x${rows}`;
    let room = PIN_ROOM.get(key);
    if (room !== undefined) return room;
    const holes = shape === undefined ? undefined : maskTable(cols, rows, shape).cells;
    room = new Uint8Array(cols * rows);
    // The holes counted over every rectangle from the top left (a summed-area table): the square round a cell, its corners left out,
    // is then four lookups and the corners, not (2 PIN_REACH + 1)^2 reads a cell.
    const w = cols + 1;
    const sum = new Int32Array(w * (rows + 1));
    for (let row = 0; row < rows; row++) for (let col = 0; col < cols; col++) {
        sum[(row + 1) * w + col + 1] = (holes?.[row * cols + col] ?? 0) + sum[row * w + col + 1] + sum[(row + 1) * w + col] - sum[row * w + col];
    }
    const hole = (/** @type {number} */ r, /** @type {number} */ c) => holes?.[r * cols + c] ?? 0;
    for (let row = PIN_REACH; row < rows - PIN_REACH; row++) for (let col = PIN_REACH; col < cols - PIN_REACH; col++) {
        const r0 = row - PIN_REACH, r1 = row + PIN_REACH + 1, c0 = col - PIN_REACH, c1 = col + PIN_REACH + 1;
        const square = sum[r1 * w + c1] - sum[r0 * w + c1] - sum[r1 * w + c0] + sum[r0 * w + c0];
        const corners = hole(r0, c0) + hole(r0, c1 - 1) + hole(r1 - 1, c0) + hole(r1 - 1, c1 - 1);
        room[row * cols + col] = square - corners === 0 ? 1 : 0;
    }
    PIN_ROOM.set(key, room);
    return room;
}
/** The cell where a pin goes for a point outside the view: the last cell with room for it on the way from the middle of the view
 *  towards the point (dx, dz cells from the middle). The room is convex round the middle, so a halving search finds it.
 *  @param {Uint8Array} room @param {number} cols @param {number} rows @param {number} dx @param {number} dz
 *  @returns {[row:number, col:number]|undefined} */
export function pinCell(room, cols, rows, dx, dz) {
    const mx = (cols >> 1) + 0.5, mz = (rows >> 1) + 0.5;
    /** @param {number} t */
    const cellAt = t => [Math.floor(mz + t * dz), Math.floor(mx + t * dx)];
    /** @param {number[]} cell */
    const fits = ([row, col]) => row >= 0 && col >= 0 && row < rows && col < cols && room[row * cols + col] === 1;
    if (!fits(cellAt(0))) return undefined;
    let low = 0, high = 1;
    for (let step = 0; step < 14; step++) {
        const middle = (low + high) / 2;
        if (fits(cellAt(middle))) low = middle; else high = middle;
    }
    return /** @type {[number, number]} */ (cellAt(low));
}
/** The hole runs of every row of a masked view, [start, end) per run; computed once per size and shape.
 *  @param {number} cols @param {number} rows @param {'circle'|'rounded'|undefined} shape
 *  @returns {Array<Array<[number, number]>>} */
export function maskSpans(cols, rows, shape) {
    return maskTable(cols, rows, shape).spans;
}
