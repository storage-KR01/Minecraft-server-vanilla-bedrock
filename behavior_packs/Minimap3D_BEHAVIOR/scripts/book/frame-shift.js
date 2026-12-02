// A terrain frame moved so a point lies in its middle, cell by cell, without capturing anything (0.8.3.38): going to coordinates and
// showing a place on the map move the frame of everything explored instead of capturing the ground round the point, so the book
// opens again at once on the same map (the user's video: a search took ten seconds with the book closed, and showed a different
// map, empty, at one block a cell). Cells the frame does not hold are clear: the book's paper shows there. Pure of game imports.
import { CLEAR_GLYPH } from '../map/overview.js';

/**
 * @param {{ rows: string[], bounds: { originX: number, originZ: number, scale: number, side: number } }} frame one glyph per cell
 * @param {{ x: number, z: number }} centre
 */
export function shiftFrame(frame, centre) {
  const { bounds } = frame, { side, scale } = bounds;
  if (![centre?.x, centre?.z].every(Number.isFinite)) return frame;
  const half = side * scale / 2;
  const dc = Math.round((Math.floor(centre.x) - (bounds.originX + half)) / scale);
  const dr = Math.round((Math.floor(centre.z) - (bounds.originZ + half)) / scale);
  if (!dc && !dr) return frame;
  const blank = CLEAR_GLYPH.repeat(side);
  const rows = [];
  for (let row = 0; row < side; row++) {
    const source = frame.rows[row + dr];
    if (source === undefined) { rows.push(blank); continue; }
    rows.push(dc >= 0 ? source.slice(Math.min(side, dc)) + CLEAR_GLYPH.repeat(Math.min(side, dc))
      : CLEAR_GLYPH.repeat(Math.min(side, -dc)) + source.slice(0, Math.max(0, side + dc)));
  }
  return { ...frame, rows, text: undefined, bounds: { ...bounds, originX: bounds.originX + dc * scale, originZ: bounds.originZ + dr * scale } };
}
