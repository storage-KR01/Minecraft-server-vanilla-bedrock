// Where the info line sits and how big its strip (`pill` in the names below, from an earlier look) is, in GUI units, for each look and place (info-wire.js). The strip is exactly as wide as the minimap: the frame of the minimap
// and the vanilla square look, the ring of the vanilla round look (68 units, 102 zoomed, centred in the same box), and the standard frame when there is no map to follow (the
// corner place, also for a crouching player). Its right edge is the right edge of the frame (or of the ring), its top is the bottom of the frame box plus GAP, or the top of the
// frame in the corner. The HUD document (atlas_info.json) carries these numbers as the whole `size` and `offset` arrays of its 99 instances, so no variable stands for one
// number of a size; tests/atlas-compass-info-hud.test.js works them out again from hud_screen.json. The same widths give the room the text has (info-fit.js).
import { NORMAL_FRAME, ZOOM_FRAME } from '../atlas/minimap-layout.js';

/** The distance of the frame box from the right and the top edge of the screen (the `$offset` of hud_actionbar_text in hud_screen.json). */
export const FRAME_MARGIN = 4;
/** The distance of the frame box from the top of the screen, which is where the line sits when there is no frame. */
export const FRAME_TOP = 4;
/** The side of the ring of the round look in a standard and in a zoomed frame (`$vanilla_ring_size`), centred in the box. */
export const RING_SIZE = Object.freeze({ below: 68, zoom: 102 });
/** The space between the bottom of the frame box and the top of the strip: the badge of the S on the frame's bottom edge reaches 2.35 units under
 *  the box (the vanilla badge 2.5), and the ring of the round look ends 0.46 units (0.69 zoomed) lower than the box. */
export const GAP = 3.5;
/** The height of the strip of each look: the atlas strip (the coordinates strip's height) and the vanilla panel. */
export const PILL_HEIGHT = Object.freeze({ atlas: 8, vanilla: 9, vanilla_round: 9 });
/** The room the strip keeps round its text, both sides together: the atlas strip's chamfered ends take as much as the vanilla panel's border. */
export const PILL_PADDING = Object.freeze({ atlas: 12, vanilla: 12, vanilla_round: 12 });

/** @param {number} value @returns {number} */
const hundredths = value => Math.round(value * 100) / 100;

/** The strip for a look and a place: its width and height, the distance of its right edge from the screen's right edge and of its top from the screen's top.
 *  @param {import('../atlas/style.js').HudStyle} style @param {import('./info-wire.js').InfoPlace} place
 *  @returns {{width:number, height:number, right:number, top:number}} */
export function pillBox(style, place) {
    const frame = place === 'zoom' ? ZOOM_FRAME : NORMAL_FRAME;
    const ring = style === 'vanilla_round' && place !== 'corner';
    const width = ring ? RING_SIZE[/** @type {'below'|'zoom'} */ (place)] : frame[0];
    return {
        width,
        height: PILL_HEIGHT[style],
        right: hundredths(FRAME_MARGIN + (frame[0] - width) / 2),
        top: place === 'corner' ? FRAME_TOP : hundredths(FRAME_TOP + frame[1] + GAP),
    };
}

/** The room for the text of the line in the strip of a look and a place, in units. @param {import('../atlas/style.js').HudStyle} style @param {import('./info-wire.js').InfoPlace} place @returns {number} */
export function textRoom(style, place) {
    return pillBox(style, place).width - PILL_PADDING[style];
}
