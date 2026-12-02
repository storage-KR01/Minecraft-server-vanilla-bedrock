// The minimap typeface: one character is one map pixel. The published sheets RP/font/glyph_E1..F0 hold the 4096 solid colours of the
// map's own palette (tools/gen-palette.mjs: colours generated from what the 3D renderer draws, plus exact entries for every colour drawn
// without light), one cell each, codepoint 0xE100 + palette index; glyph_F1 holds the marker icons (cells 0 to 11). The palette is in the
// order of an implicit k-d tree in OKLab (palette.generated.js), so the nearest colour of any input is found exactly with no table built:
// the 3D light (angled-light.js) asks for the nearest of its graded colour, and glyph() maps the RGB444 colours of the paths without
// light (clouds, fills, markers) on first use. The saved land keeps its RGB444 colours (level, pack): only the drawing changed.
import { PALETTE } from './palette.generated.js';
import { debugEvent, reportError } from './diag.js';

export const LEVELS = 16;
export const COLOR_BASE = 0xE100;
export const ICON_BASE = 0xF100;
/** The colours of the palette, one glyph each from COLOR_BASE. */
export const PALETTE_SIZE = 4096;
export const ICON = {
    unknown: 0, base: 1, death: 2, mark: 3, entity: 4,
    home: 5, chest: 6, star: 7, diamond: 8, heart: 9, empty: 10,
    // A retired viewer icon: its stroke is kept in glyph_F1 but never stamped
    // (the HUD draws the viewer marker itself). Cell 11 of glyph_F1.
    player: 11,
};
/** A channel (0..1, sRGB) to the nearest of the stored colours' sixteen levels: a plain rounding, the full range from black to white.
 *  @param {number} value 0..1 @returns {number} 0..15 */
export function level(value) {
    return Math.max(0, Math.min(LEVELS - 1, Math.round(value * (LEVELS - 1))));
}
/** A stored colour (RGB444, the raster's 12 bits). @param {number} red @param {number} green @param {number} blue @returns {number} */
export function pack(red, green, blue) {
    return (level(red) << 8) | (level(green) << 4) | level(blue);
}
/** @param {keyof typeof ICON} name @returns {string} */
export function iconGlyph(name) {
    return String.fromCharCode(ICON_BASE + ICON[name]);
}
/** A cell with nothing drawn (glyph_F1's empty cell): what shows through it is the UI under the map (the book's and the live map's sheet
 *  of clouds), and the minimap's mask round its corners. */
export const CLEAR_CELL = iconGlyph('empty');

// ---- Colour spaces: sRGB, linear light and OKLab (Björn Ottosson's), where a distance is a perceived difference. ----
/** @param {number} v 0..1 sRGB @returns {number} linear */
export const srgbToLinear = v => (v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4));
/** @param {number} v linear @returns {number} 0..1 sRGB */
export const linearToSrgb = v => (v <= 0.0031308 ? v * 12.92 : 1.055 * Math.pow(v, 1 / 2.4) - 0.055);
/** OKLab of a linear colour. @param {number} r @param {number} g @param {number} b @param {number[]|Float64Array} [out]
 *  @param {number} [at] where in `out` @returns {number[]|Float64Array} [L, a, b] */
export function oklabOfLinear(r, g, b, out = [0, 0, 0], at = 0) {
    const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
    const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
    const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
    out[at] = 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s;
    out[at + 1] = 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s;
    out[at + 2] = 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s;
    return out;
}
/** The linear value of each sRGB byte, made on first use. @type {Float64Array|undefined} */
let byteLinear;
/** @returns {Float64Array} */
function byteTable() {
    if (byteLinear) return byteLinear;
    byteLinear = new Float64Array(256);
    for (let v = 0; v < 256; v++) byteLinear[v] = srgbToLinear(v / 255);
    return byteLinear;
}
/** OKLab of an 8-bit sRGB colour: the coordinates the palette's entries are searched by, so a query of an entry's own colour (glyph's
 *  RGB444, a reserved colour) lands on it at distance 0. @param {number} r @param {number} g @param {number} b 0..255
 *  @param {number[]|Float64Array} [out] @param {number} [at] @returns {number[]|Float64Array} [L, a, b] */
export function oklabOfSrgb(r, g, b, out = [0, 0, 0], at = 0) {
    const table = byteLinear ?? byteTable();
    return oklabOfLinear(table[r], table[g], table[b], out, at);
}

// ---- The shipped palette (palette.generated.js PALETTE): five characters an entry in codepoint order, a base-38 number of 26 bits
// whose digits are the three runs '#' to '@', ']' to '`' and '{' to '~' (printable ASCII with no letters, so the data can never read as
// a word, and no quote or backslash): the entry's 8-bit sRGB (r << 18 | g << 10 | b << 2), what its cell is painted with, and the split
// axis of its node of the k-d tree (0 L, 1 a, 2 b).
/** The base of the shipped numbers. */
export const PALETTE_DIGITS = 38;
/** The characters of one entry. */
export const PALETTE_WIDTH = 5;
/** The 26-bit number of entry `index` of a shipped palette string. @param {string} text @param {number} index @returns {number} */
export function paletteEntry(text, index) {
    let value = 0;
    for (let k = index * PALETTE_WIDTH, end = k + PALETTE_WIDTH; k < end; k++) {
        const code = text.charCodeAt(k);
        // '#'..'@' are digits 0..29, ']'..'`' 30..33 and '{'..'~' 34..37: 35 off, 28 more past '@' and 26 more past '`', with no
        // branch ((64 - code) >> 31 is -1 past '@', 0 before it).
        value = value * PALETTE_DIGITS + code - 35 - (((64 - code) >> 31) & 28) - (((96 - code) >> 31) & 26);
    }
    return value;
}
/** A palette as a k-d tree: each node's OKLab (3 a node), its split axis, and whether it is decoded yet (the shipped palette decodes a
 *  node the first time a search visits it, so no search pays for the whole palette at once).
 *  @typedef {{lab: Float64Array, axes: Uint8Array, ready: Uint8Array, size: number}} PaletteTree */
/** Decodes node `index` of a palette string into a tree. @param {PaletteTree} tree @param {string} text @param {number} index */
export function decodeInto(tree, text, index) {
    const value = paletteEntry(text, index);
    tree.axes[index] = value & 3;
    oklabOfSrgb(value >> 18, (value >> 10) & 255, (value >> 2) & 255, tree.lab, index * 3);
    tree.ready[index] = 1;
}

/** The palette of the glyphs: allocated on the first search, each node decoded on its first visit. @type {PaletteTree|undefined} */
let shipped;
/** @returns {PaletteTree} */
function shippedTree() {
    if (shipped) return shipped;
    const size = PALETTE.length / PALETTE_WIDTH;
    shipped = { lab: new Float64Array(size * 3), axes: new Uint8Array(size), ready: new Uint8Array(size), size };
    return shipped;
}
/** The decoded coordinates of the palette, three numbers an entry in codepoint order (for tests and tools). @returns {Float64Array} */
export function paletteLab() {
    const tree = shippedTree();
    for (let index = 0; index < tree.size; index++) if (tree.ready[index] === 0) { decodeInto(tree, PALETTE, index); decoded++; }
    return tree.lab;
}
/** For diag.js: nodes decoded, searches (colour cache misses), RGB444 table fills, the first search's ms. */
let decoded = 0, searches = 0, fills = 0, firstMs = -1;
export const paletteStats = () => ({ decoded, searches, fills, firstMs, size: PALETTE_SIZE });

// The nearest search: the palette's order is an implicit balanced tree (node (lo + hi) >> 1 of the range [lo, hi), the nodes before it
// on its axis's lower side and the nodes after it on the upper side), so a search is a descent and a few side visits, about forty nodes.
// The state of a search, kept here so a visit allocates nothing.
/** @type {PaletteTree} */
let tree = { lab: new Float64Array(0), axes: new Uint8Array(0), ready: new Uint8Array(0), size: 0 };
let queryL = 0, queryA = 0, queryB = 0, found = -1, foundDistance = Infinity;
/** Visits the nodes of [lo, hi): the side the query lies on first, the other only if it can hold a nearer entry. @param {number} lo
 *  @param {number} hi */
function visit(lo, hi) {
    const { lab, axes, ready } = tree;
    while (lo < hi) {
        const node = (lo + hi) >> 1, at = node * 3;
        // Only the shipped palette has nodes not decoded yet.
        if (ready[node] === 0) { decodeInto(tree, PALETTE, node); decoded++; }
        const dL = queryL - lab[at], dA = queryA - lab[at + 1], dB = queryB - lab[at + 2];
        const distance = dL * dL + dA * dA + dB * dB;
        if (distance < foundDistance) { foundDistance = distance; found = node; }
        const axis = axes[node], diff = axis === 0 ? dL : axis === 1 ? dA : dB;
        if (diff < 0) {
            visit(lo, node);
            if (diff * diff >= foundDistance) return;
            lo = node + 1;
        } else {
            visit(node + 1, hi);
            if (diff * diff >= foundDistance) return;
            hi = node;
        }
    }
}
/** The entry of a palette nearest to an OKLab point (exact). @param {PaletteTree} palette @param {number} L @param {number} a
 *  @param {number} b @returns {number} its index */
export function nearestInTree(palette, L, a, b) {
    tree = palette;
    queryL = L; queryA = a; queryB = b; found = -1; foundDistance = Infinity;
    visit(0, palette.size);
    return found;
}
/** A search of the shipped palette, counted, the first timed. One that throws is reported ('palette decode') and answers the nearest
 *  entry found so far (the first if none): the frame goes on. @param {number} L @param {number} a @param {number} b @returns {number} */
function searchShipped(L, a, b) {
    const palette = shipped ?? shippedTree();
    const began = searches++ === 0 ? Date.now() : 0;
    let index;
    try { index = nearestInTree(palette, L, a, b); }
    catch (error) { reportError('palette decode', error); index = found >= 0 ? found : 0; }
    if (began !== 0) {
        firstMs = Date.now() - began;
        debugEvent('palette', () => `first search ${firstMs} ms, ${decoded} of ${palette.size} nodes decoded`, true);
    }
    return index;
}
/** The palette entry nearest to an OKLab point. @param {number} L @param {number} a @param {number} b @returns {number} its index */
export function nearestLab(L, a, b) {
    return searchShipped(L, a, b);
}
/** A query's OKLab, reused. */
const QUERY = new Float64Array(3);
/** The palette entry nearest to a linear colour, each channel clamped to 0..1 (the graded light of the 3D view can pass white).
 *  @param {number} r @param {number} g @param {number} b @returns {number} its index */
export function nearestLinear(r, g, b) {
    oklabOfLinear(r < 0 ? 0 : r > 1 ? 1 : r, g < 0 ? 0 : g > 1 ? 1 : g, b < 0 ? 0 : b > 1 ? 1 : b, QUERY);
    return searchShipped(QUERY[0], QUERY[1], QUERY[2]);
}

/** The glyph of each palette entry, made on first use. @type {string[]} */
const BY_INDEX = new Array(PALETTE_SIZE);
/** The glyph that draws palette entry `index`. @param {number} index @returns {string} */
export function paletteGlyph(index) {
    return BY_INDEX[index] ?? (BY_INDEX[index] = String.fromCharCode(COLOR_BASE + index));
}
/** The glyph of each RGB444 colour, worked out on first use. @type {string[]} */
const BY_PACKED = new Array(PALETTE_SIZE);
/** The glyph that draws an RGB444 colour (the paths without light: the clouds, the fills, the markers, the previews): the palette entry
 *  nearest to it, which is the colour itself for every colour the palette reserves. @param {number} packed 12 bits @returns {string} */
export function glyph(packed) {
    const cell = BY_PACKED[packed];
    if (cell !== undefined) return cell;
    const colour = packed & 0xfff;
    oklabOfSrgb(((colour >> 8) & 15) * 17, ((colour >> 4) & 15) * 17, (colour & 15) * 17, QUERY);
    fills++;
    return (BY_PACKED[colour] = paletteGlyph(searchShipped(QUERY[0], QUERY[1], QUERY[2])));
}
/** What a colour glyph paints, its sheet's 8-bit sRGB (for tests and tools); undefined for any other character.
 *  @param {string} cell @returns {number[]|undefined} [r, g, b] 0..255 */
export function rgbOfGlyph(cell) {
    const index = cell.charCodeAt(0) - COLOR_BASE;
    if (!(index >= 0 && index < PALETTE_SIZE)) return undefined;
    const value = paletteEntry(PALETTE, index);
    return [value >> 18, (value >> 10) & 255, (value >> 2) & 255];
}
