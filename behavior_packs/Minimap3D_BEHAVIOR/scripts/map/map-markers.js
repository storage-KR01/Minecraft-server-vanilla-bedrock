// The markers of the Atlas book's map, drawn by the minimap's own marker renderer (atlas/view.js dressLines) over a captured frame:
// the places, the bed and the deaths as their small pins. The player is not drawn into the terrain: the book draws the minimap's
// locator over it (book-overlay.js, from locatorGlyphs) and the pack its marker in the middle of the map.
import { dressLines } from '../atlas/view.js';
import { octant } from '../atlas/wire.js';

// art/generate_locator_glyphs.py cuts each minimap locator texture into 3x3
// glyphs on glyph_F1, in OCTANTS order: piece p of octant o is 0xF140 + o*9 + p.
export const LOCATOR_GLYPH_BASE = 0xF140;
/** The same arrows on an opaque plate in the HUD's grimoire colours (tools/locator-badges.mjs, free cells of our page glyph_F6):
 *  the live map's marker (atlas/live-map.js), where a transparent arrow showed the HUD's sheet of clouds round it. */
export const LOCATOR_BADGE_BASE = 0xF660;
/** The minimap's vanilla-look locator (the white arrow of the HUD styles vanilla and vanilla_round) cut the same way into glyph_F2
 *  (tools/locator-glyphs-vanilla.mjs): the book draws the player in the look of their minimap. */
export const LOCATOR_VANILLA_GLYPH_BASE = 0xF270;

/** The minimap's own locator for this heading as three rows of three glyphs (`base`: LOCATOR_BADGE_BASE for the plated one).
 *  @param {number} yaw @param {number} [base] */
export function locatorGlyphs(yaw, base = LOCATOR_GLYPH_BASE) {
  if (!Number.isFinite(yaw)) return undefined;
  const first = base + octant(yaw) * 9;
  return [0, 1, 2].map(row => String.fromCharCode(first + row * 3, first + row * 3 + 1, first + row * 3 + 2));
}

/** Project a world coordinate to a cell. No wrap or projection across the edges. */
export function mapCell(bounds, x, z) {
  if (!bounds || !Number.isInteger(bounds.side) || bounds.side < 1 || !Number.isFinite(bounds.scale) || bounds.scale <= 0 ||
      !Number.isFinite(bounds.originX) || !Number.isFinite(bounds.originZ) || !Number.isFinite(x) || !Number.isFinite(z)) return undefined;
  const col = Math.floor((x - bounds.originX) / bounds.scale);
  const row = Math.floor((z - bounds.originZ) / bounds.scale);
  return col >= 0 && row >= 0 && col < bounds.side && row < bounds.side ? { col, row } : undefined;
}

/**
 * The frame with its markers, a new array (the frame is not changed). `markers` are the runtime's saved places and deaths, already
 * filtered to the viewer's layers; a marker of another dimension or, when it says so, of another layer is left out, and so is one
 * outside the frame. `compact` (the book, 0.8.3.28): places, the bed and deaths as their small pins, so a zoomed map does not blow
 * them up.
 */
export function decorateMap({ rows, bounds, dimensionId, layerY, markers = [], entities = [], compact = false }) {
  const side = bounds?.side;
  if (!Number.isInteger(side) || side < 1 || !Array.isArray(rows) || rows.length !== side ||
      rows.some(row => typeof row !== 'string' || row.length !== side)) throw Error('Invalid marker map dimensions');
  const projected = [];
  for (const marker of [...markers, ...entities]) {
    if (!marker || (marker.dimension !== undefined && marker.dimension !== dimensionId) ||
        (marker.dimensionId !== undefined && marker.dimensionId !== dimensionId) ||
        (marker.layerY !== undefined && marker.layerY !== layerY)) continue;
    const cell = mapCell(bounds, marker.x, marker.z);
    if (cell) projected.push({ ...marker, x: cell.col, z: cell.row });
  }
  // Cell coordinates through the minimap's renderer: dots, 3 x 3 mob faces, place stamps and death skulls in its order.
  return dressLines({ cols: side, rows: side, centerX: side >> 1, centerZ: side >> 1,
    scale: 1, dimensionId, layerY, markers: projected, compactPlaces: compact }, rows.slice(), side, side);
}
