// Retires a death marker once the player it belongs to has come back for their things: alive, in the dimension of the
// death, within DEATH_VISIT_RADIUS blocks of the death spot (3D distance). Bedrock has no event for "these items are
// yours", so walking over the spot is the trigger. Only the owner's own list is ever touched: another player standing on
// the spot clears nothing.
//
// Cost: one sweep every DEATH_VISIT_INTERVAL ticks. A player without saved deaths costs nothing (their list is cached, see
// below, and no location is read). A player with deaths reads the per-tick snapshot (shared with the minimap, so usually no
// extra native read); the health component is read only when a death is within reach, i.e. a few times in a session.
import { snapshot } from './snapshot.js';
import { playersNow } from './players-tick.js';
import { guard } from './diag.js';

/** @typedef {import('@minecraft/server').Player} Player */
/** @typedef {import('./places.js').Place} Place */
export const DEATH_VISIT_RADIUS = 3;
/** Ticks between two sweeps (0.5 s): a marker that lingers half a second after the player arrives is invisible, a sweep every
 *  tick would be pure waste. */
export const DEATH_VISIT_INTERVAL = 10;
/** The cached list of a player is re-read at most this often when no write went through places.js (a guard against a write that
 *  bypassed the module, as in runtime.js). */
export const DEATH_LIST_CACHE_TICKS = 100;

/** @param {object} deps
 *  @param {Pick<typeof import('@minecraft/server').world, 'getAllPlayers'|'afterEvents'>} deps.world
 *  @param {Pick<typeof import('@minecraft/server').system, 'runInterval'|'currentTick'>} deps.system
 *  @param {{readDeaths:(player:Player)=>Place[], placesRevision:(playerId:string)=>number, removeDeathsNear:(player:Player, at:{x:number,y:number,z:number}, dimension:string, radius?:number)=>number}} deps.places
 *  @param {(player:Player)=>void} [deps.refresh] repaints the map and compass markers after a death was retired
 *  @param {(scope:string, error:unknown)=>void} [deps.report] */
export function installDeathVisits({ world, system, places, refresh, report = () => {} }) {
    /** The saved deaths per player, valid for one places.js revision. @type {Map<string,{revision:number, tick:number, deaths:Place[]}>} */
    const known = new Map();
    /** @param {Player} player @returns {Place[]} */
    function deathsOf(player) {
        const revision = places.placesRevision(player.id), tick = system.currentTick;
        const cached = known.get(player.id);
        if (cached && cached.revision === revision && tick - cached.tick < DEATH_LIST_CACHE_TICKS) return cached.deaths;
        const deaths = places.readDeaths(player);
        known.set(player.id, { revision, tick, deaths });
        return deaths;
    }
    /** A dead player lies on the death spot until they respawn: only a positive health value proves they are alive.
     *  @param {Player} player */
    function alive(player) {
        const health = /** @type {{currentValue?:number}|undefined} */ (player.getComponent('minecraft:health'));
        return typeof health?.currentValue === 'number' && health.currentValue > 0;
    }
    system.runInterval(guard('death visit sweep', () => {
        for (const player of playersNow(world, system)) {
            try {
                const deaths = deathsOf(player);
                if (deaths.length === 0) continue;
                const now = snapshot(player), here = now.location, dimension = now.dimensionId;
                const reach = deaths.some(death => death.dimension === dimension
                    && (death.x - here.x) ** 2 + (death.y - here.y) ** 2 + (death.z - here.z) ** 2 <= DEATH_VISIT_RADIUS ** 2);
                if (!reach || !alive(player)) continue;
                const removed = places.removeDeathsNear(player, here, dimension, DEATH_VISIT_RADIUS);
                if (removed < 0) throw new Error('Death marker save failed');
                if (removed > 0) refresh?.(player);
            } catch (error) {
                report('death visit', error);
            }
        }
    }, report), DEATH_VISIT_INTERVAL);
    world.afterEvents.playerLeave.subscribe(guard('death visit leave', ({ playerId }) => { known.delete(playerId); }, report));
}
