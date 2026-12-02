// The land round a player and ahead of them, loaded for the maps beyond what the game keeps loaded on its own. Scripts can read only the
// chunks the game keeps loaded: the round of its simulation distance (4 in the user's world, which cannot raise it; the render distance,
// 48, changes nothing for scripts). The minimap's corners lie outside that round even standing still (2026-11-16: "ya en las esquinas
// está saliendo esta nube blanca"), and running or flying its leading edge was not loaded yet. Two ticking areas a player
// (world.tickingAreaManager, stable since @minecraft/server 2.x, 300 chunks for this pack in the game): one AROUND them (13 x 13 chunks,
// the whole minimap and the land round it the live map draws) and one AHEAD of the way they move (10 x 10 chunks, 8 ahead; the user asked
// to double the 5 x 5 at 4 ahead). Those chunks tick like any loaded chunk; the world switch icedfox_atlas:lookahead ('off') turns both off.
import { world } from '@minecraft/server';
import { tell } from './chat.js';
import { onPlayerScriptEvent } from './script-events.js';
import { heightRangeOf } from './layers.js';
import { debugEvent, quiet } from './diag.js';

/** The identifiers of this pack's areas start with it (the manager only lists its own pack's anyway). */
export const LOOKAHEAD_PREFIX = 'atlas3d_ahead_';
/** The side of the area ahead, in chunks (10 x 10 = 100), or the largest side under it the pack's allowance still holds. A bench flight
 *  at 11 blocks a second with the game's land loaded 3 chunks round the player: clouds per frame 68 without, 18 with 3 x 3, 3 with 5 x 5. */
export const LOOKAHEAD_CHUNKS = 10;
/** How far ahead of the player the middle of the area ahead sits, in chunks. */
export const LOOKAHEAD_DISTANCE = 8;
/** The chunks round the player the area around holds on each side (13 x 13 = 169 chunks): the minimap's view (3 chunks and the rows
 *  north of it) and the land the scanner reads round it (minimap.js SCAN_RADIUS). */
export const SURROUND_RADIUS = 6;
/** The slowest motion (blocks a tick) that gets an area ahead: walking is 0.22, sprinting 0.28, flying 0.55 and more. */
export const LOOKAHEAD_MIN_SPEED = 0.15;
/** An area moves once the place it should be is this many chunks (either axis) from where it is. */
export const LOOKAHEAD_MOVE_CHUNKS = 2;
/** The fewest ticks between two moves of one area (each one is a load of chunks for the game). */
export const LOOKAHEAD_MIN_TICKS = 10;
/** A player who stopped keeps the area ahead this many ticks, then it goes (the area around stays). */
export const LOOKAHEAD_IDLE_TICKS = 200;
export const LOOKAHEAD_PROPERTY = 'icedfox_atlas:lookahead';
export const LOOKAHEAD_EVENT = 'icedfox_atlas:lookahead';

/** Only an explicit 'off' turns it off. @param {{getDynamicProperty:(id:string)=>unknown}} source @returns {boolean} */
export function lookaheadEnabled(source) {
    try { return source.getDynamicProperty(LOOKAHEAD_PROPERTY) !== 'off'; } catch { return true; }
}
/** Writes of the switch (its only writer: installLookaheadSwitch). */
let writes = 0;
/** The cached reads of the switch answered from the cache and from the property, for /atlas3d:diag (diag.js); `changes` its writes. */
let cachedReads = 0, propertyReads = 0;
export const lookaheadSwitchStats = () => ({ cached: cachedReads, reads: propertyReads, changes: writes });
/** lookaheadEnabled, read again only after a write (the minimap read it every tick); a read that throws is not kept.
 *  @param {{getDynamicProperty:(id:string)=>unknown}} source @returns {() => boolean} */
export function cachedLookaheadEnabled(source) {
    let seen = -1, on = true;
    return () => {
        if (seen === writes) cachedReads++;
        else {
            propertyReads++;
            try { on = source.getDynamicProperty(LOOKAHEAD_PROPERTY) !== 'off'; seen = writes; } catch { on = true; quiet('lookahead switch read'); }
        }
        return on;
    };
}

/** @typedef {'around'|'ahead'} AreaKind */
/** @typedef {{id:string, dimensionId:string, cx:number, cz:number, side:number, tick:number, moved:number}} Area */

/**
 * @param {{manager?:any, enabled?:()=>boolean, report?:(scope:string, error:unknown)=>void}} deps
 *  `manager`: world.tickingAreaManager, or a function that answers it. The game refuses the getter while the scripts load ("Native
 *  property getter [World::tickingAreaManager] cannot be used in early execution", the lab, 2026-11-16): a function is asked at the first
 *  update, and asked again later while it throws. Absent (an engine without it), everything here does nothing.
 */
export function createLookahead({ manager: source, enabled = () => true, report = () => {} }) {
    /** Each player's areas, by `${playerId}|${kind}`. @type {Map<string, Area>} */
    const areas = new Map();
    const stats = { made: 0, moved: 0, removed: 0, full: 0, failed: 0, smaller: 0, leftover: 0 };
    /** The manager once it could be read, and whether it was. @type {any} */
    let manager;
    let resolved = false;
    /** Removes the areas an earlier session left (a world closed with them still there). Nothing is logged here (a join logs nothing in a
     *  release build): the minimap's line every 30 s says the allowance and what was removed (stats). */
    function cleanup() {
        if (!manager) return;
        try {
            for (const area of manager.getAllTickingAreas()) {
                if (!String(area.identifier).startsWith(LOOKAHEAD_PREFIX)) continue;
                manager.removeTickingArea(area.identifier);
                stats.leftover++;
            }
        } catch (error) { report('lookahead clear', error); }
    }
    /** Whether the manager can be used: read on the first call that can read it, the areas of an earlier session removed then. */
    function ready() {
        if (!resolved) {
            try { manager = typeof source === 'function' ? source() : source; }
            catch { return false; } // Early execution: read again at the next update.
            resolved = true;
            cleanup();
        }
        return Boolean(manager);
    }
    /** @param {string} key */
    function remove(key) {
        const area = areas.get(key);
        if (!area) return;
        areas.delete(key);
        try { if (manager.hasTickingArea(area.id)) manager.removeTickingArea(area.id); stats.removed++; }
        catch (error) { report('lookahead remove', error); }
    }
    /** Keeps one area of `side` chunks round chunk (cx, cz): moved when it is LOOKAHEAD_MOVE_CHUNKS off (at most every LOOKAHEAD_MIN_TICKS),
     *  smaller when the pack's allowance does not hold it whole.
     *  @param {string} playerId @param {AreaKind} kind @param {number} cx @param {number} cz @param {number} side
     *  @param {{dimension:any, dimensionId:string, tick:number}} at */
    function keep(playerId, kind, cx, cz, side, { dimension, dimensionId, tick }) {
        const key = `${playerId}|${kind}`, held = areas.get(key);
        if (held && held.dimensionId === dimensionId) {
            held.moved = tick;
            if (Math.max(Math.abs(cx - held.cx), Math.abs(cz - held.cz)) < LOOKAHEAD_MOVE_CHUNKS) return;
            if (tick - held.tick < LOOKAHEAD_MIN_TICKS) return;
        }
        const { min, max } = heightRangeOf(dimension);
        /** The area of `n` chunks round (cx, cz). @param {number} n */
        const box = n => {
            const half = Math.floor(n / 2);
            return { dimension, from: { x: (cx - half) * 16, y: min, z: (cz - half) * 16 },
                to: { x: (cx - half + n) * 16 - 1, y: max - 1, z: (cz - half + n) * 16 - 1 } };
        };
        // The old area goes first: the allowance counts overlapping areas twice.
        remove(key);
        try {
            let n = side;
            while (n > 1 && !manager.hasCapacity(box(n))) n -= 2;
            const options = box(n);
            if (!manager.hasCapacity(options)) { stats.full++; return; }
            if (n < side) stats.smaller++;
            const id = `${LOOKAHEAD_PREFIX}${kind}_${playerId}`;
            areas.set(key, { id, dimensionId, cx, cz, side: n, tick, moved: tick });
            if (held) stats.moved++; else stats.made++;
            // The promise settles when the chunks are loaded; the scanner finds them loaded on its own (isChunkLoaded).
            Promise.resolve(manager.createTickingArea(id, options)).catch(error => {
                stats.failed++;
                if (areas.get(key)?.id === id && areas.get(key)?.tick === tick) areas.delete(key);
                report('lookahead create', error);
            });
        } catch (error) {
            stats.failed++;
            areas.delete(key);
            report('lookahead create', error);
        }
    }
    /**
     * Keeps a player's area around them and, while they move, the one ahead of their motion.
     * @param {string} playerId
     * @param {{dimension:any, dimensionId:string, x:number, z:number, vx:number, vz:number, tick:number}} at the player's place and motion
     *  (blocks a tick) this tick
     */
    function update(playerId, at) {
        if (!ready()) return;
        if (!enabled()) { forget(playerId); return; }
        const { x, z, vx, vz, tick } = at;
        // Around first: it is the view itself, the area ahead takes what the allowance leaves.
        keep(playerId, 'around', Math.floor(x / 16), Math.floor(z / 16), SURROUND_RADIUS * 2 + 1, at);
        const speed = Math.hypot(vx, vz);
        if (speed < LOOKAHEAD_MIN_SPEED || !Number.isFinite(speed)) {
            const ahead = areas.get(`${playerId}|ahead`);
            if (ahead && tick - ahead.moved > LOOKAHEAD_IDLE_TICKS) remove(`${playerId}|ahead`);
            return;
        }
        const reach = LOOKAHEAD_DISTANCE * 16 / speed;
        keep(playerId, 'ahead', Math.floor((x + vx * reach) / 16), Math.floor((z + vz * reach) / 16), LOOKAHEAD_CHUNKS, at);
    }
    /** @param {string} playerId */
    function forget(playerId) {
        if (!manager) return;
        remove(`${playerId}|around`);
        remove(`${playerId}|ahead`);
    }
    return {
        update,
        forget,
        /** Removes every area of this pack, the ones a previous session left included (a world closed with the areas still there). */
        clear() {
            areas.clear();
            if (resolved) cleanup(); else ready();
        },
        /** The counters since the session started, and the chunks the pack's areas hold now. */
        stats: () => {
            let chunks = 0;
            try { chunks = manager ? manager.chunkCount : 0; } catch { chunks = 0; }
            let allowance;
            try { allowance = manager ? manager.maxChunkCount : undefined; } catch { allowance = undefined; }
            return { ...stats, active: areas.size, chunks, available: Boolean(manager), allowance };
        },
    };
}

/** Subscribes the script event that switches the lookahead: 'on' / 'off' set it, anything else flips it; the player is told in chat.
 *  @param {{report?:(scope:string, error:unknown)=>void}} [options] */
export function installLookaheadSwitch({ report } = {}) {
    onPlayerScriptEvent(LOOKAHEAD_EVENT, (player, word) => {
        const next = word === 'on' ? true : word === 'off' ? false : !lookaheadEnabled(world);
        try { world.setDynamicProperty(LOOKAHEAD_PROPERTY, next ? 'on' : 'off'); }
        catch (error) { report?.('lookahead switch', error); return false; }
        finally { writes++; }
        tell(player, next ? 'lookahead_on' : 'lookahead_off');
        debugEvent('switch lookahead', () => `lookahead ${next ? 'on' : 'off'}`, true);
        return true;
    });
}
