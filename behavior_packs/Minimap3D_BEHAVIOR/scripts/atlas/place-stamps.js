// The saved places, the respawn bed and the deaths on the minimap: since 0.8.3.34 each is the game's own picture (place-icons.js
// PLACE_ICON_SOURCES) on a small parchment badge with a dark rim, 4 x 4 map cells of glyphs that hold its pieces
// (art/generate_place_icons.mjs); the book draws the same pictures without their badge, over the terrain (0.8.3.35). The hand-drawn
// pictures of palette cells of 0.8.3.27 are gone. The badge is opaque: a glyph replaces the terrain cell it lands on, so a
// transparent texel would show what lies behind the map, not the ground. A stamp is built once: drawing one is 16 cells, and the
// saved places are limited (PLACE_LIMIT), so a frame never does more than a fixed amount of work.
import { PLACE_ICON_CELLS, PLACE_ICON_GLYPHS, placeIconGlyph } from './place-icons.js';

/** How far a stamp reaches from the cell of its place, in cells: the picture is 4 x 4, from two cells before the place's cell to
 *  one cell after it. */
export const PLACE_STAMP_REACH = 2;

/** @typedef {Readonly<{dx:number,dz:number,cell:string}>} StampCell a cell of a stamp: its offset from the cell of the place and the glyph that paints it */

/** The cells of a picture, row by row, as offsets from its place's cell, in its badge set (`clear`: its transparent set, which the
 *  book's icon layer draws over the terrain, book/book-overlay.js). @param {keyof typeof PLACE_ICON_GLYPHS} name @param {boolean} [clear]
 *  @returns {readonly StampCell[]} */
export function stampOf(name, clear = false) {
    const half = PLACE_ICON_CELLS >> 1;
    /** @type {StampCell[]} */
    const cells = [];
    for (let y = 0; y < PLACE_ICON_CELLS; y++) for (let x = 0; x < PLACE_ICON_CELLS; x++)
        cells.push(Object.freeze({ dx: x - half, dz: y - half, cell: placeIconGlyph(name, x, y, clear) }));
    return Object.freeze(cells);
}

/** The picture of a death. @type {readonly StampCell[]} */
export const DEATH_STAMP = stampOf('death');
/** @type {ReadonlyMap<string, readonly StampCell[]>} */
const STAMPS = new Map(Object.keys(PLACE_ICON_GLYPHS).filter(name => name !== 'death').map(name => [name, stampOf(/** @type {any} */ (name))]));

/** The cells to stamp for a saved place of this icon (or the respawn `bed`), or undefined when the name is not one of them.
 *  @param {string|undefined} icon @returns {readonly StampCell[]|undefined} */
export function placeStamp(icon) {
    return STAMPS.get(icon ?? '');
}

// The rim pins of 0.8.3.27 (Atlas's own): a place or a death outside the view is pinned
// to the inside of the map's edge, in its direction. Since 0.8.3.34 a pin is the same picture as the stamp, so it reads as the
// same place. A pin reaches PIN_REACH cells from its cell.
export const PIN_REACH = 2;
/** The pin of a death. @type {readonly StampCell[]} */
export const DEATH_PIN = DEATH_STAMP;
/** The pin of a saved place, or undefined for a name that is not one of the place icons.
 *  @param {string|undefined} icon @returns {readonly StampCell[]|undefined} */
export function placePin(icon) {
    return placeStamp(icon);
}
