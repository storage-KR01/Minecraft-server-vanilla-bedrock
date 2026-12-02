// Records player deaths as map markers. The markers are the per-player `deaths` list of
// places.js (the last eight deaths, newest last): the minimap draws each one
// as a skull, and the compass bar reads the same list.
/** @typedef {import('@minecraft/server').Player} Player */
/** @typedef {import('./places.js').Place} Place */

/**
 * Subscribes to player deaths. Nothing is scanned or polled: one small write per death.
 * @param {object} deps
 * @param {{afterEvents: Pick<import('@minecraft/server').WorldAfterEvents, 'entityDie'>}} deps.world
 * @param {{rememberDeath: (player: Player, place: Place) => boolean}} deps.places the death list owner (places.js)
 * @param {(player: Player) => void} [deps.refresh] repaints the map markers after a recorded death
 * @param {(scope: string, error: unknown) => void} [deps.report]
 */
export function installDeathMarkers({ world, places, refresh, report = () => {} }) {
    world.afterEvents.entityDie.subscribe(({ deadEntity }) => {
        if (deadEntity.typeId !== 'minecraft:player') return;
        const player = /** @type {Player} */ (deadEntity);
        try {
            const { x, y, z } = player.location;
            if (![x, y, z].every(Number.isFinite)) throw new Error('Death position unavailable');
            const recorded = places.rememberDeath(player, {
                x: Math.floor(x), y: Math.floor(y), z: Math.floor(z),
                dimension: player.dimension.id, icon: 'death',
            });
            if (!recorded) throw new Error('Death marker save failed');
            refresh?.(player);
        } catch (error) {
            report('death marker', error);
        }
    }, { entityTypes: ['minecraft:player'] });
}
