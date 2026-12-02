// The layers the maps are read and drawn at: a dimension's surface (the origin two blocks under its build limit, scan.js scanOrigin)
// and the cave bands under it. Pure: the dimension is any object with the game's `heightRange`.

/** The surface layer of each dimension: 320, 128 and 256 less two. */
export const SURFACE_LAYERS = Object.freeze(new Set([318, 126, 254]));

/** Whether a layer is a dimension's surface (by its value alone: no dimension at hand). @param {number} layerY @returns {boolean} */
export function isSurfaceLayer(layerY) {
    return SURFACE_LAYERS.has(layerY);
}

/** Each dimension object's height range: a read into the engine that never changes in a session, asked by the scanner every 16
 *  columns and by the minimap every tick (2026-11-22). Keyed by the object, so each dimension (or mock) answers its own.
 *  @type {WeakMap<object, {min:number, max:number}>} */
const ranges = new WeakMap();
/** The reads answered by the cache and those that asked the dimension, for /atlas3d:diag (diag.js). */
let rangeHits = 0, rangeMisses = 0;
export const heightRangeStats = () => ({ hits: rangeHits, misses: rangeMisses });

/** A dimension's height range, read once (-64 to 320 when it has none). @param {{heightRange?:{min?:number, max?:number}}|undefined} dimension @returns {{min:number, max:number}} */
export function heightRangeOf(dimension) {
    if (typeof dimension !== 'object' || dimension === null) return { min: -64, max: 320 };
    let range = ranges.get(dimension);
    if (range !== undefined) rangeHits++;
    else {
        rangeMisses++;
        const read = dimension.heightRange;
        range = { min: typeof read?.min === 'number' ? read.min : -64, max: typeof read?.max === 'number' ? read.max : 320 };
        ranges.set(dimension, range);
    }
    return range;
}

/** The surface layer of a dimension: the ray origin two blocks under its build limit (318, 126 and 254).
 *  @param {{heightRange?:{max?:number}}} dimension @returns {number} */
export function surfaceLayer(dimension) {
    return heightRangeOf(dimension).max - 2;
}
