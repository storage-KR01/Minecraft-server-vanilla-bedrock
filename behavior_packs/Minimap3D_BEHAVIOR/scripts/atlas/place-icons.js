// Where the map's place and death pictures live in the font, shared by the art pipeline (art/generate_place_icons.mjs), the
// minimap's markers (place-stamps.js) and the book's icon layer (book/book-overlay.js), so a marker always names the glyphs that
// hold its picture. Pure: no game imports.
//
// Each picture is the game's own (art/vanilla_icons), cut into 4 x 4 pieces, in two glyph sets:
//  - `badge` (0.8.3.34): on a parchment badge with a dark rim, for the minimap, whose glyphs replace the terrain cell they land on;
//  - `clear` (0.8.3.35): the picture alone on transparent texels, for the book, whose icon layer is drawn over the terrain (the
//    user asked for the book's icons without their badge and border).
// Piece (x, y) of a picture is its set's codepoint + y * 4 + x, so one row of a font page holds one picture. The rows were free:
// glyph_F1 rows 1 to 3 and 9 to 15 (row 0 holds the old marker icons, rows 4 to 8 the player locator), glyph_F2 rows c to f,
// glyph_F6 rows b to f, glyph_F7 rows e and f, glyph_F8 rows d to f (the rest of F2 to F8 holds the textures and the portraits).

/** The two glyph sets of each picture, by the codepoint of its piece (0, 0). */
export const PLACE_ICON_GLYPHS = Object.freeze({
  home: Object.freeze({ badge: 0xF190, clear: 0xF6B0 }),
  chest: Object.freeze({ badge: 0xF1A0, clear: 0xF6C0 }),
  star: Object.freeze({ badge: 0xF1B0, clear: 0xF6D0 }),
  diamond: Object.freeze({ badge: 0xF1C0, clear: 0xF6E0 }),
  heart: Object.freeze({ badge: 0xF1D0, clear: 0xF6F0 }),
  mark: Object.freeze({ badge: 0xF1E0, clear: 0xF7E0 }),
  mine: Object.freeze({ badge: 0xF120, clear: 0xF7F0 }),
  farm: Object.freeze({ badge: 0xF130, clear: 0xF8D0 }),
  village: Object.freeze({ badge: 0xF2C0, clear: 0xF8E0 }),
  portal: Object.freeze({ badge: 0xF2D0, clear: 0xF8F0 }),
  bed: Object.freeze({ badge: 0xF1F0, clear: 0xF2E0 }),
  death: Object.freeze({ badge: 0xF110, clear: 0xF2F0 }),
});
/** The game's picture behind each one (art/vanilla_icons): the oak door for home, the iron pickaxe for a mine, the wheat for a
 *  farm, the village bell, the nether portal (0.8.3.35), the red bed for the respawn point, the bone for a death. */
export const PLACE_ICON_SOURCES = Object.freeze({ home: 'door_wood.png', chest: 'chest_front.png', star: 'nether_star.png', diamond: 'diamond.png',
  heart: 'heart_new.png', mark: 'sign.png', mine: 'iron_pickaxe.png', farm: 'wheat.png', village: 'villagebell.png', portal: 'portal_placeholder.png',
  bed: 'bed_red.png', death: 'bone.png' });
/** A picture is this many map cells across and down. */
export const PLACE_ICON_CELLS = 4;

/** The glyph of piece (x, y) of a picture, in its badge set (`clear`: its transparent set).
 *  @param {keyof typeof PLACE_ICON_GLYPHS} name @param {number} x @param {number} y @param {boolean} [clear] */
export function placeIconGlyph(name, x, y, clear = false) {
  const set = PLACE_ICON_GLYPHS[name];
  return String.fromCharCode((clear ? set.clear : set.badge) + y * PLACE_ICON_CELLS + x);
}
