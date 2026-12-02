// The book map's icon layer (button 0's text, drawn over the terrain with the terrain's own metrics, tools/book/ui/map.mjs): the saved
// places, the respawn bed, the deaths and the player's locator. Since 0.8.3.35 the places and deaths are drawn here, as the game's
// pictures alone (the clear glyphs of atlas/place-icons.js), instead of being stamped into the terrain on their badge: the user
// asked for them without their background and border, and only a layer over the terrain can leave the ground showing around a
// picture. Every glyph of the layer advances one whole cell (the font's empty spacer fills the gaps), so a picture lands on its
// place's cell. The minimap keeps the badges (atlas/place-stamps.js). Pure: no game imports.
import { iconGlyph } from '../atlas/glyph.js';
import { PLACE_ICON_GLYPHS } from '../atlas/place-icons.js';
import { stampOf } from '../atlas/place-stamps.js';
import { LOCATOR_GLYPH_BASE, LOCATOR_VANILLA_GLYPH_BASE, locatorGlyphs } from '../map/map-markers.js';

/** @type {ReadonlyMap<string, ReturnType<typeof stampOf>>} */
const PICTURES = new Map(Object.keys(PLACE_ICON_GLYPHS).map(name => [name, stampOf(/** @type {any} */ (name), true)]));

/** The text of a sparse layer: one line per row down to the last row drawn on, each as long as its last glyph, the gaps filled with
 *  the font's empty spacer (a whole cell each). @param {Map<number, Map<number, string>>} lines */
function layerText(lines) {
  if (!lines.size) return '';
  const spacer = iconGlyph('empty');
  const last = Math.max(...lines.keys());
  const out = [];
  for (let row = 0; row <= last; row++) {
    const line = lines.get(row);
    if (!line) { out.push(spacer); continue; }
    const end = Math.max(...line.keys());
    let text = '';
    for (let col = 0; col <= end; col++) text += line.get(col) ?? spacer;
    out.push(text);
  }
  return out.join('\n');
}

/**
 * The layer's text: one line per row of the frame down to the last row it draws on, each line as long as its last glyph. Places are
 * drawn first, the deaths over them and the player's locator over everything (the minimap's order).
 * @param {{ bounds?: { originX: number, originZ: number, scale: number, side: number },
 *   markers?: ReadonlyArray<{ x: number, z: number, stamp?: string, icon?: string }>, player?: { x: number, z: number }, yaw?: number, vanilla?: boolean }} input
 *   `vanilla`: the player's arrow in the minimap's vanilla look (their HUD style is vanilla or vanilla_round)
 * @returns {string}
 */
export function bookOverlay({ bounds, markers = [], player, yaw, vanilla = false }) {
  const side = bounds?.side;
  if (!Number.isInteger(side) || side < 1 || !(bounds.scale > 0) || !Number.isFinite(bounds.originX) || !Number.isFinite(bounds.originZ)) return '';
  /** @type {Map<number, Map<number, string>>} */
  const lines = new Map();
  /** @param {number} row @param {number} col @param {string} glyph */
  const put = (row, col, glyph) => {
    if (row < 0 || col < 0 || row >= side || col >= side) return;
    let line = lines.get(row);
    if (!line) lines.set(row, line = new Map());
    line.set(col, glyph);
  };
  /** @param {number} x @param {number} z */
  const cellOf = (x, z) => ({ col: Math.floor((x - bounds.originX) / bounds.scale), row: Math.floor((z - bounds.originZ) / bounds.scale) });
  const places = markers.filter(m => m?.stamp === 'place'), deaths = markers.filter(m => m?.stamp === 'death-x');
  for (const marker of [...places, ...deaths]) {
    if (!Number.isFinite(marker.x) || !Number.isFinite(marker.z)) continue;
    const picture = PICTURES.get(marker.stamp === 'death-x' ? 'death' : marker.icon ?? '') ?? PICTURES.get('mark');
    const { col, row } = cellOf(marker.x, marker.z);
    for (const cell of /** @type {NonNullable<typeof picture>} */ (picture)) put(row + cell.dz, col + cell.dx, cell.cell);
  }
  if (player && Number.isFinite(player.x) && Number.isFinite(player.z)) {
    const { col, row } = cellOf(player.x, player.z);
    // The arrow of the player's minimap look: the white vanilla one, or the gold one of the atlas look.
    const pieces = locatorGlyphs(yaw, vanilla ? LOCATOR_VANILLA_GLYPH_BASE : LOCATOR_GLYPH_BASE);
    // Unknown heading: Atlas's neutral player glyph on the exact cell.
    if (!pieces) put(row, col, iconGlyph('player'));
    else for (let dr = -1; dr <= 1; dr++) for (let dc = -1; dc <= 1; dc++) put(row + dr, col + dc, pieces[dr + 1][dc + 1]);
  }
  return layerText(lines);
}
