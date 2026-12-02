// World-level switch for the biome tint. The map paints grass, foliage, vines and water with the biome tint the
// engine evaluates (see color-resolver.js). That costs a few native component reads per chunk, so the tint is a
// safety valve the operator owns: the world property icedfox_atlas:tint is 'on' unless it says 'off', and the
// command /atlas3d:tint (or its alias, the script event icedfox_atlas:tint) flips it, or sets it with 'on' / 'off', and answers in chat.
// Off means table colours only and no tint reads. The switch is read when a chunk scan starts (cachedTintEnabled), and chunks already
// saved keep the colours they were scanned with until they are scanned again (the stored schema is unchanged on
// purpose: bumping it would discard every explored map).
import { world } from '@minecraft/server';
import { tell } from './chat.js';
import { onPlayerScriptEvent } from './script-events.js';
import { debugEvent, quiet } from './diag.js';

export const TINT_PROPERTY = 'icedfox_atlas:tint';
export const TINT_EVENT = 'icedfox_atlas:tint';
export const TINT_ON = 'on';
export const TINT_OFF = 'off';

/** Only an explicit 'off' disables the tint: an unset or foreign value, or an unreadable property, leaves it on.
 *  @param {Pick<import('@minecraft/server').World, 'getDynamicProperty'>} source @returns {boolean} */
export function tintEnabled(source) {
    try {
        return source.getDynamicProperty(TINT_PROPERTY) !== TINT_OFF;
    } catch {
        return true;
    }
}
/** Writes of the switch (its only writer: setTint), counted even when one throws. */
let writes = 0;
/** The cached reads of the switch answered from the cache and from the property, for /atlas3d:diag (diag.js); `changes` its writes. */
let cachedReads = 0, propertyReads = 0;
export const tintSwitchStats = () => ({ cached: cachedReads, reads: propertyReads, changes: writes });
/** tintEnabled, read again only after a write (the scanner read it every chunk); a read that throws is not kept.
 *  @param {Pick<import('@minecraft/server').World, 'getDynamicProperty'>} source @returns {() => boolean} */
export function cachedTintEnabled(source) {
    let seen = -1, on = true;
    return () => {
        if (seen === writes) cachedReads++;
        else {
            propertyReads++;
            try { on = source.getDynamicProperty(TINT_PROPERTY) !== TINT_OFF; seen = writes; } catch { on = true; quiet('tint switch read'); }
        }
        return on;
    };
}
/** @param {Pick<import('@minecraft/server').World, 'setDynamicProperty'>} target @param {boolean} enabled @returns {boolean} whether it was saved */
export function setTint(target, enabled) {
    try {
        target.setDynamicProperty(TINT_PROPERTY, enabled ? TINT_ON : TINT_OFF);
        return true;
    } catch {
        return false;
    } finally {
        writes++;
    }
}
/** The one place the world's biome tint is switched, for the script event and the command alike: 'on' / 'off' set it, any other
 *  request flips it, and the player who asked is told in chat, but only when it was saved.
 *  @param {import('@minecraft/server').Player} player @param {string} request @param {(scope:string, error:unknown)=>void} [report]
 *  @returns {boolean} whether the switch was saved */
export function changeTint(player, request, report) {
    const next = request === TINT_ON ? true : request === TINT_OFF ? false : !tintEnabled(world);
    if (!setTint(world, next)) {
        report?.('tint switch', 'the setting could not be saved');
        return false;
    }
    tell(player, next ? 'tint_on' : 'tint_off');
    debugEvent('switch tint', () => `biome tint ${next ? 'on' : 'off'}`, true);
    return true;
}
/** Subscribes the script event, the alias of `/atlas3d:tint`. An empty message flips the switch, 'on' / 'off' set it; only players answer.
 *  @param {{report?:(scope:string, error:unknown)=>void}} [options] */
export function installTintSwitch({ report } = {}) {
    onPlayerScriptEvent(TINT_EVENT, (player, word) => changeTint(player, word, report));
}
