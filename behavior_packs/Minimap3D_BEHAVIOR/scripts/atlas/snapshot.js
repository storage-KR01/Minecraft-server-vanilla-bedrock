// One read of each player member per game tick. Every `player.location`, `player.dimension`, `getRotation()` and
// `isSneaking` crosses the engine boundary, and the minimap scanner, the painter, the marker sources and the compass
// all asked for the same values several times a tick (~17 native reads per idle player-tick). Script code runs
// between game ticks, so a value read once is the value for the whole tick: the snapshot reads each member on first
// use and keeps it until the tick changes. Members nobody asks for this tick are never read.
import { system } from '@minecraft/server';

/** @typedef {import('@minecraft/server').Player} Player */
/** @typedef {import('@minecraft/server').Vector3} Vector3 */

export class PlayerSnapshot {
    /** @param {Player} player @param {number} tick */
    constructor(player, tick) {
        this.player = player;
        this.tick = tick;
        /** @type {Vector3|undefined} */ this.cachedLocation = undefined;
        /** @type {import('@minecraft/server').Dimension|undefined} */ this.cachedDimension = undefined;
        /** @type {number|undefined} */ this.cachedRotationY = undefined;
        /** @type {boolean|undefined} */ this.cachedSneaking = undefined;
        /** @type {boolean|undefined} */ this.cachedInWater = undefined;
        /** @type {string|undefined} */ this.cachedDimensionId = undefined;
    }
    /** @returns {Vector3} */
    get location() {
        return this.cachedLocation ??= this.player.location;
    }
    /** @returns {import('@minecraft/server').Dimension} */
    get dimension() {
        return this.cachedDimension ??= this.player.dimension;
    }
    /** @returns {string} */
    get dimensionId() {
        return this.cachedDimensionId ??= this.dimension.id;
    }
    /** The yaw; a throwing read is not cached, so the caller's own error handling still sees it. @returns {number} */
    get rotationY() {
        return this.cachedRotationY ??= this.player.getRotation().y;
    }
    /** The crouch flag; an API without the property reads as standing. @returns {boolean} */
    get sneaking() {
        if (this.cachedSneaking === undefined) {
            try {
                this.cachedSneaking = this.player.isSneaking === true;
            } catch {
                this.cachedSneaking = false;
            }
        }
        return this.cachedSneaking;
    }
    /** In water (the automatic border colour, minimap and compass); a read that throws is dry. @returns {boolean} */
    get inWater() {
        if (this.cachedInWater === undefined) try { this.cachedInWater = this.player.isInWater === true; } catch { this.cachedInWater = false; }
        return this.cachedInWater;
    }
}

/** @type {Map<string, PlayerSnapshot>} */
const snapshots = new Map();

/** The snapshot of a player for the current tick. @param {Player} player @returns {PlayerSnapshot} */
export function snapshot(player) {
    const tick = system.currentTick;
    let entry = snapshots.get(player.id);
    if (entry === undefined || entry.tick !== tick || entry.player !== player) {
        entry = new PlayerSnapshot(player, tick);
        snapshots.set(player.id, entry);
    }
    return entry;
}

/** Drops a player who left. @param {string} playerId */
export function forgetSnapshot(playerId) {
    snapshots.delete(playerId);
}
