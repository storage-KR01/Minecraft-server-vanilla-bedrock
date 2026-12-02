// Mob faces on a map never pile up. In the user's video (2026-11-19, "lo que mas falla ahora mismo es cuando salen pues los iconos de
// los animales en el minimapa") a cow, a pig and a chicken next to the player drew as a heap of cut faces: each face covered most of
// the one under it and left a sliver of it. At one block a cell a face is about ten blocks across with its rim, so any two mobs closer
// than that met. Now the nearest face is drawn whole and a face that would cover part of one already placed is left out: its mob
// stands next to the one shown. Two faces may share their dark rims. Pure.

/** How many cells two faces may lie on each other at their edges and both still draw: their one-cell dark rims. */
export const SHARED_RIM = 1;

/** @typedef {readonly [top:number, left:number, bottom:number, right:number]} Box the cells a stamp covers round its mob's cell,
 *  inclusive, as row and column offsets */

/** Each stamp's box, worked out once (the stamps themselves are built once, mob-cells.js). @type {WeakMap<object, Box>} */
const boxes = new WeakMap();

/** The box of a stamp of cells. @param {readonly {dx:number, dz:number}[]} cells @returns {Box} */
export function stampBox(cells) {
    let box = boxes.get(cells);
    if (box) return box;
    let top = 0, left = 0, bottom = 0, right = 0;
    for (const { dx, dz } of cells) {
        if (dz < top) top = dz;
        if (dz > bottom) bottom = dz;
        if (dx < left) left = dx;
        if (dx > right) right = dx;
    }
    box = Object.freeze([top, left, bottom, right]);
    boxes.set(cells, box);
    return box;
}

/**
 * The faces to draw out of a list in stamping order (farthest first, so the nearest lies on top, entity-icons.js selectEntityMarkers):
 * the nearest is placed first, and each next one only when its box, less SHARED_RIM all round, meets none of the boxes placed.
 * @template T
 * @param {readonly T[]} items in stamping order
 * @param {(item:T)=>readonly [row:number, col:number, box:Box]} placeOf where an item's mob is and the box of its stamp
 * @returns {{kept:T[], hidden:number}} the faces kept, still in stamping order, and how many were left out
 */
export function keepApart(items, placeOf) {
    /** @type {Array<readonly [number, number, number, number]>} */
    const placed = [];
    /** @type {T[]} */
    const kept = [];
    for (let i = items.length - 1; i >= 0; i--) {
        const [row, col, [top, left, bottom, right]] = placeOf(items[i]);
        // The candidate less its rim against the whole boxes placed: rims may lie on each other, a face never on a face.
        const t = row + top + SHARED_RIM, l = col + left + SHARED_RIM, b = row + bottom - SHARED_RIM, r = col + right - SHARED_RIM;
        let clear = true;
        for (const [pt, pl, pb, pr] of placed) {
            if (t <= pb && b >= pt && l <= pr && r >= pl) { clear = false; break; }
        }
        if (!clear) continue;
        placed.push([row + top, col + left, row + bottom, col + right]);
        kept.push(items[i]);
    }
    return { kept: kept.reverse(), hidden: items.length - kept.length };
}
