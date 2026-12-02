// The book map's pointer to the player (0.8.3.35): when the player's cell is outside what the map window shows at a zoom level, an
// arrow at the window's edge points the way to them, with the distance. The map is zoomed and dragged on the client, so the script
// works out, for every zoom level, whether the player lies outside the window as the map opens (centred on the frame), and tags the
// pointer button with the level and the arrow; the pack shows the arrow of the level on screen (tools/book/ui/map.mjs). A drag moves the
// terrain under the arrows but not the arrows. Pure: no game imports.
import { LENS_SCALES } from './book-layout.js';

/** Half the map window in GUI units, as the book draws it at its largest (book 560 x 310, minus the cover and the frame's rim). */
export const WINDOW_HALF = Object.freeze([264, 140]);
/** A glyph cell advances 8.5 units across and 8 down per font scale (tools/book/ui/map.mjs). */
const CELL = Object.freeze([8.5, 8]);
/** The player counts as shown while their cell is this many cells inside the window's edge (the locator is three cells wide). */
const INSIDE = 2;
/** The arrows, clockwise from east, as the map draws them (east right, south down). */
export const POINTER_DIRECTIONS = Object.freeze(['e', 'se', 's', 'sw', 'w', 'nw', 'n', 'ne']);

/** The invisible tag of the arrow `direction` (an index of POINTER_DIRECTIONS) at zoom level `level`: formatting codes the label
 *  never draws, each ending in a reset, so one tag can never be read inside two others. @param {number} level @param {number} direction */
export const pointerTag = (level, direction) => `§3§${level}§${direction}§r`;

/**
 * The pointer button's text: a tag for each zoom level at which the player is outside the window, then the distance in blocks
 * from the middle of the map, or a single space when the player is shown at every level (or not in this frame's dimension).
 * @param {{ bounds?: { originX: number, originZ: number, scale: number, side: number }, player?: { x: number, z: number } }} input
 */
export function pointerText({ bounds, player }) {
  if (!bounds || !player || ![bounds.originX, bounds.originZ, bounds.scale, bounds.side, player.x, player.z].every(Number.isFinite) || bounds.scale <= 0)
    return ' ';
  const half = bounds.side / 2;
  // The player's offset from the middle of the frame, in cells (columns east, rows south).
  const dx = (player.x - bounds.originX) / bounds.scale - half, dz = (player.z - bounds.originZ) / bounds.scale - half;
  const direction = (Math.round(Math.atan2(dz, dx) / (Math.PI / 4)) % 8 + 8) % 8;
  const tags = LENS_SCALES.flatMap((scale, level) => {
    const across = WINDOW_HALF[0] / (CELL[0] * scale) - INSIDE, down = WINDOW_HALF[1] / (CELL[1] * scale) - INSIDE;
    return Math.abs(dx) > across || Math.abs(dz) > down ? [pointerTag(level, direction)] : [];
  });
  if (!tags.length) return ' ';
  const blocks = Math.round(Math.hypot(dx, dz) * bounds.scale);
  return `${tags.join('')}${blocks} m`;
}
