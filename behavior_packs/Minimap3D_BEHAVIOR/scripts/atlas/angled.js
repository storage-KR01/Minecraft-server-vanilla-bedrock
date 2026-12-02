// The 3D view: the map drawn at an angle, hills standing up from it. An orthographic camera faces north, tilted CAMERA_ELEVATION
// degrees: a column keeps the cell a map seen from straight above gives it, its top rises ANGLED_TILT rows for every block it stands
// above the reference (the column under the player), and the part of it that stands above the column in front of it shows as its south
// face. Every face is one flat colour (the average of its block); what gives it depth is the light (angled-light.js): a warm
// sun from the west-south-west casting long, cool shadows to the east-north-east, a sky term darker in creases, a dark outline wherever a
// nearer surface stands in front of lower ground, a mild grade, and clouds over unexplored land. This module is the geometry: which
// column each cell shows, as what, in which shadow and how near the camera; angled-job.js turns a store's chunks into a finished view.
//
// The projection is a per-column painter that walks from the nearest source row (south) to the farthest (north) and only ever draws above
// what it already drew, so every screen cell is painted once. Pure: no game imports, so tools/angled-preview.mjs draws the very same
// picture outside the game.
import { SUN_ELEVATION } from './angled-light.js';

/** The camera's angle under the horizon. A block's top shows sin(elevation) tall and a block of wall cos(elevation); the map keeps a
 *  top one row tall, so a block of height is cot(elevation) rows: ANGLED_TILT. */
export const CAMERA_ELEVATION = 48;
const CAMERA_RADIANS = CAMERA_ELEVATION * Math.PI / 180;
/** Screen rows per block of height (0.90 at 48°). */
export const ANGLED_TILT = 1 / Math.tan(CAMERA_RADIANS);
/** How much nearer the camera a surface stands for a block up, and for a block south on flat ground. */
const UP = Math.sin(CAMERA_RADIANS), SOUTH_STEP = Math.cos(CAMERA_RADIANS);
/** How the relief keeps standing up when a cell spans more blocks: up to two blocks a cell a block of height lifts a column
 *  ANGLED_TILT / scale^RELIEF_FALLOFF rows (the true scale, 0.9 / scale, read as flat land); wider out it falls off faster,
 *  WIDE_RELIEF_FALLOFF, so a zoomed-out map keeps its hills without turning every mountain into a tower (at 16 blocks a cell a 60-block
 *  mountain stood 27 rows over cells 16 blocks wide, 2026-11-15). The minimap, the book's map and the live map share it. */
export const RELIEF_FALLOFF = 0.25;
export const WIDE_RELIEF_FALLOFF = 0.8;
/** Screen rows per block of height at `scale` blocks a cell (0.90, 0.76, 0.43, 0.25, 0.14 at 1, 2, 4, 8, 16). @param {number} scale
 *  @returns {number} */
export function reliefTilt(scale) {
    const wide = Math.max(1, scale), near = Math.min(wide, 2);
    return ANGLED_TILT / Math.pow(near, RELIEF_FALLOFF) / Math.pow(wide / near, WIDE_RELIEF_FALLOFF);
}
/** Blocks per height code (raster.js stores the height scaled by two). */
export const HEIGHT_CODE_BLOCKS = 2;
/** Source rows read north of the view: terrain this many rows past the top edge can drop into it when it lies lower than the
 *  reference (20 rows cover ground 22 blocks below it at the default tilt, more at the minimap's). Every source row is work on every
 *  paint; too few left the top rows of the view to the clouds over land that was loaded. */
export const MARGIN_NORTH = 20;
/** Source rows read south of the view: terrain past the bottom edge rises into it when it stands higher than the reference
 *  (24 rows cover a hill or a tower 28 blocks above the player). */
export const MARGIN_SOUTH = 24;
/** Wall rows under a top that keep the top's own colour (the fringe of grass, the eave of a roof); the rows under it show the wall's own
 *  block (raster.js walls), or a colour derived from the top where it was not read. */
export const LIP_ROWS = 1;
/** Every other row of a wall is this much darker, so a tall face reads as courses of blocks at one cell a block. */
export const COURSE_LIGHT = 0.95;
/** Ambient occlusion: a top at the foot of a wall (its column north of it AO_BLOCKS or more higher) and the lowest row of a wall; a top
 *  with higher neighbours loses SKY_OCCLUSION of its ambient for each. */
export const AO_BLOCKS = 2;
export const AO_LIGHT = 0.74;
export const SKY_OCCLUSION = 0.08;
/** A cell next to one that stands more than OUTLINE_NEAR blocks nearer the camera is outlined (angled-light.js darkens it): a dark line
 *  along every roof, wall top and cliff edge. */
export const OUTLINE_NEAR = 1.75;
/** From this many blocks a cell the view is of averaged ground: it stands by its ground, its tops are lit by their slope and nothing is
 *  outlined. */
export const WIDE_SCALE = 4;
/** The sun's shadow: a column throws it to the east-north-east, one step (2 blocks east, 1 north) for every SHADOW_RISE blocks it stands
 *  above the ground there (the sun's elevation over a step of √5 blocks). */
export const SHADOW_RISE = Math.sqrt(5) * Math.tan(SUN_ELEVATION * Math.PI / 180);

/** What a screen cell shows. */
export const NOTHING = 0;
export const TOP = 1;
export const LIP = 2;
export const WALL = 3;
export const UNKNOWN = 4;
/** The shade under a canopy (see CANOPY_BLOCKS): drawn as the leaves' colour in deep shadow. */
export const UNDER = 5;

/** The source rows read past the view's top and bottom edges. A caller with rows of its own beyond what it shows (the live map's tiles:
 *  terrain standing far above the reference must reach into the tile north of it) asks for more. */
/** @typedef {{north:number, south:number}} Margins */
/** @type {Readonly<Margins>} */
export const DEFAULT_MARGINS = Object.freeze({ north: MARGIN_NORTH, south: MARGIN_SOUTH });
/** The source grid a view needs: its own rows plus the margins. @param {number} rows @param {Margins} [margins] */
export function sourceRows(rows, margins = DEFAULT_MARGINS) {
    return rows + margins.north + margins.south;
}

/** @param {number} cols @param {number} rows */
export function createProjection(cols, rows) {
    const size = cols * rows;
    return {
        cols, rows,
        /** NOTHING, TOP, LIP, WALL or UNKNOWN. */
        kind: new Uint8Array(size),
        /** The source cell (row * cols + col of the source grid) a screen cell shows, -1 for none. */
        from: new Int32Array(size),
        /** The cell's own light before the sun: occlusion and courses (1 = open ground). */
        light: new Float32Array(size),
        /** 1 when the cell lies in the shadow of a column to the west-south-west. */
        shadow: new Uint8Array(size),
        /** How near the camera the cell's surface stands (blocks along the view): the outline compares neighbours. */
        near: new Float32Array(size),
        /** How much nearer the next row south of flat ground stands (it grows with the blocks a cell spans). */
        flatStep: SOUTH_STEP,
        /** How much nearer a neighbour must stand to outline a cell (OUTLINE_NEAR, more at a wider zoom). */
        outlineNear: OUTLINE_NEAR,
    };
}
/** Clears a view before its columns are projected. @param {ReturnType<typeof createProjection>} out */
export function resetProjection(out) {
    out.kind.fill(NOTHING);
    out.from.fill(-1);
    out.light.fill(1);
    out.shadow.fill(0);
    out.near.fill(-Infinity);
}

/** The colour of a south face derived from its top (no wall read): grass and leaves show the dirt and the wood under them, everything
 *  else its own colour. Packed 12-bit in, out. @param {number} packed @returns {number} */
export function wallTone(packed) {
    const r = (packed >> 8) & 15, g = (packed >> 4) & 15, b = packed & 15;
    if (g > r + 1 && g > b + 1) {
        // Halfway to the dirt of a grass block's side (r 9, g 6, b 4).
        return (Math.round((r + 9) / 2) << 8) | (Math.round((g + 6) / 2) << 4) | Math.round((b + 4) / 2);
    }
    return packed & 0xfff;
}
/** The colour of a south face: the block read under the top when there is one (`wall`, raster.js), else derived from the top.
 *  @param {number} packed @param {number} [wall] @returns {number} */
export function faceColor(packed, wall) {
    return wall ? wall & 0xfff : wallTone(packed);
}

/** The height of every source cell in blocks (raster codes are two blocks; `fine` says the top lies one block lower; unknown: NaN), read
 *  once: the passes ask for each cell's height up to six times (its own, its four neighbours for the occlusion, the sun's horizon, the
 *  colour), and a typed array read is far cheaper in the game's interpreter than a call.
 *  @param {{cols:number, rows:number, heights:ArrayLike<number>, packed:ArrayLike<number>, fine?:ArrayLike<number>}} source
 *  @param {Float32Array} [out] reused when it is large enough @param {number} [rowStart] @param {number} [rowEnd] only these rows (the
 *  3D job fills them as it collects them) @returns {Float32Array} */
export function blockHeights(source, out, rowStart = 0, rowEnd = source.rows - 1) {
    const size = source.cols * source.rows;
    const blocks = out !== undefined && out.length >= size ? out : new Float32Array(size);
    const { heights, packed, fine } = source;
    for (let i = rowStart * source.cols, end = (rowEnd + 1) * source.cols; i < end; i++) {
        const code = heights[i];
        blocks[i] = code > 0 && packed[i] >= 0 ? code * HEIGHT_CODE_BLOCKS - (fine ? fine[i] & 1 : 0) : NaN;
    }
    return blocks;
}

/** The cells around a water cell its colour is averaged over (each side): the colour of a water column mixes its floor by depth, with a
 *  checkerboard between the bands of depth, and drew as blotches of light and dark blue (2026-11-14); averaged over 5 x 5 water cells the
 *  surface reads as one sheet of water, still lighter over the shallows. */
export const WATER_BLUR = 2;
/** Whether a cell is water: marked by the scanner (raster.js FINE_WATER, bit 4 of `fine`), or, in the chunks saved before the mark, a
 *  colour where blue clearly leads (water mixed with any floor keeps it; ice reads as water too, which is how a map shows it).
 *  @param {number} packed @param {number} fine @returns {boolean} */
export function isWaterCell(packed, fine) {
    if ((fine & 4) !== 0) return true;
    const r = (packed >> 8) & 15, g = (packed >> 4) & 15, b = packed & 15;
    return b >= r + 3 && b >= g + 1;
}
/** The thresholds of the water's ordered dither, by the parity of a cell's row and column: half a level up on two cells of four. */
const WATER_DITHER = Object.freeze([0.25, 0.75, 0.75, 0.25]);
/** The smoothing of a source grid's water, in steps a caller can spread over ticks: the average colour of the water cells within
 *  WATER_BLUR of each (a box, in two passes of running sums: a few operations a cell whatever the radius). `rows` makes the pass along
 *  bands of rows (each needs only its own rows: the 3D job runs it as it collects them), `columns` the pass down bands of columns, once
 *  every row is done (the job runs it with the projection's bands: the projection reads heights, not colours). Land is untouched, and so
 *  is water's height. Nothing is allocated until a band holds water. With `blocks` the pass along the rows also fills it (blockHeights) in
 *  the same loop over the cells: one walk of the grid instead of two.
 *  The average is written in levels of a 2 x 2 ordered dither anchored to the world's cells (`origin`: the world cell of the grid's
 *  first), as a map shows depth: the water's shades between two levels come out as a checker of both instead of one flat level, so the
 *  slope of the floor reads (the open sea was one flat blue, 2026-11-16).
 *  @param {{cols:number, rows:number, heights:ArrayLike<number>, packed:Int16Array|number[], fine?:ArrayLike<number>}} grid
 *  @param {number} [radius] @param {Float32Array} [blocks] @param {{x:number, z:number}} [origin] */
export function createWaterPass(grid, radius = WATER_BLUR, blocks, origin = { x: 0, z: 0 }) {
    const { cols, rows, heights, packed, fine } = grid;
    const size = cols * rows;
    /** @type {{wet:Uint8Array, red:Uint16Array, green:Uint16Array, blue:Uint16Array, count:Uint16Array}|undefined} */
    let sums;
    return {
        /** The pass along the rows [rowStart, rowEnd]: the sums of each window of 2 * radius + 1 cells, written at its middle.
         *  @param {number} rowStart @param {number} rowEnd */
        rows(rowStart, rowEnd) {
            for (let row = rowStart, base = rowStart * cols; row <= rowEnd; row++, base += cols) {
                let water = false;
                for (let i = base; i < base + cols; i++) {
                    // isWaterCell, in place: this runs for every cell of every picture.
                    const p = packed[i], code = heights[i];
                    if (!(code > 0) || p < 0) { if (blocks) blocks[i] = NaN; continue; }
                    if (blocks) blocks[i] = code * HEIGHT_CODE_BLOCKS - (fine !== undefined ? fine[i] & 1 : 0);
                    const r = (p >> 8) & 15, g = (p >> 4) & 15, b = p & 15;
                    if ((fine !== undefined && (fine[i] & 4) !== 0) || (b >= r + 3 && b >= g + 1)) {
                        sums ??= { wet: new Uint8Array(size), red: new Uint16Array(size), green: new Uint16Array(size), blue: new Uint16Array(size),
                            count: new Uint16Array(size) };
                        sums.wet[i] = 1;
                        water = true;
                    }
                }
                if (!water || sums === undefined) continue;
                const { wet, red, green, blue, count } = sums;
                let r = 0, g = 0, b = 0, n = 0;
                for (let col = 0; col < cols + radius; col++) {
                    if (col < cols && wet[base + col]) { const p = packed[base + col]; r += (p >> 8) & 15; g += (p >> 4) & 15; b += p & 15; n++; }
                    const gone = col - 2 * radius - 1;
                    if (gone >= 0 && wet[base + gone]) { const p = packed[base + gone]; r -= (p >> 8) & 15; g -= (p >> 4) & 15; b -= p & 15; n--; }
                    const at = col - radius;
                    if (at >= 0) { red[base + at] = r; green[base + at] = g; blue[base + at] = b; count[base + at] = n; }
                }
            }
        },
        /** The pass down the columns [colStart, colEnd), over the row sums of every row; only water cells take the result.
         *  @param {number} colStart @param {number} colEnd */
        columns(colStart, colEnd) {
            if (sums === undefined) return;
            const { wet, red, green, blue, count } = sums;
            for (let col = Math.max(0, colStart); col < Math.min(cols, colEnd); col++) {
                let r = 0, g = 0, b = 0, n = 0;
                for (let row = 0; row < rows + radius; row++) {
                    if (row < rows) { const i = row * cols + col; r += red[i]; g += green[i]; b += blue[i]; n += count[i]; }
                    const gone = row - 2 * radius - 1;
                    if (gone >= 0) { const i = gone * cols + col; r -= red[i]; g -= green[i]; b -= blue[i]; n -= count[i]; }
                    const at = row - radius;
                    if (at < 0) continue;
                    const i = at * cols + col;
                    if (!wet[i] || n === 0) continue;
                    const t = WATER_DITHER[(((origin.z + at) & 1) << 1) | ((origin.x + col) & 1)];
                    packed[i] = (Math.min(15, Math.floor(r / n + t)) << 8) | (Math.min(15, Math.floor(g / n + t)) << 4) | Math.min(15, Math.floor(b / n + t));
                }
            }
        },
    };
}
/** The whole smoothing at once (tests and tools). @param {Parameters<typeof createWaterPass>[0]} grid @param {number} [radius] */
export function smoothWater(grid, radius = WATER_BLUR) {
    const pass = createWaterPass(grid, radius);
    pass.rows(0, grid.rows - 1);
    pass.columns(0, grid.cols);
}
/** @typedef {{cols:number, rows:number, heights:ArrayLike<number>, packed:ArrayLike<number>, fine?:ArrayLike<number>, walls?:ArrayLike<number>,
 *  refCode:number, refFine?:number, tilt?:number, shadows?:boolean, horizon?:Float32Array, scale?:number, blocks?:Float32Array,
 *  marginNorth?:number}} AngledSource
 *  `rows` is the source height (sourceRows(view rows)); `heights` are raster height codes (0 or less: unknown), `fine` the one-block
 *  correction of each, `walls` the face read under each top (raster.js) and `packed` the colours (negative: unknown); `refCode`/`refFine`
 *  the height drawn at its own row (the ground under the player); `horizon` (sunHorizon) puts the tops in their shadows; `scale` is the
 *  blocks a cell spans (the book's wider zooms), which the outline needs to tell a step from the plain slope of the view; `blocks` is
 *  blockHeights of the grid (worked out when missing); `marginNorth` the source rows above the view (MARGIN_NORTH by default). */

/** A canopy (a top of leaves: the scanner marks it, raster.js FINE_CANOPY) shows CANOPY_BLOCKS of leafy face; under it, where a column of
 *  the height map would stand down to the ground, lies the canopy's shade (trunks and dark ground), not a pillar of leaves. */
export const CANOPY_BLOCKS = 3;
export const UNDER_CANOPY_LIGHT = 0.6;
/** Projects a whole source grid onto the view (the columns in one go: tests and the preview tool; the game steps projectColumns).
 *  @param {AngledSource} source @param {ReturnType<typeof createProjection>} out */
export function projectAngled(source, out) {
    resetProjection(out);
    const blocks = source.blocks ?? blockHeights(source);
    const full = { ...source, blocks: (source.scale ?? 1) >= WIDE_SCALE ? wideRelief(blocks, source.cols, source.rows) : blocks };
    const horizon = source.shadows === false ? undefined : new Float32Array(source.cols * source.rows);
    if (horizon) sunHorizon(full, horizon, 0, source.cols);
    projectColumns({ ...full, horizon }, out, 0, source.cols);
}
/** The sun's horizon over the source cells of the columns [colStart, colEnd), the columns west of them done: how far the land toward
 *  the sun (west-south-west: two columns west and one row south a step) stands over the cell's line to the sun. A top under its
 *  horizon is in a shadow. Each cell comes from one cell two columns west, so a caller projecting bands of columns from west to east
 *  fills the horizon of each band just before it.
 *  @param {AngledSource} source @param {Float32Array} horizon @param {number} colStart @param {number} colEnd */
export function sunHorizon(source, horizon, colStart, colEnd) {
    const { cols, rows } = source;
    const blocks = source.blocks ?? blockHeights(source);
    // A step is `scale` times as many blocks at a wider zoom, so the sun's line drops as much more over it (a shadow measured in cells
    // was sixteen times too long at 16 blocks a cell, and the zoomed-out map lay in shade).
    const rise = SHADOW_RISE * (source.scale ?? 1);
    for (let col = Math.max(0, colStart); col < Math.min(cols, colEnd); col++) {
        for (let src = 0, at = col; src < rows; src++, at += cols) {
            if (col < 2 || src + 1 >= rows) { horizon[at] = -Infinity; continue; }
            const toward = at + cols - 2;
            const height = blocks[toward], behind = horizon[toward];
            // NaN (unknown) never wins the comparison: it casts no shadow.
            horizon[at] = (height > behind ? height : behind) - rise;
        }
    }
}
/** The light a top keeps for each higher neighbour (the sky it cannot see). */
export const OPEN_SKY = 1 - SKY_OCCLUSION;
/** The sun as a unit vector (x east, y up, z south): from the west-south-west (two blocks west for one south), SUN_ELEVATION up. */
const SUN_RADIANS = SUN_ELEVATION * Math.PI / 180;
const SUN_X = -2 / Math.sqrt(5) * Math.cos(SUN_RADIANS), SUN_Y = Math.sin(SUN_RADIANS), SUN_Z = 1 / Math.sqrt(5) * Math.cos(SUN_RADIANS);
/** Slopes are steepened this much before they are lit, so gentle averaged ground still reads as relief zoomed out. */
export const SLOPE_RELIEF = 2;
/** The light a slope gives a top, against flat ground, is kept within these. */
export const SLOPE_DARKEST = 0.6, SLOPE_BRIGHTEST = 1.12;
/** The light of the top of source cell (col, src) zoomed out: the slope of its ground to the sun against flat ground (Lambert). The slope
 *  is a Sobel gradient over its eight neighbours (an unknown one counts as level with it), so one odd column (a spike of ice, a lone tree)
 *  does not speckle the land. @param {Float32Array} blocks @param {number} cols @param {number} rows @param {number} col @param {number} src
 *  @param {number} height the cell's own @param {number} scale blocks a cell @returns {number} */
export function slopeLight(blocks, cols, rows, col, src, height, scale) {
    const left = col > 0 ? -1 : 0, right = col + 1 < cols ? 1 : 0, up = src > 0 ? -cols : 0, down = src + 1 < rows ? cols : 0;
    const at = src * cols + col;
    let v;
    const nw = (v = blocks[at + up + left]) === v ? v : height, n = (v = blocks[at + up]) === v ? v : height, ne = (v = blocks[at + up + right]) === v ? v : height;
    const w = (v = blocks[at + left]) === v ? v : height, e = (v = blocks[at + right]) === v ? v : height;
    const sw = (v = blocks[at + down + left]) === v ? v : height, s = (v = blocks[at + down]) === v ? v : height, se = (v = blocks[at + down + right]) === v ? v : height;
    const k = SLOPE_RELIEF / (8 * scale);
    const dx = (ne + 2 * e + se - nw - 2 * w - sw) * k, dz = (sw + 2 * s + se - nw - 2 * n - ne) * k;
    const lambert = (SUN_Y - dx * SUN_X - dz * SUN_Z) / Math.sqrt(1 + dx * dx + dz * dz) / SUN_Y;
    return lambert < SLOPE_DARKEST ? SLOPE_DARKEST : lambert > SLOPE_BRIGHTEST ? SLOPE_BRIGHTEST : lambert;
}
/** One pass of the wide zooms' relief over the rows [rowStart, rowEnd]: `low` keeps the lowest known height of each cell's 3 x 3 cells,
 *  `mean` their average; an unknown cell stays unknown (NaN). From WIDE_SCALE blocks a cell the land stands on screen by its ground, not
 *  its crowns (wideRelief): a cell averages 16 blocks or more, a wood's crowns and the clearings between them differed by 10 to 20 blocks
 *  from cell to cell, and every step stood as a stripe of 4 to 8 rows in the colour of the crown (the user's video, 2026-11-15).
 *  @param {Float32Array} input @param {Float32Array} output @param {number} cols @param {number} rows @param {number} rowStart
 *  @param {number} rowEnd @param {'low'|'mean'} pass */
export function reliefPass(input, output, cols, rows, rowStart, rowEnd, pass) {
    const low = pass === 'low';
    for (let row = Math.max(0, rowStart); row <= Math.min(rows - 1, rowEnd); row++) {
        const r0 = row > 0 ? row - 1 : row, r1 = row + 1 < rows ? row + 1 : row;
        for (let col = 0, at = row * cols; col < cols; col++, at++) {
            const own = input[at];
            if (own !== own) { output[at] = NaN; continue; }
            const c0 = col > 0 ? col - 1 : col, c1 = col + 1 < cols ? col + 1 : col;
            let lowest = own, sum = 0, count = 0;
            for (let r = r0; r <= r1; r++) {
                for (let i = r * cols + c0, end = r * cols + c1; i <= end; i++) {
                    const v = input[i];
                    // NaN (unknown) fails both comparisons and is left out of the sum.
                    if (v !== v) continue;
                    if (v < lowest) lowest = v;
                    sum += v; count++;
                }
            }
            output[at] = low ? lowest : sum / count;
        }
    }
}
/** The relief of a wide zoom, whole (reliefPass twice: the lowest round each cell, then its average): a wide mountain keeps its shape,
 *  lowered by a cell of its slope; a wood, a lone spike or a tower drops to the ground round it, still in its own colour.
 *  @param {Float32Array} blocks @param {number} cols @param {number} rows @returns {Float32Array} */
export function wideRelief(blocks, cols, rows) {
    const lowered = new Float32Array(cols * rows), relief = new Float32Array(cols * rows);
    reliefPass(blocks, lowered, cols, rows, 0, rows - 1, 'low');
    reliefPass(lowered, relief, cols, rows, 0, rows - 1, 'mean');
    return relief;
}
/** How far a tree stands over the ground round it on a view that asks for it (GridOptions.crownBlocks: the live map), in blocks. */
export const CROWN_BLOCKS = 4;
/** The cells round a crown its ground is looked for in, each way. */
const CROWN_REACH = 2;
/** One pass of the crowns' cap over the rows [rowStart, rowEnd] (angled-job.js runs `across` over every row, then `down`): a crown
 *  (raster.js FINE_CANOPY, bit 2 of `fine`) stands at most `crown` blocks over the lowest top round it that is not a crown, within
 *  CROWN_REACH cells; a crown with no such ground round it (a dense wood) keeps its height. Its column of the height map reached down to
 *  the ground, so a spruce 20 blocks tall over a clearing stood as a bar of shade 18 rows long, and a wood read as dark stripes on the
 *  live map's large cells (the user's video, 2026-11-15). `across`: the lowest ground of each cell's row span (Infinity for none);
 *  `down`: the capped height of each cell, unknown (NaN) kept.
 *  @param {Float32Array} input `across`: the heights in blocks; `down`: the result of `across` @param {Float32Array} output
 *  @param {ArrayLike<number>} fine @param {number} cols @param {number} rows @param {number} rowStart @param {number} rowEnd
 *  @param {'across'|'down'} pass @param {Float32Array} [blocks] `down`: the heights @param {number} [crown] `down`: the blocks a crown may stand */
export function crownPass(input, output, fine, cols, rows, rowStart, rowEnd, pass, blocks, crown = CROWN_BLOCKS) {
    for (let row = Math.max(0, rowStart); row <= Math.min(rows - 1, rowEnd); row++) {
        for (let col = 0, at = row * cols; col < cols; col++, at++) {
            let lowest = Infinity;
            if (pass === 'across') {
                for (let c = Math.max(0, col - CROWN_REACH), i = row * cols + c; c <= Math.min(cols - 1, col + CROWN_REACH); c++, i++) {
                    const v = input[i];
                    if (v === v && (fine[i] & 2) === 0 && v < lowest) lowest = v;
                }
                output[at] = lowest;
                continue;
            }
            const own = /** @type {Float32Array} */ (blocks)[at];
            if (own !== own || (fine[at] & 2) === 0) { output[at] = own; continue; }
            for (let r = Math.max(0, row - CROWN_REACH), i = r * cols + col; r <= Math.min(rows - 1, row + CROWN_REACH); r++, i += cols) {
                if (input[i] < lowest) lowest = input[i];
            }
            output[at] = lowest === Infinity || own <= lowest + crown ? own : lowest + crown;
        }
    }
}
/** Projects the columns [colStart, colEnd) of a source grid onto a view reset before (resetProjection): a caller with little time a tick
 *  projects a band of columns each tick. Every height is read from `source.blocks` (blockHeights) and every screen cell is written in
 *  place: this loop is a third of a picture's time in the game's interpreter, where a call costs more than the work it wraps.
 *  @param {AngledSource} source @param {ReturnType<typeof createProjection>} out
 *  @param {number} colStart @param {number} colEnd */
export function projectColumns(source, out, colStart, colEnd) {
    const { cols } = source;
    const sourceRowCount = source.rows;
    const viewRows = out.rows;
    const tilt = source.tilt ?? ANGLED_TILT;
    const refBlocks = source.refCode * HEIGHT_CODE_BLOCKS - (source.refFine ?? 0);
    const marginNorth = source.marginNorth ?? MARGIN_NORTH;
    const horizon = source.horizon;
    const blocks = source.blocks ?? blockHeights(source);
    const fine = source.fine;
    const { kind, from, light, shadow, near } = out;
    // Nearness along the view (the camera faces north, tilted down): up and south are nearer; a cell south is `scale` blocks south.
    const scale = source.scale ?? 1;
    const SOUTH = SOUTH_STEP * scale;
    out.flatStep = SOUTH;
    // What counts as a wall, an occluding neighbour and an edge grows with the blocks a cell spans: at a wider zoom a cell's height is
    // an average, and steps of a block or two between cells are a slope, not walls (they drew every cell in occlusion and outline, and
    // the courses striped every face).
    const aoStep = AO_BLOCKS * scale, skyStep = scale, courses = scale === 1;
    // From WIDE_SCALE blocks a cell the land stands by its ground (wideRelief) and its tops are lit by their slope; the outline, which drew
    // a contour line round every step of a block or two between cells, is off.
    const wide = scale >= WIDE_SCALE;
    out.outlineNear = wide ? Infinity : OUTLINE_NEAR * Math.pow(scale, 0.75);
    const canopyRows = Math.max(1, Math.round(CANOPY_BLOCKS * tilt));
    for (let col = Math.max(0, colStart); col < Math.min(cols, colEnd); col++) {
        // The first screen row (from the top) this column has already covered: everything at or below it is nearer terrain.
        let covered = viewRows;
        for (let src = sourceRowCount - 1, index = src * cols + col; src >= 0 && covered > 0; src--, index -= cols) {
            const height = blocks[index];
            if (height !== height) {
                // Unknown (NaN): unexplored ground lies flat at the reference height under the clouds; it fills down to the nearer terrain.
                const row = src - marginNorth;
                if (row >= covered) continue;
                for (let r = row < 0 ? 0 : row, at = r * cols + col; r < covered; r++, at += cols) {
                    kind[at] = UNKNOWN; from[at] = index; light[at] = 1; shadow[at] = 0; near[at] = -Infinity;
                }
                covered = row < 0 ? 0 : row;
                continue;
            }
            const row = src - marginNorth - Math.round((height - refBlocks) * tilt);
            if (row >= covered) continue;
            const shaded = horizon !== undefined && horizon[index] > height ? 1 : 0;
            // The occlusion of a top: darker at the foot of a wall, and a little for every higher neighbour (the sky it cannot see).
            // Unknown neighbours are NaN: every comparison with them is false.
            if (row >= 0) {
                const north = src > 0 ? blocks[index - cols] - height : NaN;
                const south = src + 1 < sourceRowCount ? blocks[index + cols] - height : NaN;
                const west = col > 0 ? blocks[index - 1] - height : NaN;
                const east = col + 1 < cols ? blocks[index + 1] - height : NaN;
                let lit = north >= aoStep ? AO_LIGHT : 1;
                if (north >= skyStep) lit *= OPEN_SKY;
                if (south >= skyStep) lit *= OPEN_SKY;
                if (west >= skyStep) lit *= OPEN_SKY;
                if (east >= skyStep) lit *= OPEN_SKY;
                // Zoomed out, the tops read the slope of the ground to the sun (a shaded relief).
                if (wide) lit *= slopeLight(blocks, cols, sourceRowCount, col, src, height, scale);
                const at = row * cols + col;
                kind[at] = TOP; from[at] = index; light[at] = lit; shadow[at] = shaded; near[at] = height * UP + src * SOUTH;
            }
            // A flat or gently sloping top often fills the only visible row. No face can be drawn there.
            if (row === covered - 1) { covered = row < 0 ? 0 : row; continue; }
            const bottom = covered - 1;
            // Zoomed out a forest is a slope of green like any ground, not crowns over their shade.
            const leafy = !wide && fine !== undefined && (fine[index] & 2) !== 0;
            const faceNear = height * UP + (src + 0.5) * SOUTH;
            // At the edge of the explored land (the cell south of this one is unknown, and the unknown lies flat at the reference) a face
            // shows its lip and then the clouds: drawn down to the reference, the edge of a plateau over a valley stood as a wall of 30 to
            // 40 rows in its colour all along the edge (the user's video, 2026-11-15).
            const southKnown = src + 1 >= sourceRowCount || blocks[index + cols] === blocks[index + cols];
            const edgeRows = southKnown ? Infinity : leafy ? canopyRows : LIP_ROWS;
            for (let r = row + 1 < 0 ? 0 : row + 1, at = r * cols + col; r < covered; r++, at += cols) {
                const depth = r - row;
                if (depth > edgeRows) {
                    // Anchored by its own row (angled-job.js buildRows), as the unknown land round it.
                    kind[at] = UNKNOWN; from[at] = -1; light[at] = 1; shadow[at] = 0; near[at] = -Infinity;
                    continue;
                }
                from[at] = index;
                near[at] = faceNear - (depth / tilt) * UP;
                if (leafy) {
                    // The leaves' own face, lit by the sun like any face (in the shade of a crown it was always dark, and a forest read as
                    // black specks between the tops, 2026-11-14), then their shade down to the ground.
                    const face = depth <= canopyRows;
                    kind[at] = face ? LIP : UNDER; light[at] = face ? 1 : UNDER_CANOPY_LIGHT; shadow[at] = face ? shaded : 1;
                    continue;
                }
                // Zoomed out a face keeps its own colour and light as it has closer in (it took its top's colour from 4 blocks a cell, and
                // a zoom out turned every cliff from stone to grass, 2026-11-15); only the courses are left out. A crown's face is its leaves,
                // as closer in (the log under it speckled a wood brown).
                if (depth <= LIP_ROWS || (wide && fine !== undefined && (fine[index] & 2) !== 0)) { kind[at] = LIP; light[at] = 1; }
                else {
                    kind[at] = WALL;
                    light[at] = (courses && depth % 2 === 0 ? COURSE_LIGHT : 1) * (r === bottom && covered < viewRows ? AO_LIGHT : 1);
                }
                shadow[at] = shaded;
            }
            covered = row < 0 ? 0 : row;
        }
    }
}
/** Whether a cell is outlined: a neighbour (up, down, left, right) stands more than OUTLINE_NEAR nearer the camera than flat ground there
 *  would (the row under a cell of flat ground is always flatStep nearer: that is the slope of the view, not a step).
 *  @param {ReturnType<typeof createProjection>} out @param {number} row @param {number} col */
export function outlined(out, row, col) {
    const { cols, rows, near, flatStep } = out;
    const at = row * cols + col, self = near[at] + (out.outlineNear ?? OUTLINE_NEAR);
    if (self === -Infinity) return false;
    return (row > 0 && near[at - cols] + flatStep > self)
        || (row + 1 < rows && near[at + cols] - flatStep > self)
        || (col > 0 && near[at - 1] > self) || (col + 1 < cols && near[at + 1] > self);
}
