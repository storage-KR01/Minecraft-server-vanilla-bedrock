// The geometry of the corner minimap, shared by the script and the HUD document of the
// resource pack (RP/ui/hud_screen.json), so the cell count, the frame and the things
// placed around it never drift apart. Everything is in GUI units.
/** Cells across and down: 48 blocks to each side of the player at one block per cell. Since 2026-11-15 ("deberias aumentar los pixeles
 *  que se pintan") the same 96 blocks as the 48 cells of two blocks before, with four times the cells at half the size. */
export const MINIMAP_COLS = 96;
export const MINIMAP_ROWS = 96;
/** The client lays a glyph out by its texels: a 16 texel cell is drawn 8 units a font scale square and advances 8.5 across
 *  (16 texels at half a unit plus one spacing texel) and 8 down. Measured in game at GUI scale 3 (images/10.png, 2026-10-15):
 *  4.346 x 4.085 px a cell at font scale 0.17, the native pitch the circle mask was calibrated on. */
export const GLYPH_UNITS = Object.freeze([8.5, 8]);
/** The engine draws a glyph label's block this many units a font scale below the label's centre: the minimap's 48 rows sat
 *  0.65 units low at font scale 0.17 (images/10.png). The map labels' offsets cancel it. */
export const LABEL_DROP = 0.65 / 0.17;
/** The player's arrow on the minimap (RP/ui/hud_screen.json atlas_locator), in units: the book draws it this size too, at every zoom
 *  (2026-11-19, the user: "los iconos que salen en el mapa grande son más grandes que el propio icono. Deberían ser del mismo tamaño"). */
export const LOCATOR_UNITS = 7.5;
/** The font scale of the normal minimap labels: half the 0.17 of the 48 cells, so the 96 cells draw the same map. */
export const MINIMAP_FONT_SCALE = 0.085;
/** @param {number} value */
const round = value => Math.round(value * 1e4) / 1e4;
/** Units one cell advances at the normal font scale: 0.7225 x 0.68. */
export const CELL_PITCH = Object.freeze([round(GLYPH_UNITS[0] * MINIMAP_FONT_SCALE), round(GLYPH_UNITS[1] * MINIMAP_FONT_SCALE)]);
/** The map the 96 x 96 cells draw: 69.36 x 65.28. */
export const MAP_SIZE = Object.freeze([round(MINIMAP_COLS * CELL_PITCH[0]), round(MINIMAP_ROWS * CELL_PITCH[1])]);
/** The frame stands this far outside the map on every side: its rim (as wide as this) lies outside the map and its dark line
 *  (0.8 units) over the map's edge, so the terrain runs under the frame with nothing of the world showing between them. */
export const FRAME_INSET = 0.9;
/** Crouching scales the font, and with it the frame, by this ratio. */
export const ZOOM_RATIO = 1.5;
/** The frame, normal and crouch-zoomed: the map plus the inset on each side. */
export const NORMAL_FRAME = Object.freeze([round(MAP_SIZE[0] + 2 * FRAME_INSET), round(MAP_SIZE[1] + 2 * FRAME_INSET)]);
export const ZOOM_FRAME = Object.freeze([round(NORMAL_FRAME[0] * ZOOM_RATIO), round(NORMAL_FRAME[1] * ZOOM_RATIO)]);
/** The frame of the `minimap` style is an octagon: its four corners are cut at 45 degrees this many units along each edge at
 *  the normal size (art/build_art.py FRAME_CHAMFER); the zoomed frame scales it. */
export const FRAME_CHAMFER = 6.4;
/** The seam cover (`atlas_double`) draws the map a second time this far right and down: it fills the gaps between the glyph quads,
 *  which halved with the cell (0.35 x 0.25 at font scale 0.17). */
export const SEAM_COVER = Object.freeze([0.175, 0.125]);
/** The frame's mask keeps a cell only when its quad and its seam cover lie this far inside the frame's outer edge, so the map
 *  may sit 0.2 units off its measured place, across and down at once (0.28 across a 45 degree cut), without terrain showing
 *  outside the frame. */
export const MASK_MARGIN = 0.3;
