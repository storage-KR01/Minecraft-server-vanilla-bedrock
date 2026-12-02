// The actionbar is one shared row and the minimap repaints it while it is on,
// so every other message goes through this bus: the sender takes a hold window,
// the minimap stays quiet until it ends, then repaints.
export const DEFAULT_HOLD = 60;
/** @param {{now:()=>number, defaultHold?:number}} deps */
export function createActionBarBus({ now, defaultHold = DEFAULT_HOLD }) {
    /** @type {Map<string,number>} */ const holds = new Map();
    /** @param {import('@minecraft/server').Player} player @param {number} [ticks] */
    function hold(player, ticks = defaultHold) {
        holds.set(player.id, now() + ticks);
    }
    /** @param {import('@minecraft/server').Player} player @returns {boolean} */
    function available(player) {
        return now() >= (holds.get(player.id) ?? 0);
    }
    /** @param {import('@minecraft/server').Player} player @param {string} text @param {number} [ticks] */
    function announce(player, text, ticks = defaultHold) {
        hold(player, ticks);
        player.onScreenDisplay.setActionBar(text);
    }
    /** @param {string} playerId */
    function forget(playerId) {
        holds.delete(playerId);
    }
    return { announce, hold, available, forget, holds };
}
