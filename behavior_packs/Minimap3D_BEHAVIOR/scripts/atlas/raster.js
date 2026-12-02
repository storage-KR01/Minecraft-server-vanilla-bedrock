// A chunk raster is the map's unit of work: 16x16 columns of packed 12-bit
// colour plus one height code per column, kept in memory while in use and
// persisted as characters. Height is stored scaled by two so the single character covers the
// whole build range; code 0 means "not scanned yet".
//
// Minimap 3D & Compass adds what the 3D view needs to each column: `walls`, the packed colour of the block under the top (the face the angled
// shows: dirt under grass, stone under snow, the bricks under a roof; 0 = not read, the view then derives it from the top), and `fine`,
// 1 when the top lies one block under the height its code says (the code holds two blocks), so a one-block step stands up as one block.
// A column is one cell of 8 characters: 3 hex colour, 1 height, 3 hex wall, 1 digit of the `fine` bits. A stored chunk (SCHEMA 'P',
// since 0.8.5) holds each of its distinct cells once, then every pixel as the index of its cell: about 270 characters a chunk instead of
// the 2,049 of the 'D' chunks (WIDE_SCHEMA: one cell a pixel), which are still read, as are the 4-character chunks of the first builds
// (LEGACY_SCHEMA, without walls), so a world keeps the land it explored before. store.js rewrites the older ones in the background.
//
// SCHEMA 'P', exactly (anything else reads as undefined):
//   chunk   = "P" count cell{n} index{ceil(PIXELS * b / 6)}
//   count   = digit digit                 n = 64 * first + second, 1 <= n <= PIXELS (256)
//   cell    = hex{3} height hex{3} fine   colour, height code (U+0000..U+00FF), wall, fine bits ("0".."7"); hex is 0-9 a-f
//   index   = digit                       six bits each, the PIXELS indices of b bits (b = 0 for n = 1, else ceil(log2 n)) one after the
//                                         other in pixel order, most significant bit first, the last digit padded with zero bits
//   digit   = 0-9 A-Z a-z - _             the values 0..63 in that order
// It is canonical: the n cells are distinct and numbered in the order of their first pixel, every one is used, so a text decode accepts
// is the one encode writes for its raster. Length: 3 + 8 n + ceil(256 b / 6), from 11 (one cell) to 2,393 (256 cells).
export const CHUNK = 16;
export const PIXELS = CHUNK * CHUNK;
// A schema character leads every stored chunk. decode reads the schemas below and nothing else: a chunk of any other (an older
// sampler's, such as 4 or 6) is scanned again instead of being read wrong. A new SCHEMA keeps reading the earlier ones (as P reads D).
// 5: the first builds' chunks (still read, without walls). D: chunks with walls and exact heights, a cell a pixel (still read).
// P: the same cells, each once (written since 0.8.5). Taken by other saved values: R and S (region-store.js), H (recolour-memory.js).
export const SCHEMA = 'P';
export const WIDE_SCHEMA = 'D';
export const LEGACY_SCHEMA = '5';
export const WIDE_LENGTH = PIXELS * 8 + 1;
export const LEGACY_ENCODED_LENGTH = PIXELS * 4 + 1;
/** The characters of a cell. */
export const CELL_CHARS = 8;
const SCHEMA_CODE = SCHEMA.charCodeAt(0);
/** The 64 digits of the count and the indices, in the order of their values. */
const DIGITS = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz-_';
/** The bits of an index of a chunk of `cells` distinct cells: 0 for one, else ceil(log2 cells). @param {number} cells @returns {number} */
export function indexBits(cells) {
    let bits = 0;
    while ((1 << bits) < cells) bits++;
    return bits;
}
/** The length of a SCHEMA chunk of `cells` distinct cells. @param {number} cells @returns {number} */
export function encodedLength(cells) { return 3 + cells * CELL_CHARS + Math.ceil(PIXELS * indexBits(cells) / 6); }
/** The longest SCHEMA chunk (every pixel a cell of its own): 2,393 characters. */
export const MAX_ENCODED_LENGTH = encodedLength(PIXELS);
const HEIGHT_OFFSET = 64;
const HEIGHT_STEP = 2;
/** The 4096 three-digit hex codes, built by the first encode (not at import: the load spike, 2026-10-15).
 *  @type {string[]|undefined} */
let HEX;
/** @returns {string[]} */
function hexCodes() {
    if (!HEX) {
        HEX = new Array(4096);
        for (let value = 0; value < 4096; value++) HEX[value] = value.toString(16).padStart(3, '0');
    }
    return HEX;
}
/** The value of each character code under 128 as a lowercase hex digit (`hex`, what SCHEMA allows), as a hex digit of either case
 *  (`anyHex`, what parseInt reads in a 'D' chunk) and as a digit of DIGITS (`digit`), -1 for any other; built by the first decode.
 *  @type {{hex:Int8Array, anyHex:Int8Array, digit:Int8Array}|undefined} */
let VALUES;
function values() {
    if (!VALUES) {
        const hex = new Int8Array(128).fill(-1), anyHex = new Int8Array(128).fill(-1), digit = new Int8Array(128).fill(-1);
        for (let value = 0; value < 16; value++) {
            hex['0123456789abcdef'.charCodeAt(value)] = value;
            anyHex['0123456789abcdef'.charCodeAt(value)] = value;
            anyHex['0123456789ABCDEF'.charCodeAt(value)] = value;
        }
        for (let value = 0; value < 64; value++) digit[DIGITS.charCodeAt(value)] = value;
        VALUES = { hex, anyHex, digit };
    }
    return VALUES;
}
/** @param {number|undefined} y @returns {number} 0..255 (0 = unknown) */
export function heightCode(y) {
    if (typeof y !== 'number') return 0;
    return Math.max(1, Math.min(255, Math.round((y + HEIGHT_OFFSET) / HEIGHT_STEP)));
}
/** @param {number} code @returns {number|undefined} */
export function heightOf(code) {
    return code === 0 ? undefined : code * HEIGHT_STEP - HEIGHT_OFFSET;
}
/** @typedef {{colors: Uint16Array, heights: Uint8Array, walls?: Uint16Array, fine?: Uint8Array, blocks?: number}} Raster
 *  `blocks`: every square of this many blocks holds one value (a region summary), which reduce reads once
 *  `walls` and `fine` (Minimap 3D & Compass) are missing on the averaged rasters of wider zooms (reduce) and on the composites built from them. */
/** @returns {Raster & {walls: Uint16Array, fine: Uint8Array}} */
export function createRaster() {
    return { colors: new Uint16Array(PIXELS), heights: new Uint8Array(PIXELS), walls: new Uint16Array(PIXELS), fine: new Uint8Array(PIXELS) };
}
/** Whether a top at block `y` lies one block under the height its code says (heightOf). @param {number|undefined} y @returns {0|1} */
export function fineOf(y) {
    if (typeof y !== 'number') return 0;
    const code = heightCode(y);
    return code > 1 && code < 255 && (heightOf(code) ?? 0) - Math.floor(y) === 1 ? 1 : 0;
}
/** The bits of `fine`: the one-block correction of the height, whether the top is a tree's crown (leaves: the 3D view draws a canopy
 *  with its shade under it, not a pillar of leaves down to the ground), and whether it is water (the 3D view draws one smooth surface:
 *  the colour of each water column mixes its floor by depth, which drew as blotches, 2026-11-14). The digit holds all three. */
export const FINE_STEP = 1;
export const FINE_CANOPY = 2;
export const FINE_WATER = 4;
/** @param {Raster} raster @param {number} index @param {number} packed @param {number|undefined} y @param {number} [wall] the colour of the
 *  block under the top (0: not read) @param {boolean} [canopy] the top is leaves @param {boolean} [water] the top is water */
export function setPixel(raster, index, packed, y, wall = 0, canopy = false, water = false) {
    raster.colors[index] = packed & 0xfff;
    raster.heights[index] = heightCode(y);
    if (raster.walls) raster.walls[index] = wall & 0xfff;
    if (raster.fine) raster.fine[index] = fineOf(y) | (canopy ? FINE_CANOPY : 0) | (water ? FINE_WATER : 0);
}
/** An own copy of every cell of a raster, faces and bits included (a producer may reuse its scratch raster).
 *  @param {Raster} raster @returns {Raster} */
export function copyRaster(raster) {
    return { colors: raster.colors.slice(), heights: raster.heights.slice(), walls: raster.walls?.slice(), fine: raster.fine?.slice() };
}
/** Whether two rasters draw the same: colours, heights, faces and bits (a missing array reads as zeros).
 *  @param {Raster|undefined} a @param {Raster} b @returns {boolean} */
export function sameCells(a, b) {
    if (a === b) return true;
    if (!a) return false;
    const aw = a.walls, bw = b.walls, af = a.fine, bf = b.fine;
    for (let i = 0; i < PIXELS; i++) {
        if (a.colors[i] !== b.colors[i] || a.heights[i] !== b.heights[i]) return false;
        if ((aw ? aw[i] : 0) !== (bw ? bw[i] : 0) || (af ? af[i] : 0) !== (bf ? bf[i] : 0)) return false;
    }
    return true;
}
/** The SCHEMA text of a chunk (the grammar above): the cells as the 'D' chunks wrote them (colour and wall to 12 bits, the fine bits
 *  to 3; a missing `walls` or `fine` reads as zeros). @param {Raster} raster @returns {string} */
export function encode(raster) {
    const hex = hexCodes();
    const colors = raster.colors, heights = raster.heights, walls = raster.walls, fine = raster.fine;
    /** Each distinct cell's number, keyed by its fields packed into one number (12 + 8 + 12 + 3 bits: exact in a double). */
    const numbers = new Map(), cells = [], index = new Uint8Array(PIXELS);
    for (let p = 0; p < PIXELS; p++) {
        const colour = colors[p] & 0xfff, height = heights[p] & 0xff, wall = walls ? walls[p] & 0xfff : 0, bits = fine ? fine[p] & 7 : 0;
        const key = ((colour * 256 + height) * 4096 + wall) * 8 + bits;
        let number = numbers.get(key);
        if (number === undefined) {
            number = cells.length;
            numbers.set(key, number);
            cells.push(hex[colour] + String.fromCharCode(height) + hex[wall] + bits);
        }
        index[p] = number;
    }
    const n = cells.length, width = indexBits(n);
    const head = SCHEMA + DIGITS[n >> 6] + DIGITS[n & 63] + cells.join('');
    if (width === 0) return head;
    const digits = new Array(Math.ceil(PIXELS * width / 6));
    let acc = 0, have = 0, at = 0;
    for (let p = 0; p < PIXELS; p++) {
        acc = (acc << width) | index[p];
        have += width;
        while (have >= 6) { have -= 6; digits[at++] = DIGITS[(acc >> have) & 63]; }
        acc &= (1 << have) - 1;
    }
    if (have > 0) digits[at] = DIGITS[(acc << (6 - have)) & 63];
    return head + digits.join('');
}
/** Three lowercase hex digits from `at`, or -1. @param {string} text @param {number} at @param {Int8Array} hex @returns {number} */
function hex3(text, at, hex) {
    const a = text.charCodeAt(at), b = text.charCodeAt(at + 1), c = text.charCodeAt(at + 2);
    if (a > 127 || b > 127 || c > 127) return -1;
    const x = hex[a], y = hex[b], z = hex[c];
    return (x | y | z) < 0 ? -1 : (x << 8) | (y << 4) | z;
}
/** A SCHEMA chunk, strictly (the grammar above): undefined for any text encode would not write. @param {string} text @returns {Raster|undefined} */
function decodeCells(text) {
    const { hex, digit } = values(), length = text.length;
    if (length < 3) return undefined;
    const first = text.charCodeAt(1), second = text.charCodeAt(2);
    if (first > 127 || second > 127 || digit[first] < 0 || digit[second] < 0) return undefined;
    const n = digit[first] * 64 + digit[second];
    if (n < 1 || n > PIXELS || length !== encodedLength(n)) return undefined;
    const colour = new Uint16Array(n), height = new Uint8Array(n), wall = new Uint16Array(n), bits = new Uint8Array(n);
    /** @type {Set<number>} */ const distinct = new Set();
    for (let k = 0, at = 3; k < n; k++, at += CELL_CHARS) {
        const c = hex3(text, at, hex), h = text.charCodeAt(at + 3), w = hex3(text, at + 4, hex), f = text.charCodeAt(at + 7) - 48;
        if (c < 0 || h > 255 || w < 0 || !(f >= 0 && f <= 7)) return undefined;
        const key = ((c * 256 + h) * 4096 + w) * 8 + f;
        if (distinct.has(key)) return undefined;
        distinct.add(key);
        colour[k] = c; height[k] = h; wall[k] = w; bits[k] = f;
    }
    const raster = createRaster(), colors = raster.colors, heights = raster.heights, walls = raster.walls, fine = raster.fine;
    const width = indexBits(n), mask = (1 << width) - 1;
    let at = 3 + n * CELL_CHARS, acc = 0, have = 0, used = 0;
    for (let p = 0; p < PIXELS; p++) {
        let k = 0;
        if (width > 0) {
            while (have < width) {
                const code = text.charCodeAt(at++), value = code > 127 ? -1 : digit[code];
                if (value < 0) return undefined;
                acc = (acc << 6) | value;
                have += 6;
            }
            have -= width;
            k = (acc >> have) & mask;
            acc &= (1 << have) - 1;
        }
        // Numbered in the order of their first pixel: a cell first used here is the next number.
        if (k >= n || k > used) return undefined;
        if (k === used) used++;
        colors[p] = colour[k]; heights[p] = height[k]; walls[p] = wall[k]; fine[p] = bits[k];
    }
    // Every cell used, every digit read, and the padding bits zero.
    return used === n && at === length && acc === 0 ? raster : undefined;
}
/** Reads a chunk: SCHEMA, the 'D' chunks (WIDE_SCHEMA), or one of the first builds (LEGACY_SCHEMA: no walls, heights in two-block steps).
 *  @param {string|undefined} text @returns {Raster|undefined} */
export function decode(text) {
    if (typeof text !== 'string') return undefined;
    if (text.charCodeAt(0) === SCHEMA_CODE) return decodeCells(text);
    return decodeWide(text);
}
/** A 'D' or '5' chunk, read exactly as the builds before 0.8.5 read it: at once when every colour and wall is three hex digits (of either
 *  case: parseInt reads those as their value), else by that earlier code itself (it reads a field as parseInt does, a partial one too).
 *  About 4 times faster for the chunks the encoders wrote (2026-11-22, the world's 17,171: 13.4 -> 3.6 us in Node).
 *  @param {string} text @returns {Raster|undefined} */
function decodeWide(text) {
    const legacy = text.length === LEGACY_ENCODED_LENGTH && text[0] === LEGACY_SCHEMA;
    if (!legacy && (text.length !== WIDE_LENGTH || text[0] !== WIDE_SCHEMA)) return undefined;
    return decodeWideHex(text, legacy) ?? decodeWideAsBefore(text, legacy);
}
/** decodeWide for a text whose colour and wall fields are all three hex digits; undefined at the first that is not.
 *  @param {string} text @param {boolean} legacy @returns {Raster|undefined} */
function decodeWideHex(text, legacy) {
    const { anyHex } = values(), width = legacy ? 4 : 8;
    const raster = createRaster(), colors = raster.colors, heights = raster.heights, walls = raster.walls, fine = raster.fine;
    for (let index = 0, at = 1; index < PIXELS; index++, at += width) {
        const packed = hex3(text, at, anyHex);
        if (packed < 0) return undefined;
        colors[index] = packed;
        heights[index] = text.charCodeAt(at + 3) & 0xff;
        if (legacy) continue;
        const wall = hex3(text, at + 4, anyHex);
        if (wall < 0) return undefined;
        walls[index] = wall;
        const bits = text.charCodeAt(at + 7) - 48;
        fine[index] = bits >= 0 && bits <= 7 ? bits : 0;
    }
    return raster;
}
/** The builds' own reading of a 'D' or '5' chunk, kept as it was. @param {string} text @param {boolean} legacy @returns {Raster|undefined} */
function decodeWideAsBefore(text, legacy) {
    const body = text.slice(1), width = legacy ? 4 : 8;
    const raster = createRaster();
    for (let index = 0; index < PIXELS; index++) {
        const base = index * width;
        const packed = parseInt(body.slice(base, base + 3), 16);
        if (Number.isNaN(packed)) return undefined;
        raster.colors[index] = packed & 0xfff;
        raster.heights[index] = body.charCodeAt(base + 3) & 0xff;
        if (legacy) continue;
        const wall = parseInt(body.slice(base + 4, base + 7), 16);
        if (Number.isNaN(wall)) return undefined;
        raster.walls[index] = wall & 0xfff;
        const bits = body.charCodeAt(base + 7) - 48;
        // 0..3 in the chunks saved before the water bit, 0..7 since: the same digit, so both read.
        raster.fine[index] = bits >= 0 && bits <= 7 ? bits : 0;
    }
    return raster;
}
/** @param {number} localX in 0..15 @param {number} localZ in 0..15 @returns {number} */
export function indexOf(localX, localZ) {
    return localZ * CHUNK + localX;
}
// Rendering at more than one block per cell averages the covered block instead
// of sampling one column: nearest sampling aliases terraces and water edges
// into stripes. Any factor from 1 to CHUNK is cached per raster object, so a
// rescan (a new object) refreshes it and an unchanged chunk is reduced once.
/** @type {WeakMap<Raster, Map<number, Raster>>} */
const REDUCED_CACHE = new WeakMap();
/** @param {Raster} raster @param {number} factor 1..CHUNK @returns {Raster} */
export function reduce(raster, factor) {
    const size = Math.max(1, Math.min(CHUNK, Math.floor(factor)));
    if (size === 1) return raster;
    let reductions = REDUCED_CACHE.get(raster);
    if (reductions === undefined) {
        reductions = new Map();
        REDUCED_CACHE.set(raster, reductions);
    }
    const cached = reductions.get(size);
    if (cached !== undefined) return cached;
    const side = Math.floor(CHUNK / size);
    const colors = new Uint16Array(side * side);
    const heights = new Uint8Array(side * side);
    // Minimap 3D & Compass: the 3D view of a wider zoom keeps a face and the canopy mark per cell (raster.js walls, fine): the face of the cell's
    // highest block (the one that stands out), and the canopy when most of its blocks are leaves (else a crown averaged into the ground
    // stood as a pillar of leaves).
    const sourceWalls = raster.walls, sourceFine = raster.fine;
    const walls = sourceWalls ? new Uint16Array(side * side) : undefined;
    const fine = sourceFine ? new Uint8Array(side * side) : undefined;
    // A raster of uniform blocks (a region summary, region-store.js: 4 x 4 blocks a cell) is read one block of each: the average of the
    // copies is the block's own value, and a zoomed-out view reads hundreds of them.
    const step = raster.blocks !== undefined && size >= raster.blocks && size % raster.blocks === 0 ? raster.blocks : 1;
    const samples = (size / step) * (size / step);
    for (let z = 0; z < side; z++) {
        for (let x = 0; x < side; x++) {
            // The heights and the face of the cell's tallest column, kept apart for the crowns and the ground: the cell stands at the
            // height of what most of it is. A crown or two averaged into ground raised the cell half way, and its face (the log or dirt
            // under the crown) showed as brown specks all over a wood once the crowns stood low (live map, 2026-11-15).
            let red = 0, green = 0, blue = 0, count = 0, leaves = 0, wet = 0;
            let groundHeight = 0, crownHeight = 0, groundTop = -1, crownTop = -1, groundFace = 0, crownFace = 0;
            for (let dz = 0; dz < size; dz += step) {
                for (let dx = 0; dx < size; dx += step) {
                    const index = indexOf(x * size + dx, z * size + dz);
                    const code = raster.heights[index];
                    const packed = raster.colors[index];
                    // A column not scanned (code 0) or whose ray found nothing (colour 0, at the unknown height of the scan) is left
                    // out: averaged in, it stood as a tower at the build limit and darkened the cell.
                    if (code === 0 || packed === 0) continue;
                    red += (packed >> 8) & 15;
                    green += (packed >> 4) & 15;
                    blue += packed & 15;
                    count++;
                    const crown = sourceFine !== undefined && (sourceFine[index] & FINE_CANOPY) !== 0;
                    if (sourceFine && (sourceFine[index] & FINE_WATER) !== 0) wet++;
                    if (crown) {
                        leaves++; crownHeight += code;
                        if (sourceWalls && code > crownTop) { crownTop = code; crownFace = sourceWalls[index]; }
                    } else {
                        groundHeight += code;
                        if (sourceWalls && code > groundTop) { groundTop = code; groundFace = sourceWalls[index]; }
                    }
                }
            }
            const target = z * side + x;
            // A cell is known when most of its columns are.
            if (count * 2 < samples) continue;
            colors[target] = (((Math.round(red / count) << 8) | (Math.round(green / count) << 4) | Math.round(blue / count)) & 0xfff);
            const crowned = leaves * 2 > count;
            heights[target] = Math.round(crowned ? crownHeight / leaves : groundHeight / (count - leaves));
            if (walls) walls[target] = crowned ? crownFace : groundFace;
            if (fine && leaves * 2 > count) fine[target] = FINE_CANOPY;
            if (fine && wet * 2 > count) fine[target] |= FINE_WATER;
        }
    }
    const result = walls || fine ? { colors, heights, walls, fine } : { colors, heights };
    reductions.set(size, result);
    return result;
}
