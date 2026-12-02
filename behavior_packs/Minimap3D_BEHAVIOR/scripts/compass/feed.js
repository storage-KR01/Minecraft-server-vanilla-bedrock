// Feeds the compass bar: where the viewer looks and which places matter to them: the saved places of the map
// (each with the marker of its own icon: the home, the chest, the star, the diamond, the heart or the mark; the ones the player hid are left out) and the last death that is not hidden, pinned. Mobs never reach the bar. The
// place lists come from a store that is costly to read (a parsed dynamic property), so they are cached per player;
// bearings and distances are recomputed from the viewer on every bar.
import { MARKER_KINDS, headingOf, composeBar, encodeBar, markerTargets } from './bar.js';
import { snapshot } from '../atlas/snapshot.js';
import { isHidden, placeIcon } from '../atlas/places.js';

/** @typedef {import('@minecraft/server').Player} Player */
/** @typedef {import('./bar.js').Marker} Marker */
/** @typedef {import('./bar.js').MarkerKind} MarkerKind */
/** @typedef {{readPlaces:(player:Player)=>import('../atlas/places.js').Place[], readDeaths:(player:Player)=>import('../atlas/places.js').Place[], placesRevision?:(playerId:string)=>number}} PlaceSource
 *  `placesRevision` counts the writes to a player's lists: a new value ends the cache window at once (a death recorded or retired, a marks reset). */
/** Ticks a place snapshot is reused when nothing was written: places change when the player marks the map, a few times per session. */
export const PLACES_CACHE_TICKS = 40;

/** The bar's marker of a place icon: its own tile, or the mark for an icon the bar has no tile for (the mine, the farm, the village
 *  and the portal of the Atlas book, drawn on the map with the game's own pictures). @param {string} icon @returns {MarkerKind} */
export const markerKind = icon => /** @type {MarkerKind} */ (MARKER_KINDS.includes(icon) ? icon : 'mark');

/** @param {unknown} entry @returns {entry is {x:number,z:number,dimension:string,icon?:string,hidden?:boolean}} */
function usable(entry) {
    if (!entry || typeof entry !== 'object') return false;
    const place = /** @type {Record<string,unknown>} */ (entry);
    return Number.isFinite(place.x) && Number.isFinite(place.z) && typeof place.dimension === 'string';
}

/** @param {{now:()=>number,places:PlaceSource}} deps */
export function createCompassFeed({ now, places }) {
    /** @type {Map<string,{tick:number,dimension:string,revision:number,spanish:boolean,markers:Marker[],signature:string}>} */ const cache = new Map();
    /** The last bar per player and what it was built from: the heading, the block position, the dimension and the
     *  markers. A player standing still is served the same string without composing the bar again (distances may lag
     *  by under a block until the next block is crossed).
     *  @type {Map<string,{key:string,bar:string}>} */
    const bars = new Map();
    const stats = { built: 0 };
    /** @param {Player} player @param {string} dimension @returns {Marker[]} */
    function markersOf(player, dimension) {
        const tick = now(), cached = cache.get(player.id), revision = places.placesRevision?.(player.id) ?? 0;
        if (cached && cached.dimension === dimension && cached.revision === revision && tick - cached.tick < PLACES_CACHE_TICKS) return cached.markers;
        /** @type {Marker[]} */ const markers = [];
        // Places are re-read on a timer; an unchanged list keeps its signature, so the bar memo survives the refresh.
        try {
            const saved = places.readPlaces(player);
            if (Array.isArray(saved))
                for (const place of saved)
                    if (usable(place) && !isHidden(place)) markers.push({ x: place.x, z: place.z, dimension: place.dimension, kind: markerKind(placeIcon(place.icon)) });
        } catch { /* A store that is not ready or a player in transit: no places this round. */ }
        try {
            const deaths = places.readDeaths(player);
            const latest = Array.isArray(deaths) ? deaths.filter(death => !isHidden(death)).at(-1) : undefined;
            if (usable(latest)) markers.push({ x: latest.x, z: latest.z, dimension: latest.dimension, kind: 'death' });
        } catch { /* Same: the bar is drawn without the death marker. */ }
        const signature = markers.map(marker => `${marker.x},${marker.z},${marker.kind}`).join(';');
        let spanish = false;
        try { spanish = /^es(?:[-_]|$)/i.test(player.clientSystemInfo?.locale ?? ''); } catch { /* Older clients fall back to W. */ }
        cache.set(player.id, { tick, dimension, revision, markers, signature, spanish });
        return markers;
    }
    /** The subtitle text for a player right now. @param {Player} player @returns {string} */
    function barFor(player) {
        const now = snapshot(player);
        const heading = headingOf(now.rotationY), dimension = now.dimensionId, location = now.location;
        const markers = markersOf(player, dimension);
        const spanish = cache.get(player.id)?.spanish ?? false;
        const key = `${spanish}|${heading}|${dimension}|${Math.floor(location.x)}|${Math.floor(location.z)}|${cache.get(player.id)?.signature ?? ''}`;
        const last = bars.get(player.id);
        if (last !== undefined && last.key === key) return last.bar;
        const bar = encodeBar(composeBar(heading, markerTargets({ location, heading, dimension, markers }), spanish));
        stats.built++;
        bars.set(player.id, { key, bar });
        return bar;
    }
    return { barFor, stats: () => ({ ...stats }), forget: (/** @type {string} */ playerId) => { cache.delete(playerId); bars.delete(playerId); } };
}
