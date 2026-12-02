// What the maps draw over land not explored yet, and over land not drawn yet: the game's clouds over the Overworld's surface, and a
// dark ground of the place itself in a cave band, the Nether and the End, where a sky's clouds do not belong (2026-11-19, the user:
// "quita las nubes cuando por ejemplo estamos en cuevas o en el nether que no pegan"). One place decides it for every caller: the 3D
// jobs (angled-job.js), the frames' holes (minimap-frame.js) and the logs. Pure: no game imports.
import { cloudPacked } from './angled-light.js';
import { glyph } from './glyph.js';
import { isSurfaceLayer } from './layers.js';

/** @typedef {'clouds'|'cave'|'nether'|'end'} UnexploredLook */

/** The dark grounds, from the darkest of their four shades to the lightest, each channel an RGB444 level (0..15; the palette holds each
 *  shade exactly, tools/gen-palette.mjs): darker than any ground the map draws lit there, blocky like the clouds (squares of DARK_FINE
 *  blocks over squares of DARK_COARSE), so the edge of the explored land reads at once and the unknown still has a texture of its own. */
export const DARK_SHADES = Object.freeze({
    // Deepslate's blue-grey in the dark.
    cave: Object.freeze([[1, 1, 2], [2, 2, 3], [3, 3, 3], [3, 3, 4]]),
    // Netherrack's crimson in the dark.
    nether: Object.freeze([[2, 0, 0], [3, 1, 1], [4, 1, 1], [5, 1, 1]]),
    // The End's void purple.
    end: Object.freeze([[1, 1, 2], [2, 1, 3], [3, 2, 4], [4, 2, 5]]),
});
/** The small squares of a dark ground, in blocks: the grain. */
export const DARK_FINE = 2;
/** The large squares, in blocks: the clouds' own square (angled-light.js CLOUD_BLOCKS), so every look shares one scale. */
export const DARK_COARSE = 8;
/** How much the large squares weigh against the small ones in a shade. */
const COARSE_WEIGHT = 0.55;

/** The look of the unexplored land of a layer: clouds only on the surface of a dimension with a sky (a caller with no layer draws the
 *  surface's). @param {string|undefined} dimensionId @param {number|undefined} layerY @returns {UnexploredLook} */
export function unexploredLook(dimensionId, layerY) {
    if (dimensionId === 'minecraft:nether') return 'nether';
    if (dimensionId === 'minecraft:the_end') return 'end';
    return layerY === undefined || isSurfaceLayer(layerY) ? 'clouds' : 'cave';
}

/** The side of a dark ground's pattern, in blocks: it repeats past it (a multiple of DARK_COARSE, so it tiles without a seam). Worked out
 *  once a look, a frame's cell is one lookup: after a layer change every cell of the minimap's frame is unexplored land, and two hashes a
 *  cell cost the paint up to 15 ms in the game's interpreter (the lab, 2026-11-19). */
export const DARK_PERIOD = 64;
/** A square's own number in 0..1, the same on every call (an integer hash: no state, no cache).
 *  @param {number} x @param {number} z @param {number} seed @returns {number} */
function squareNoise(x, z, seed) {
    let h = Math.imul(x | 0, 374761393) ^ Math.imul(z | 0, 668265263) ^ Math.imul(seed, 1274126177);
    h = Math.imul(h ^ (h >>> 13), 1274126177);
    return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}
/** Each dark look's pattern, packed and as glyphs, built on first use. @type {Map<string, {packed:Uint16Array, glyphs:string[]}>} */
const patterns = new Map();
/** @param {'cave'|'nether'|'end'} look */
function patternOf(look) {
    let pattern = patterns.get(look);
    if (pattern) return pattern;
    const shades = DARK_SHADES[look], side = DARK_PERIOD;
    const packed = new Uint16Array(side * side), glyphs = new Array(side * side);
    for (let z = 0; z < side; z++) for (let x = 0; x < side; x++) {
        const coarse = squareNoise(Math.floor(x / DARK_COARSE), Math.floor(z / DARK_COARSE), 31);
        const fine = squareNoise(Math.floor(x / DARK_FINE), Math.floor(z / DARK_FINE), 37);
        const [r, g, b] = shades[Math.min(shades.length - 1, Math.floor((coarse * COARSE_WEIGHT + fine * (1 - COARSE_WEIGHT)) * shades.length))];
        packed[z * side + x] = (r << 8) | (g << 4) | b;
        glyphs[z * side + x] = glyph(packed[z * side + x]);
    }
    pattern = { packed, glyphs };
    patterns.set(look, pattern);
    return pattern;
}
/** Where a world block falls in a dark pattern. @param {number} x @param {number} z */
const patternCell = (x, z) => ((Math.floor(z) & (DARK_PERIOD - 1)) * DARK_PERIOD) + (Math.floor(x) & (DARK_PERIOD - 1));
/** The packed colour of a dark ground at a world block. @param {'cave'|'nether'|'end'} look @param {number} x @param {number} z
 *  @returns {number} */
function darkPacked(look, x, z) {
    return patternOf(look).packed[patternCell(x, z)];
}
/** The packed colour (12 bits) of unexplored land of a look at a world block. @param {UnexploredLook} look @param {number} x
 *  @param {number} z @returns {number} */
export function unexploredPacked(look, x, z) {
    return look === 'clouds' ? cloudPacked(x, z) : darkPacked(look, x, z);
}
/** The unexplored land of a layer as packed colours, a function of the world block. @param {string} dimensionId @param {number} layerY
 *  @returns {(x:number, z:number)=>number} */
export function unexploredPacker(dimensionId, layerY) {
    const look = unexploredLook(dimensionId, layerY);
    return look === 'clouds' ? cloudPacked : (x, z) => darkPacked(look, x, z);
}
/** The same as glyphs of the palette, for the callers that write cells. @param {string} dimensionId @param {number} layerY
 *  @returns {(x:number, z:number)=>string} */
export function unexploredGlyphs(dimensionId, layerY) {
    const look = unexploredLook(dimensionId, layerY);
    if (look === 'clouds') return (x, z) => glyph(cloudPacked(x, z));
    const { glyphs } = patternOf(look);
    return (x, z) => glyphs[patternCell(x, z)];
}
