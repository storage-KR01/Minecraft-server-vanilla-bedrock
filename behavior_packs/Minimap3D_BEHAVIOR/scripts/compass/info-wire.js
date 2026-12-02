// The info line (biome and time, see info.js) travels as a title of its own, next to the coordinates title and the bar subtitle of compass/wire.js, which stay as
// they were in 0.8.2. A title that starts with INFO_PREFIX is kept by the HUD in `#saved_info`, the way `ifat:` is kept in `#saved_coords` (atlas_state.json), and the
// line is drawn by atlas_info.json under the minimap. The two titles are sent one after the other, never in the same interval (compass/controller.js).
//
// What follows the prefix is the HEADER, the flags that tell the HUD where and how to draw the line, and then the line itself, which is a message (infoTitle), so the
// client resolves the names of the biomes in its own language. The header is exactly this, in this order, and the HUD document finds it whole:
//     INFO_PREFIX + [STYLE_FLAG, for the vanilla looks, then ROUND_FLAG for the round one] + [the border colour flag, for a chosen colour] + one place flag
// A header is therefore one of 3 x 11 x 3 = 99 strings, no one of which is the beginning of another (a test goes through all of them), so the HUD shows exactly one
// control for a title and strips exactly its header from the text with a single subtraction. The line itself holds no flag: the only formatting codes info.js writes are
// the lower case `§f` and `§r` of the minimap look, and a section sign in the id of a custom biome is dropped, so the header, which starts with `ifati` and holds
// upper case flags, cannot appear in it. The title of a player who has the line off, or whose line has nothing to say, is INFO_PREFIX alone: no header, so the HUD draws nothing.
//
// The place flag is where the map is: under the standard frame, under the zoomed frame (the player crouches, the flag of the zoom in atlas/wire.js), or in the corner
// where the frame would be when the player has the minimap off. The HUD document mirrors every constant here (atlas_info.json), so the script and the pack stay in step.
import { ROUND_FLAG, STYLE_FLAG, ZOOM_FLAG, colorFlag } from '../atlas/wire.js';

/** The beginning of every title of the line. It shares its first four bytes with the prefix of the coordinates title (`ifat:`), so the one rule that hides the title text of
 *  the HUD (hud_screen.json, `hud_title_text`) covers both, and differs in the fifth, so the state of the coordinates (`'%.5s' * title = 'ifat:'`) never keeps it. */
export const INFO_PREFIX = 'ifati';
/** The bytes both title prefixes begin with, which the HUD compares to hide the title text. */
export const TITLE_STEM = 'ifat';
/** Where the line is drawn, as a flag each. `below` and `zoom` are under the frame of the minimap, `corner` is the top right corner of the screen, where the frame is when it is
 *  shown. No flag is part of another or of any flag of the minimap and the colours that can come before it (a test goes through the joins). */
export const INFO_PLACES = Object.freeze({ below: '§B§E§L§O', zoom: ZOOM_FLAG, corner: '§C§O§R§N' });
/** @typedef {keyof typeof INFO_PLACES} InfoPlace */

/** The header of the title of a player: the prefix, the token of the vanilla looks and, for the round look, the token of the ring after it (the strip is as wide as the ring, not as the frame),
 *  the flag of the border colour (none for the default colour) and the flag of the place. @param {import('../atlas/style.js').HudStyle} style @param {string} color @param {InfoPlace} place @returns {string} */
export function infoPrefix(style, color, place) {
    return INFO_PREFIX + (style === 'atlas' ? '' : style === 'vanilla' ? STYLE_FLAG : STYLE_FLAG + ROUND_FLAG) + colorFlag(color) + INFO_PLACES[place];
}

/** The place of the line for what the minimap of the player shows right now: the corner when the player turned the map off, under the zoomed frame while the player
 *  crouches (the map doubles its frame, atlas/minimap.js), under the standard frame otherwise. @param {boolean} minimap whether the map is shown @param {boolean} sneaking @returns {InfoPlace} */
export function infoPlace(minimap, sneaking) {
    return !minimap ? 'corner' : sneaking ? 'zoom' : 'below';
}

/** The title of a player who has the line: a message, so the client translates the biome name. Its first part is the header (the HUD reads it from the
 *  start of the resolved text), then come the parts of the line (info.js `infoParts`).
 *  @param {string} header the output of infoPrefix @param {import('@minecraft/server').RawMessage[]} parts @returns {import('@minecraft/server').RawMessage} */
export function infoTitle(header, parts) {
    return { rawtext: [{ text: header }, ...parts] };
}
