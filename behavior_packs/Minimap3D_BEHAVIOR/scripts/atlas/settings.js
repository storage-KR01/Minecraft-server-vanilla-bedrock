// Per-player minimap switch. The minimap is ON unless the player turned it
// off: only an explicit 'off' disables it, so an unset or foreign value (a
// different build's marker) never leaves the player without a map. This controls
// visibility only: explored terrain keeps being recorded. The player flips it with
// `/atlas3d:minimap` (see commands.js), or by its alias `/scriptevent icedfox_atlas:minimap` (see installMinimapSwitch).
import { system } from '@minecraft/server';
import { tell } from './chat.js';
import { onPlayerScriptEvent } from './script-events.js';
import { BLANK_ACTIONBAR } from './wire.js';
export const MINIMAP_PROPERTY = 'icedfox_atlas:minimap';
/** `/scriptevent icedfox_atlas:minimap [on|off]`, the alias of `/atlas3d:minimap [on|off]`; without a word it switches. */
export const MINIMAP_EVENT = 'icedfox_atlas:minimap';
export const MINIMAP_MARK = 'v1';
export const MINIMAP_OFF = 'off';
export const MINIMAP_PREFERENCE_VERSION = 'icedfox_atlas:minimap_pref';
/** The switch is read by the minimap painter every tick. Every write goes through this module, so the value is cached
 *  per player (write-through) and only re-read from the property this often, a guard against a write that bypassed it.
 *  @type {number} */
export const MINIMAP_CACHE_TICKS = 100;
/** @type {Map<string,{tick:number, enabled:boolean}>} */
const cache = new Map();
/** @param {import('@minecraft/server').Player} player @param {boolean} enabled */
function remember(player, enabled) {
    // A player without an id cannot be cached; every read asks the property again.
    if (typeof player.id === 'string') cache.set(player.id, { tick: system.currentTick, enabled });
}
/** Drops the cached switch of a player who left. @param {string} playerId */
export function forgetMinimapSetting(playerId) {
    cache.delete(playerId);
}
/** Recover the legacy hidden state once. From this release hiding is an
 * explicit command (`/atlas3d:minimap`), not an accidental sneak/use gesture of the retired map item.
 * @param {import('@minecraft/server').Player} player */
export function recoverMinimap(player) {
    if (player.getDynamicProperty(MINIMAP_PREFERENCE_VERSION) === true) return;
    player.setDynamicProperty(MINIMAP_PROPERTY, MINIMAP_MARK);
    player.setDynamicProperty(MINIMAP_PREFERENCE_VERSION, true);
    remember(player, true);
}
/** @param {import('@minecraft/server').Player} player @returns {boolean} */
export function minimapEnabled(player) {
    const cached = typeof player.id === 'string' ? cache.get(player.id) : undefined;
    if (cached !== undefined && system.currentTick - cached.tick < MINIMAP_CACHE_TICKS) return cached.enabled;
    let enabled;
    try {
        enabled = player.getDynamicProperty(MINIMAP_PROPERTY) !== MINIMAP_OFF;
    } catch {
        return true;
    }
    remember(player, enabled);
    return enabled;
}
/** @param {import('@minecraft/server').Player} player @param {boolean} enabled @returns {boolean} whether it was saved */
export function setMinimap(player, enabled) {
    try {
        player.setDynamicProperty(MINIMAP_PROPERTY, enabled ? MINIMAP_MARK : MINIMAP_OFF);
        remember(player, enabled);
        player.setDynamicProperty(MINIMAP_PREFERENCE_VERSION, true);
        return true;
    } catch {
        // A player who left mid-toggle is not an error worth surfacing.
        return false;
    }
}
/** Replaces the frame that is still on the actionbar with a blank. The game keeps showing a message for several seconds after the
 *  last one, so a minimap that was switched off would otherwise linger on screen, and it ignores an empty text (`setActionBar('')`
 *  left the frame there for good), so the blank is a message with nothing to read (see BLANK_ACTIONBAR). A player who left has no
 *  screen to clear.
 *  @param {import('@minecraft/server').Player} player */
function clearActionBar(player) {
    try {
        player.onScreenDisplay.setActionBar(BLANK_ACTIONBAR);
    } catch {
        // Nothing to clear.
    }
}
/** The one place the minimap is shown, hidden or switched, for the script event and the command alike: saves the state, clears the
 *  last frame when it was hidden, and tells the player in chat, but only when the state was saved. Any other word prints the usage.
 *  @param {import('@minecraft/server').Player} player
 *  @param {string} request `on` and `off` set the state, an empty request switches it
 *  @param {(scope:string, error:unknown)=>void} [report]
 *  @returns {boolean} whether the state was saved */
export function changeMinimap(player, request, report) {
    if (request !== '' && request !== 'on' && request !== 'off') {
        tell(player, 'minimap_usage');
        return false;
    }
    const next = request === '' ? !minimapEnabled(player) : request === 'on';
    if (!setMinimap(player, next)) {
        report?.('minimap switch', 'the setting could not be saved');
        return false;
    }
    if (!next) clearActionBar(player);
    tell(player, next ? 'minimap_on' : 'minimap_off');
    return true;
}
/** Subscribes the script event. An empty message switches, `on` and `off` set the state, any other word prints the usage; only
 *  players answer, and the player is told only when the state was saved.
 *  @param {{report?:(scope:string, error:unknown)=>void}} [options] */
export function installMinimapSwitch({ report } = {}) {
    onPlayerScriptEvent(MINIMAP_EVENT, (player, word) => changeMinimap(player, word, report));
}
