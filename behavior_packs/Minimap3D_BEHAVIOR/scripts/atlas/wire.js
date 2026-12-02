// The minimap travels as actionbar text: an invisible header marks the wire,
// one invisible token carries the facing octant, and the glyph grid
// follows one line per map row. RP/ui/hud_screen.json mirrors HEADER and every
// facing token with Molang string subtraction, so both sides must stay in step.
export const HEADER = '§A§T§W';
export const HEADER_LENGTH = HEADER.length;
// The facing token: the octant's number (OCTANTS) in three binary digits, FACING_DIGITS[0] for 0 and FACING_DIGITS[1] for 1. The HUD
// tests each token on its own (one locator a token), so a token may be found only in the frames of its octant: the two pairs are the
// only ones no other token of the HUD holds (the minimap's, the live map's and the titles' of compass/wire.js and compass/info-wire.js),
// so the only run of them in a frame is its own token; every token is three pairs long, so none is part of another; and neither pair is
// the capital of a lowercase code the titles carry (§f and §r), in case the game compares without case.
export const FACING_DIGITS = Object.freeze(['§D', '§U']);
export const FACING_FLAGS = Object.freeze({
    left: '§D§D§D', up_left: '§D§D§U', up: '§D§U§D', up_right: '§D§U§U', right: '§U§D§D', down_right: '§U§D§U', down: '§U§U§D', down_left: '§U§U§U',
});
// Crouch zoom: appended after the grid, invisible on screen. RP/ui/hud_screen.json
// mirrors it with Molang string subtraction like the header and the flags.
export const ZOOM_FLAG = '§Z§O§O§M';
// Vanilla HUD style (style.js): appended after the facing token, invisible on screen. The atlas style sends nothing, so its
// frames are byte-identical to the ones before the style existed. The token shares no section pair with the header, the
// facing tokens or the zoom flag, because the HUD document removes each of them from the text by subtraction.
export const STYLE_FLAG = '§V§A§N';
// Round vanilla variant (style.js `vanilla_round`): sent right after STYLE_FLAG, so every vanilla rule of the HUD applies to both variants
// and this token only swaps the square frame for the ring. Its pairs (§Q, §X, §E) occur in no other flag, and no flag is a substring
// of it, because the HUD removes each flag by string subtraction.
export const ROUND_FLAG = '§Q§X§E';
// Border colour (color.js): sent after the style tokens, one invisible flag per colour, none for the default colour, so a player who never
// chose one gets frames byte for byte as before the setting existed. A flag is the lead pair COLOR_LEAD that marks "a colour follows" and one
// colour pair, so the HUD tells "no colour" with one subtraction and each colour with another. The HUD removes each flag from the text by
// string subtraction, so no flag may be found inside another token or across a join: the lead and the colour letters are letters no other
// token of this file uses, and the lead is not the capital of a lowercase code the atlas title carries (§f and §r), in case the game
// compares without case. RP/ui/hud_screen.json and RP/ui/atlas_compass.json mirror them.
export const COLOR_LEAD = '§K';
export const COLOR_FLAGS = Object.freeze({
    white: '§K§S', red: '§K§H', orange: '§K§J', yellow: '§K§Y', lime: '§K§I', green: '§K§G', aqua: '§K§C', blue: '§K§B', purple: '§K§P', pink: '§K§F',
});
// What a player's actionbar is set to when the minimap is hidden. The game ignores an EMPTY actionbar text, so `setActionBar('')`
// left the last minimap frame on screen. This blank is a plain message with nothing to read (a reset code and a space) and none of
// the markers above, so the HUD document builds no minimap for it and draws no background box either (`$blank` in hud_screen.json).
export const BLANK_ACTIONBAR = '§r ';
// Yaw 0 (south) faces down; the order matches the HUD locator textures.
export const OCTANTS = ['left', 'up_left', 'up', 'up_right', 'right', 'down_right', 'down', 'down_left'];
export const LOCATOR = { left: 'w', up_left: 'nw', up: 'n', up_right: 'ne', right: 'e', down_right: 'se', down: 's', down_left: 'sw' };
/** @param {number} rotationY @returns {number} 0..7 */
export function octant(rotationY) {
    return Math.floor((rotationY + 180) / 45 + 2.5) % 8;
}
/** The facing token of a yaw. @param {number} rotationY @returns {string} */
export function flagsOf(rotationY) {
    return FACING_FLAGS[/** @type {keyof typeof FACING_FLAGS} */ (OCTANTS[octant(rotationY)])];
}
/** The flag of a border colour: nothing for the default colour (and for a name that has none). @param {string} color @returns {string} */
export function colorFlag(color) {
    return Object.hasOwn(COLOR_FLAGS, color) ? COLOR_FLAGS[/** @type {keyof typeof COLOR_FLAGS} */ (color)] : '';
}
/** @param {import('./wire.js').Row[]} rows @param {number} rotationY @param {boolean} [zoom] @param {import('./style.js').HudStyle} [style]
 *  @param {string} [color] the border colour (color.js); the default sends nothing @returns {string} */
export function encode(rows, rotationY, zoom = false, style = 'atlas', color = 'default') {
    return HEADER + flagsOf(rotationY) + (style === 'atlas' ? '' : style === 'vanilla' ? STYLE_FLAG : STYLE_FLAG + ROUND_FLAG) + colorFlag(color) + rows.join('\n') + (zoom ? ZOOM_FLAG : '');
}
// The live map (live-map.js): the whole screen is the map. Its own header and no minimap header, so the HUD draws none of the minimap's
// chrome for it; its pairs (§B, §I, §G) are not a single-letter flag of the HUD and the text carries no colour lead (§K), so no other
// subtraction of the HUD finds anything in it. RP/ui/hud_screen.json mirrors it (`$is_big`).
export const LIVE_HEADER = '§B§I§G';
/** @param {string[]} rows the finished glyph rows @returns {string} */
export function encodeLive(rows) {
    return LIVE_HEADER + rows.join('\n');
}
/** @param {string} text @returns {boolean} */
export function isMinimap(text) {
    return text.slice(0, HEADER_LENGTH) === HEADER;
}
/** @typedef {string} Row one line of glyph characters */
