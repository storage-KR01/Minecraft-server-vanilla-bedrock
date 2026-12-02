// The players of this game tick, listed once for every interval that walks them: `getAllPlayers()` is a native call that builds the
// list, asked up to seven times a tick (2026-11-22). A list is kept for its tick only, dropped when a player leaves, joins or spawns, and
// never when empty. A world without leave events shares nothing. Pure: the callers pass their world and system.
import { debugEvent, quiet } from './diag.js';

/** @typedef {import('@minecraft/server').Player} Player */

/** @type {WeakMap<object, {tick:number, players:Player[]|undefined, watched:boolean}>} */
const lists = new WeakMap();

/** For diag.js: calls answered with the tick's list, those that asked the world, lists dropped by event. */
const counts = { shared: 0, fresh: 0, drops: { leave: 0, remove: 0, join: 0, spawn: 0 } };
export const playerListStats = () => counts;

/** @param {any} world @param {{players:Player[]|undefined}} entry @returns {boolean} whether a leave is watched */
function watch(world, entry) {
    /** @param {keyof typeof counts.drops} event */
    const dropOn = event => () => {
        entry.players = undefined;
        counts.drops[event]++;
        debugEvent('players', () => `the shared player list was dropped (${event})`);
    };
    const drop = dropOn('leave');
    let leave = false;
    for (const signal of [world.beforeEvents?.playerLeave, world.afterEvents?.playerLeave]) {
        try { signal?.subscribe?.(drop); leave ||= typeof signal?.subscribe === 'function'; } catch { quiet('players subscribe'); /* restricted: tried again later */ }
    }
    if (!leave) return false;
    try { world.afterEvents?.entityRemove?.subscribe?.(dropOn('remove'), { entityTypes: ['minecraft:player'] }); } catch { quiet('players subscribe'); /* the leaves suffice */ }
    for (const [signal, event] of /** @type {const} */ ([[world.afterEvents?.playerJoin, 'join'], [world.afterEvents?.playerSpawn, 'spawn']])) {
        try { signal?.subscribe?.(dropOn(event)); } catch { quiet('players subscribe'); /* seen next tick */ }
    }
    return true;
}

/** The players now; the array is shared: never change it. @param {{getAllPlayers:()=>Player[]}} world
 *  @param {{currentTick:number}} system @returns {Player[]} */
export function playersNow(world, system) {
    let entry = lists.get(world);
    if (entry === undefined) lists.set(world, entry = { tick: -1, players: undefined, watched: false });
    if (!entry.watched) entry.watched = watch(world, entry);
    if (!entry.watched) { counts.fresh++; return world.getAllPlayers(); }
    if (entry.players !== undefined && entry.tick === system.currentTick) { counts.shared++; return entry.players; }
    counts.fresh++;
    const players = world.getAllPlayers();
    entry.players = players.length > 0 ? players : undefined;
    entry.tick = system.currentTick;
    return players;
}
