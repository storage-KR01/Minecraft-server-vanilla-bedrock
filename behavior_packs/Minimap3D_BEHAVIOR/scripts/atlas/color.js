// Per-player border colour: `default` (the colours of the HUD style, as they always were) or one of ten colours that tint the BORDERS of the
// minimap frame or ring (all three styles), the compass plate and the coordinates pill. Texts and letters are never tinted. The player picks it
// with `/atlas3d:color <name>` (see commands.js) or the alias `/scriptevent icedfox_atlas:color <name>`. Only an exact name is a choice: a
// player who never chose, a foreign value or an unreadable property gets the default, so a damaged payload never changes what a player sees.
//
// The colour travels to the HUD document as one invisible flag on the minimap actionbar and on the compass title (wire.js, compass/wire.js);
// the default sends nothing. The painters read it on every paint, so it is cached per player: every write goes through setHudColor, which writes
// through the cache, and the property is read once per player and session (until the player leaves).
import { world } from '@minecraft/server';
import { tell } from './chat.js';
import { createPlayerSetting } from './player-setting.js';
import { onPlayerScriptEvent } from './script-events.js';

/** @typedef {'default'|'auto'|'white'|'red'|'orange'|'yellow'|'lime'|'green'|'aqua'|'blue'|'purple'|'pink'} HudColor */
/** @typedef {import('@minecraft/server').Player} Player */
export const HUD_COLOR_PROPERTY = 'icedfox_atlas:hud_color';
/** The colour of a player who never chose one: the borders keep the colours of their HUD style. @type {HudColor} */
export const DEFAULT_HUD_COLOR = 'default';
/** `/scriptevent icedfox_atlas:color <name>`, the alias of `/atlas3d:color <name>`. */
export const COLOR_EVENT = 'icedfox_atlas:color';
// The names (with `auto` since 0.8.3.27) and the colour `auto` takes live in hud-colors.js, which has no game imports.
export { HUD_COLORS, WORN_COLORS, effectiveHudColor } from './hud-colors.js';
import { HUD_COLORS } from './hud-colors.js';
import { guard } from './diag.js';
/** @param {unknown} value @returns {value is HudColor} */
function isColor(value) {
    return typeof value === 'string' && /** @type {readonly string[]} */ (HUD_COLORS).includes(value);
}
const saved = createPlayerSetting(HUD_COLOR_PROPERTY, value => (isColor(value) ? value : DEFAULT_HUD_COLOR));
/** @param {{id?:unknown,getDynamicProperty:(id:string)=>unknown}} player @returns {HudColor} */
export function hudColor(player) {
    return saved.get(player);
}
/** @param {Player} player @param {HudColor} color @returns {boolean} whether it was saved */
export function setHudColor(player, color) {
    return saved.set(player, color);
}
/** Drops the cached colour of a player who left (and lets a test simulate a rejoin). @param {string} playerId */
export function forgetHudColor(playerId) {
    saved.forget(playerId);
}
/** The one place the border colour is chosen, for the script event and the command alike: a colour name sets it, anything else (an empty request
 *  included: there is no colour to step to) prints the usage. The player is told only when the colour was saved.
 *  @param {Player} player @param {string} request @param {(scope:string, error:unknown)=>void} [report]
 *  @returns {boolean} whether the colour was saved */
export function changeHudColor(player, request, report) {
    if (!isColor(request)) {
        tell(player, 'color_usage');
        return false;
    }
    if (!setHudColor(player, request)) {
        report?.('hud color', 'the setting could not be saved');
        return false;
    }
    tell(player, `color_${request}`);
    return true;
}
/** Subscribes the script event, the alias of `/atlas3d:color`; only players answer.
 *  @param {{report?:(scope:string, error:unknown)=>void}} [options] */
export function installColorSwitch({ report } = {}) {
    onPlayerScriptEvent(COLOR_EVENT, (player, word) => changeHudColor(player, word, report));
    world.afterEvents.playerLeave.subscribe(guard('hud color leave', ({ playerId }) => forgetHudColor(playerId), report));
}
