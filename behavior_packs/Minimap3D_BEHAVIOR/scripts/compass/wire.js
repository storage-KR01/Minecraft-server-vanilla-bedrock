// The compass bar and the coordinates readout travel as one title: the TITLE text carries the coordinates
// (prefix ifat:, then `X 1  Y 2  Z 3` with colour codes, see coordinatesText) and the SUBTITLE carries the bar, one line of
// glyph cells per row (prefix ifac:, see bar.js). The HUD document (atlas_compass.json) mirrors every constant here, so the
// script and the resource pack stay in step.
//
// The Minimap 3D & Compass bar (2026-11-14): one slim chamfered plate in the grimoire palette of the book, three glyph rows high. Its left
// box names the direction (N, NE, E, SE, S, SW, W, NW in gold; Spanish uses SO, O, NO), its right box gives the heading in degrees, and between them a
// straight tape shows 100 degrees each side of the heading: a short tick every 10 degrees, a tall one every 30, the letters
// N E S W (O in Spanish) on the cardinals (the one the heading points at in gold). A gold triangle above the middle marks the heading; the
// coordinates ride in a slim strip under the plate and the markers of the saved places hang under that.
import { GLYPH_UNITS } from '../atlas/minimap-layout.js';
import { STYLE_FLAG, colorFlag } from '../atlas/wire.js';
/** ASCII marker of the title: the HUD hides the vanilla title and reads the coordinates after this prefix. */
export const TITLE_PREFIX = 'ifat:';
/** The title of the vanilla HUD style: the token follows the prefix (the HUD subtracts it before it reads the coordinates). The
 *  atlas style sends no token. Sent even with the coordinates off, because the compass plate reads the style from the title too. */
export const TITLE_STYLE = TITLE_PREFIX + STYLE_FLAG;
/** The title prefix of a player: the prefix, the style token of the vanilla styles, then the flag of the border colour (none for the default
 *  colour), in the order the HUD document strips them (atlas_compass.json). Sent even with the coordinates off, because the plate and the strip
 *  read the style and the colour from the title too. @param {import('../atlas/style.js').HudStyle} style @param {string} [color] @returns {string} */
export function titlePrefix(style, color = 'default') {
    return (style === 'atlas' ? TITLE_PREFIX : TITLE_STYLE) + colorFlag(color);
}
/** What every coordinates text carries and a title without coordinates never does: the HUD shows the strip when it finds it. */
export const COORDS_MARK = 'X ';
/** The coordinates as the strip under the bar shows them, in the game's own font: `X 12  Y 64  Z -46`, each number the floor of
 *  the position, two spaces between the fields. In the atlas style the strip's label is the gold of the grimoire, so the axis
 *  letters are gold; each number is white (section f) and a reset (section r) returns to the gold. The vanilla styles draw the
 *  same text without colour codes, white with the game's shadow on the hotbar panel.
 *  @param {{x:number,y:number,z:number}} location @param {import('../atlas/style.js').HudStyle} [style] @returns {string} */
export function coordinatesText({ x, y, z }, style = 'atlas') {
    if (style !== 'atlas') return `X ${Math.floor(x)}  Y ${Math.floor(y)}  Z ${Math.floor(z)}`;
    return `X §f${Math.floor(x)}§r  Y §f${Math.floor(y)}§r  Z §f${Math.floor(z)}`;
}
/** ASCII marker of the subtitle: the HUD shows only subtitles that start with it. An empty bar (the prefix alone) hides the strip. */
export const BAR_PREFIX = 'ifac:';
/** Cells across: a box of BOX_COLUMNS at each end and the tape between them, centred on the bar (the middle is a cell edge). */
export const COLS = 60;
/** The direction box (left) and the heading box (right) are each this many cells wide. */
export const BOX_COLUMNS = 10;
/** The tape runs over the columns [TAPE_FIRST, TAPE_END): 40 cells, 102 units. */
export const TAPE_FIRST = BOX_COLUMNS;
export const TAPE_END = COLS - BOX_COLUMNS;
/** The bar (3 rows), the clearance of the coordinates strip, then MARKER_TILE rows of marker icons and LABEL_ROWS rows of distances. */
export const ROWS = 15;
/** Rows of the bar itself: the tape and the two boxes. Everything else is the marker area. */
export const BAR_ROWS = 3;
/** The cardinal letters take the three rows of the bar; the ticks stand in its middle row, centred on the letters. */
export const NAME_ROW = 0;
export const RULER_ROW = 1;
/** The heading box: the degrees (`3°`, `43°`, `156°`: no zero padding) in the pixel digits of the distances, centred in the right box. */
export const HEADING_ROW = 0;
export const HEADING_ROWS = 3;
/** Marker icons and distance digits start below the plate and the coordinates strip. */
export const ICON_ROW = 8;
/** A marker icon is a glyph of MARKER_TILE x MARKER_TILE cells (no disc round it). */
export const MARKER_TILE = 4;
export const LABEL_ROW = ICON_ROW + MARKER_TILE;
/** The distance under a marker is LABEL_ROWS rows of cells, the pixel digits of the heading (a digit, the m and the k are two columns wide, the point one). */
export const LABEL_ROWS = 3;
/** The tape is straight: a bearing r degrees from the heading lies r * TAPE_RATE cells from the middle, so ten degrees are two
 *  cells and the tape's half width (20 cells) is TAPE_REACH degrees. */
export const TAPE_RATE = 0.2;
export const TAPE_REACH = (TAPE_END - TAPE_FIRST) / 2 / TAPE_RATE;
/** A short tick every MINOR_STEP degrees, a tall one every MAJOR_STEP (the cardinals carry their letter instead). */
export const MINOR_STEP = 10;
export const MAJOR_STEP = 30;
/** The font scale of the bar's glyph label: a 16 texel cell is a quad 8 units a font scale square that advances 8.5 across (one
 *  spacing texel) and 8 down (the native glyph metric, measured in game on the minimap, 2026-10-15). At 0.3 a cell advances 2.55
 *  units, its quad is 2.4 and the gap after it 0.15, one texel of the art. */
export const FONT_SCALE = 0.3;
/** @param {number} value */
const exact = value => Math.round(value * 1e9) / 1e9;
/** Cell pitch in GUI units at FONT_SCALE: 8.5 across and 8 down a font scale. @type {readonly [number, number]} */
export const PITCH = Object.freeze([exact(GLYPH_UNITS[0] * FONT_SCALE), exact(GLYPH_UNITS[1] * FONT_SCALE)]);
/** Size of the whole label in GUI units, as the HUD document declares it (153 x 36). @type {readonly [number, number]} */
export const BAR_SIZE = Object.freeze([exact(COLS * PITCH[0]), exact(ROWS * PITCH[1])]);
/** The plate under the bar, GUI units (atlas_compass.json and the art): the label centred on it, BAND_TOP under its top edge. */
export const PLATE_SIZE = Object.freeze([158, 10.4]);
export const BAND_TOP = 1.6;
/** The coordinates strip: its top under the plate's top, its height. */
export const STRIP_TOP = 11.2;
export const STRIP_HEIGHT = 8;
