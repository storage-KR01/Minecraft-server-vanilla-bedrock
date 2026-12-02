// Per-player HUD style: `vanilla` (the game's own hotbar look, square map; the default), `vanilla_round` (the same look with a
// circular map and a ring) or `atlas` (the Minimap 3D & Compass look: an octagonal frame in the grimoire colours). Players call that last one
// `minimap` (`atlas` stays accepted as a silent alias); `atlas` is its internal id, the value that is saved and the one the HUD tokens
// are named after. Only an exact name is a choice: a player who never chose, a foreign value
// or an unreadable property gets the default, so a damaged payload never changes what a player sees. The style travels to the HUD
// document as a token on the minimap actionbar and on the compass title (see wire.js and compass/wire.js); the atlas style emits
// no token.
//
// The painters read the style on every paint, so it is cached per player. Every write goes through setHudStyle, which
// writes through the cache; the property is read once per player and session (until the player leaves).
//
// The choice is saved under a versioned key. The development builds saved theirs under the old key, and for this release every
// player starts at vanilla, so the old key is never read (and is deleted when the player joins); a choice made since is kept.
import { world } from '@minecraft/server';
import { tell } from './chat.js';
import { createPlayerSetting } from './player-setting.js';
import { onPlayerScriptEvent } from './script-events.js';
import { debugEvent, guard } from './diag.js';

/** @typedef {'atlas'|'vanilla'|'vanilla_round'} HudStyle */
/** @typedef {import('@minecraft/server').Player} Player */
export const HUD_STYLE_PROPERTY = 'icedfox_atlas:hud_style_v2';
/** Where the development builds saved the style. Never read: every save restarts at vanilla once. */
export const LEGACY_HUD_STYLE_PROPERTY = 'icedfox_atlas:hud_style';
/** The style of a player who never chose one. @type {HudStyle} */
export const DEFAULT_HUD_STYLE = 'vanilla';
/** `/scriptevent icedfox_atlas:style <minimap|vanilla|vanilla_round>` (`atlas` works too), the alias of `/atlas3d:style`; an empty message steps to the next style. */
export const STYLE_EVENT = 'icedfox_atlas:style';
export const HUD_STYLES = Object.freeze(['atlas', 'vanilla', 'vanilla_round']);
/** The words of the `/atlas3d:style` enum, in the order of the cycle after the default: the Minimap 3D & Compass look is called minimap here. The enum the engine
 *  checks lists these three only, so autocomplete offers one name for each look; the internal id `atlas` is not in it (see styleOfWord). */
export const STYLE_WORDS = Object.freeze(['vanilla', 'vanilla_round', 'minimap']);
/** The style a word names: the three words of the command, and `atlas`, the internal id of the third look (accepted, never announced).
 *  @param {string} word @returns {HudStyle|undefined} */
export function styleOfWord(word) {
    return word === 'minimap' ? 'atlas' : HUD_STYLES.includes(word) ? /** @type {HudStyle} */ (word) : undefined;
}
/** The style an empty request (no word) steps to: atlas, vanilla, vanilla_round, atlas. @param {HudStyle} style @returns {HudStyle} */
export function nextHudStyle(style) {
    return style === 'atlas' ? 'vanilla' : style === 'vanilla' ? 'vanilla_round' : 'atlas';
}
const saved = createPlayerSetting(HUD_STYLE_PROPERTY,
    /** @returns {HudStyle} */ value => (value === 'atlas' || value === 'vanilla' || value === 'vanilla_round' ? value : DEFAULT_HUD_STYLE));

/** @param {{id?:unknown,getDynamicProperty:(id:string)=>unknown}} player @returns {HudStyle} */
export function hudStyle(player) {
    return saved.get(player);
}
/** @param {Player} player @param {HudStyle} style @returns {boolean} whether it was saved */
export function setHudStyle(player, style) {
    return saved.set(player, style);
}
/** Deletes the style an older build saved under the old key, so the property does not linger in the world data. Nothing reads it, so
 *  a player who cannot be written to loses nothing.
 *  @param {{setDynamicProperty:(id:string, value:undefined)=>void}} player */
export function dropLegacyHudStyle(player) {
    try {
        player.setDynamicProperty(LEGACY_HUD_STYLE_PROPERTY, undefined);
    } catch {
        // Nothing reads the old key; a player in transit keeps it until the next join.
    }
}
/** Drops the cached style of a player who left (and lets a test simulate a rejoin). @param {string} playerId */
export function forgetHudStyle(playerId) {
    saved.forget(playerId);
}
/** The one place the HUD style is chosen, for the script event and the command alike: a style name (see styleOfWord) sets it, an empty
 *  request steps to the next one, anything else prints the usage. The player is told only when the style was saved.
 *  @param {Player} player @param {string} request @param {(scope:string, error:unknown)=>void} [report]
 *  @returns {boolean} whether the style was saved */
export function changeHudStyle(player, request, report) {
    const named = styleOfWord(request);
    if (request !== '' && named === undefined) {
        tell(player, 'style_usage');
        return false;
    }
    const next = named ?? nextHudStyle(hudStyle(player));
    if (!setHudStyle(player, next)) {
        report?.('hud style', 'the setting could not be saved');
        return false;
    }
    tell(player, `style_${next}`);
    debugEvent('style', () => `HUD style ${next}`, true);
    return true;
}
/** Subscribes the script event; only players answer.
 *  @param {{report?:(scope:string, error:unknown)=>void}} [options] */
export function installStyleSwitch({ report } = {}) {
    onPlayerScriptEvent(STYLE_EVENT, (player, word) => changeHudStyle(player, word, report));
    world.afterEvents.playerLeave.subscribe(guard('hud style leave', ({ playerId }) => forgetHudStyle(playerId), report));
}
