// How the minimap puts a frame together from its tile set (minimap.js): the tiles already drawn, and where one is not drawn yet the
// last frame moved to where the view is, when it showed the same land; and where neither covers the window, the unexplored land of
// the set's layer (unexplored.js: the clouds on the surface, a dark ground in a cave band, the Nether and the End). Pure: the tile
// sets and frames are passed in.
import { composeWindow, countTiles, placePicture, windowCorner, windowTiles } from './live-tiles.js';

/** @typedef {{key:string, dimensionId:string, layerY:number, fallbacks:number[], base:number, tileView:{tiles:import('./live-tiles.js').TileCache}}} FrameSet
 *  the part of a tile set a frame is put together from */
/** @typedef {{lines:string[], set:FrameSet, flatX:number, flatZ:number, ref:number}} LastFrame the last frame put together, and where */

/** The cell compose leaves where nothing covers the window yet, before the unexplored land fills it: no glyph of the palette. */
const HOLE = '￿';

/**
 * @param {{cols:number, rows:number, scale:number, tilt:number, fill:string, unexploredAt?:(set:FrameSet)=>(x:number, z:number)=>string}} frame
 *  the minimap's cells, its blocks a cell, its relief (rows a block) and the cell of a tile not drawn yet; `unexploredAt`: the cells of
 *  unexplored land of a set at a world block, drawn instead where nothing covers the window yet (a tile not drawn and no last frame
 *  there), so land not drawn yet looks like land not explored and comes out of it once, drawn right (2026-11-19, the user: "pinta
 *  cosas mal y cosas bien"; the flat drafts there were the same land drawn twice). Without it the holes keep `fill`.
 */
export function createFrameKit({ cols, rows, scale, tilt, fill, unexploredAt }) {
    const window = { cols, rows };
    /** The last frame's view in `set`'s rows: its picture read at its own reference against the set's base. @param {LastFrame} last
     *  @param {FrameSet} set */
    const lastView = (last, set) => ({ cellX: last.flatX, cellZ: last.flatZ - Math.round((last.ref - set.base) * tilt), scale });
    /** Whether a picture of `shown` is land `set` draws too: the same layer and bands, or a band `set` falls back to.
     *  @param {FrameSet} shown @param {FrameSet} set */
    function sameLand(shown, set) {
        return shown.key === set.key || (shown.dimensionId === set.dimensionId && set.fallbacks.includes(shown.layerY));
    }
    /** The undressed picture of a view, put together from its set's tiles with string slices. A tile not drawn yet shows the last picture
     *  moved to where the view is when it showed the same layer or a band this set falls back to (what its tiles will draw there while
     *  the new band fills in), else the unexplored land of the set: never the surface in a cave.
     *  @param {FrameSet} set @param {import('./live-tiles.js').LiveView} view @param {LastFrame|undefined} last
     *  @returns {{lines:string[], missing:number}} */
    function compose(set, view, last) {
        const tiles = set.tileView.tiles;
        const missing = countTiles(windowTiles(view, cols, rows), (tx, ty) => tiles.peek(scale, tx, ty) === undefined);
        const hole = unexploredAt ? HOLE : fill;
        const fallback = missing > 0 && last !== undefined && sameLand(last.set, set)
            ? placePicture(last.lines, lastView(last, set), window, view, window, hole) : undefined;
        const lines = composeWindow(tiles, view, cols, rows, hole, fallback);
        return { lines: unexploredAt && missing > 0 ? unexplored(lines, view, unexploredAt(set)) : lines, missing };
    }
    /** The cells nothing covers yet as the unexplored land there: flat at the set's base, where the tiles draw it, so a set row is a
     *  world row. A row is copied in slices round its runs of holes (a frame after a layer change is holes from edge to edge).
     *  @param {string[]} lines @param {import('./live-tiles.js').LiveView} view @param {(x:number, z:number)=>string} at */
    function unexplored(lines, view, at) {
        const { x: x0, y: y0 } = windowCorner(view, cols, rows);
        return lines.map((line, r) => {
            let from = line.indexOf(HOLE);
            if (from < 0) return line;
            const z = (y0 + r + 0.5) * scale;
            let out = '', cursor = 0;
            while (from >= 0) {
                out += line.slice(cursor, from);
                let c = from;
                for (; c < line.length && line.charCodeAt(c) === 0xFFFF; c++) out += at((x0 + c + 0.5) * scale, z);
                cursor = c;
                from = line.indexOf(HOLE, c);
            }
            return out + line.slice(cursor);
        });
    }
    return { sameLand, compose };
}
