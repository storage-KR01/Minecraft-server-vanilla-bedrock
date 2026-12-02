// The map runtime. Owns the script events and the block-edit invalidation of the corner minimap. Everything visual is rebuildable
// from the chunk store, so a reload never loses terrain.
import { tickProfile } from './tick-profile.js';
import { system, world } from '@minecraft/server';
import { ENTITY_RANGE, createMinimap } from './minimap.js';
import { forgetMinimapSetting, installMinimapSwitch, recoverMinimap } from './settings.js';
import { clearMarks, isHidden, placeIcon, placesRevision, readDeaths, readPlaces } from './places.js';
import { snapshot, forgetSnapshot } from './snapshot.js';
import { playersNow } from './players-tick.js';
import { layerEntityFilter, selectEntityMarkers } from './entity-icons.js';
import { CHUNK, heightOf, indexOf } from './raster.js';
import { UNKNOWN_HEIGHT, surfaceLayer } from './scan.js';
import { tell } from './chat.js';
import { onPlayerScriptEvent } from './script-events.js';
import { installTintSwitch } from './tint.js';
import { installLookaheadSwitch } from './lookahead.js';
import { dropLegacyHudStyle } from './style.js';
import { LOG_TAG } from './log.js';
import { guard, quiet } from './diag.js';
import { forgetMapLayers, mapLayers, visibleMarkers } from '../book/book-settings.js';

// The Atlas book saves and deletes places one at a time (book/book-cards.js, atlas/places.js); the reset is how a player drops every one of them at once.
// It resets every marker of the player: the saved places and the death markers.
export const MARKS_RESET_EVENT = 'icedfox_atlas:marks_reset';
/** Drops every marker of one player, the saved places and the death markers, and tells them in chat. The compass reads the lists
 *  again at once and the map on its next paint (both follow the places revision). The script event and `/atlas3d:marks_reset` both come here.
 *  @param {import('@minecraft/server').Player} player */
export function resetMarks(player) {
    const { ok } = clearMarks(player);
    tell(player, ok ? 'marks_reset' : 'marks_reset_failed');
}
/** A block edit this many blocks or nearer to a player (on each axis) is stale on that player's layer too: the reach of their maps. */
export const EDIT_REACH = 160;
/** The nearby-entity query is throttled: a moving player repaints the minimap
 *  every couple of ticks, but `getEntities` walks every loaded entity, so its
 *  result is cached per player for this many ticks (0.5 s). The dots may lag
 *  the real entities by at most the TTL, which is invisible at minimap scale;
 *  a dimension change refreshes immediately. */
// 4 since 2026-11-20 (10 before; the user: "los iconos de los mobs y entidades aparecen un poco más lento"): the entities cost about
// 0.02 ms a tick in the user's log at 2 reads a second.
export const ENTITY_CACHE_TICKS = 4;
/** Entity types the minimap never queries: dropped items, XP orbs and arrows are transient clutter, not creatures.
 *  Vanilla ids only; a pack that wants more exclusions can extend the list. */
export const EXCLUDED_ENTITY_TYPES = Object.freeze(['minecraft:item', 'minecraft:xp_orb', 'minecraft:arrow']);
/** The query's own copy of the exclusions, built once instead of per query. */
const EXCLUDE_TYPES = [...EXCLUDED_ENTITY_TYPES];
/** The saved places and deaths are parsed from two dynamic properties. The parsed markers are cached per player and
 *  reused while no write went through places.js (placesRevision) and refreshMarkers was not called, re-read at most
 *  this often as a guard against a write that bypassed the module. */
export const PLACE_MARKER_CACHE_TICKS = 100;
/** What a development build attaches to the runtime (dev/index.js fills it in; the release build leaves it empty). With no hooks the
 *  runtime takes no timestamps, keeps no meters, does no diagnosis bookkeeping and logs no health line on a join.
 *  @typedef {object} DevHooks
 *  @property {import('./minimap.js').TickTiming} [timing] the minimap's section meters
 *  @property {{record:(ms:number)=>void}} [tickMeter] receives the wall time of the runtime's whole tick
 *  @property {(playerId:string)=>string|undefined} [lastBar] handed to the development tools by main.js (the compass subtitle a
 *  player last received); the runtime itself does not read it */
/** @param {object} deps
 *  @param {ReturnType<import('./actionbar.js').createActionBarBus>} deps.actionBar
 *  @param {(player:import('@minecraft/server').Player)=>{x:number,z:number,dimension:string}|null|undefined} [deps.readBase]
 *  optional source of one extra base marker per player; the default draws none
 *  @param {(scope:string, error:unknown)=>void} deps.report
 *  @param {typeof import('./minimap.js').JOIN_WARMUP|null} [deps.warmup] the minimap's join warm-up (null: none, for tests)
 *  @param {DevHooks} [deps.dev] development meters (see DevHooks); absent in the release build
 *  @param {ReturnType<typeof import('./startup.js').createStartup>} [deps.startup] the startup window shared with the compass (atlas/startup.js); absent: no staging (tests of the steady state)
 *  @param {import('./saved-keys.js').SavedKeys} [deps.savedKeys] the index of the world's saved ids the store keeps current (absent: one of its own) */
export function createAtlasMap({ actionBar, readBase = () => null, report, warmup, dev, startup, savedKeys }) {
    /** @param {import('@minecraft/server').Player} player @returns {import('./view.js').Marker[]} */
    function markers(player) {
        const dimension = snapshot(player).dimensionId;
        const now = system.currentTick, revision = placesRevision(player.id);
        let cached = placeMarkers.get(player.id);
        if (!cached || cached.dimension !== dimension || cached.revision !== revision || now - cached.tick >= PLACE_MARKER_CACHE_TICKS) {
            /** @type {import('./view.js').Marker[]} */
            const saved = [];
            for (const place of readPlaces(player)) {
                if (place.dimension === dimension && !isHidden(place)) saved.push({ x: place.x, z: place.z, icon: placeIcon(place.icon), stamp: 'place' });
            }
            for (const death of readDeaths(player)) {
                if (death.dimension === dimension && !isHidden(death)) saved.push({ x: death.x, z: death.z, stamp: 'death-x' });
            }
            cached = { tick: now, dimension, revision, markers: saved };
            placeMarkers.set(player.id, cached);
        }
        /** @type {import('./view.js').Marker[]} */
        const list = cached.markers.slice();
        // A faulty readBase must never abort the whole repaint. The base is the player's bed (0.8.3.27): a place stamp of its own,
        // so it also gets a rim pin, and the places layer shows or hides it.
        try {
            const base = readBase(player);
            if (base && base.dimension === dimension) list.push({ x: base.x, z: base.z, icon: 'bed', stamp: 'place' });
        } catch {
            quiet('map base marker');
            // Draw the terrain without the base marker.
        }
        return list;
    }
    /** @type {Map<string,{tick:number,dimension:string,revision:number,markers:import('./view.js').Marker[]}>} */
    const placeMarkers = new Map();
    /** Live entities around the player: the nearest
     *  twelve icon-eligible ones as 3x3 mob portraits,
     *  the rest as one-cell dots, no names, capped so a crowded area never
     *  floods the grid (see selectEntityMarkers). The finished
     *  markers are cached per player for ENTITY_CACHE_TICKS: two paints inside
     *  the window share one `getEntities` call (the map repaints far more often
     *  than the world changes at that scale).
     *  @type {Map<string,{tick:number,dimension:string,markers:import('./view.js').Marker[]}>} */
    const entityCache = new Map();
    /** The entity filter of the layer the viewer's minimap draws (feedback G4): the surface
     *  layer compares against the stored surface height of the entity's column (RAM-only
     *  peek), a cave layer against the viewer's own level.
     *  @param {import('@minecraft/server').Player} player */
    function onVisibleLayer(player) {
        const layerY = minimap.layerOf(player);
        const now = snapshot(player);
        const dimensionId = now.dimensionId;
        return layerEntityFilter({
            surface: layerY >= surfaceLayer(now.dimension),
            playerY: now.location.y,
            heightAt: (x, z) => {
                const bx = Math.floor(x), bz = Math.floor(z);
                const raster = minimap.store.peek(dimensionId, layerY, Math.floor(bx / CHUNK), Math.floor(bz / CHUNK));
                if (!raster) return undefined;
                const height = heightOf(raster.heights[indexOf(((bx % CHUNK) + CHUNK) % CHUNK, ((bz % CHUNK) + CHUNK) % CHUNK)]);
                // Unscanned columns store the UNKNOWN_HEIGHT sentinel: that is no surface to compare against.
                return height === undefined || height >= UNKNOWN_HEIGHT ? undefined : height;
            },
        });
    }
    /** @param {import('@minecraft/server').Player} player @returns {import('./view.js').Marker[]} */
    function entityMarkers(player) {
        const now = system.currentTick;
        const current = snapshot(player);
        const dimension = current.dimensionId;
        const cached = entityCache.get(player.id);
        if (cached && cached.dimension === dimension && now - cached.tick < ENTITY_CACHE_TICKS) return cached.markers;
        /** @type {import('./view.js').Marker[]} */
        const list = [];
        const began = Date.now();
        try {
            const location = current.location;
            const entities = current.dimension.getEntities({
                maxDistance: ENTITY_RANGE,
                location,
                closest: 49,
                excludeTypes: EXCLUDE_TYPES,
            });
            list.push(...selectEntityMarkers(entities, location, player.id, () => undefined, onVisibleLayer(player)));
        } catch (error) {
            report('map entities', error);
        }
        // A native query over every loaded entity and their properties: inside the paint that asked for it (tick-profile.js).
        tickProfile.within('mobs', Date.now() - began);
        entityCache.set(player.id, { tick: now, dimension, markers: list });
        return list;
    }
    /** What a map of this player shows over its terrain (the minimap and the live map): the saved places, deaths and bed, and the mobs,
     *  as the layers of the Atlas book's Settings tab say; hidden mobs are not even queried.
     *  @param {import('@minecraft/server').Player} player @returns {import('./view.js').Marker[]} */
    const markersOf = player => {
        const layers = mapLayers(player);
        return visibleMarkers(layers, markers(player), layers.mobs ? entityMarkers(player) : []);
    };
    const minimap = createMinimap({
        warmup, timing: dev?.timing, startup, savedKeys,
        actionBar, report, markersOf,
        pinsOf: player => mapLayers(player).pins,
    });
    /** The chunks invalidated this tick (`dimension|layer|cx|cz`): an explosion breaks hundreds of blocks of a few chunks at once, and
     *  each invalidation restarts the scanner's bookkeeping. Cleared on the next tick, so a later edit is never dropped (the scanner may
     *  have completed the first one by then). */
    const invalidated = new Set();
    let invalidatedTick = -1;
    /** An edited chunk is stale on every layer a map may draw there: the surface, and the layer of each player near it (a cave band:
     *  a crater or a mined tunnel in a cave shows on that cave's map). Every other layer keys its own raster and stays valid. The
     *  players' layers are their cached ones: nothing probes the world for every block of a fast break, place or explosion burst.
     *  @param {import('@minecraft/server').Block|undefined} block @param {import('@minecraft/server').Player} [player] */
    function invalidate(block, player) {
        if (!block) return;
        try {
            const tick = system.currentTick;
            if (tick !== invalidatedTick) { invalidated.clear(); invalidatedTick = tick; }
            const dimension = block.dimension, dimensionId = dimension.id;
            const cx = Math.floor(block.x / CHUNK), cz = Math.floor(block.z / CHUNK);
            const layers = new Set([surfaceLayer(dimension)]);
            for (const near of player ? [player] : playersNow(world, system)) {
                const snap = snapshot(near);
                if (snap.dimensionId === dimensionId && Math.abs(snap.location.x - block.x) <= EDIT_REACH && Math.abs(snap.location.z - block.z) <= EDIT_REACH) {
                    layers.add(minimap.layerOf(near));
                }
            }
            for (const layerY of layers) {
                const key = `${dimensionId}|${layerY}|${cx}|${cz}`;
                if (invalidated.has(key)) continue;
                invalidated.add(key);
                minimap.store.invalidate(dimensionId, layerY, cx, cz);
            }
        } catch (error) {
            report('invalidate', error);
        }
    }
    function install() {
        // A development build logs one bounded snapshot per join, using the existing renderer/scanner: the only map health line of a
        // session. The release build (no dev hooks) writes nothing per join; errors still go through `report`.
        // A successful send is not proof that the RP drew its font on screen.
        const healthTimers = new Map();
        const healthLogged = new Set();
        const logHealth = dev?.tickMeter !== undefined;
        const scheduleHealth = (/** @type {import('@minecraft/server').Player} */ player) => {
            if (!logHealth || healthTimers.has(player.id) || healthLogged.has(player.id)) return;
            healthTimers.set(player.id,system.runTimeout(() => {
                healthTimers.delete(player.id);
                if (!player.isValid) return;
                healthLogged.add(player.id);
                try { console.warn(`${LOG_TAG} map health `+JSON.stringify({phase:'join',...minimap.health(player)})); }
                catch (error) { report('map health',error); }
            },100));
        };
        const join = (/** @type {import('@minecraft/server').Player} */ player) => {
            try { recoverMinimap(player); dropLegacyHudStyle(player); scheduleHealth(player); }
            catch(error) { report('minimap recovery',error); }
        };
        world.afterEvents.worldLoad.subscribe(guard('minimap world load', () => {for(const player of world.getAllPlayers())join(player);}, report));
        world.afterEvents.playerSpawn.subscribe(({player,initialSpawn}) => {
            if (!initialSpawn) return;
            join(player);
            try { minimap.primeJoin(player); } catch (error) { report('minimap join origin',error); }
        });
        // Wall time of the map's own tick work, reported by /scriptevent icedfox_atlas:bench in a development build; no hooks, no timestamps.
        const tickMeter = dev?.tickMeter;
        system.runInterval(() => {
            const started = tickMeter ? Date.now() : 0;
            try {
                minimap.tick();
            } catch (error) {
                report('minimap tick', error);
            }
            if (tickMeter) tickMeter.record(Date.now() - started);
        }, 1);
        onPlayerScriptEvent(MARKS_RESET_EVENT, player => resetMarks(player));
        // This is the last point at which Bedrock can persist a short session's pending terrain.
        system.beforeEvents?.shutdown?.subscribe(guard('store checkpoint', () => minimap.store.checkpoint(), report));
        world.afterEvents.playerLeave.subscribe(guard('minimap leave', ({ playerId }) => {
            const timer=healthTimers.get(playerId);if(timer!==undefined)system.clearRun(timer);
            healthTimers.delete(playerId);healthLogged.delete(playerId);
            actionBar.forget(playerId);
            entityCache.delete(playerId);
            placeMarkers.delete(playerId);
            forgetSnapshot(playerId);
            forgetMinimapSetting(playerId);
            forgetMapLayers(playerId);
            minimap.forget(playerId);
        }, report));
        world.afterEvents.playerPlaceBlock.subscribe(({ block, player }) => invalidate(block, player));
        world.afterEvents.playerBreakBlock.subscribe(({ block, player }) => invalidate(block, player));
        world.afterEvents.blockExplode.subscribe(({ block }) => invalidate(block));
        installTintSwitch({ report });
        installLookaheadSwitch({ report });
        installMinimapSwitch({ report });
    }
    /** @param {import('@minecraft/server').Player} player */
    function refreshMarkers(player) { placeMarkers.delete(player.id); minimap.refreshMarkers(player); }
    return { install, minimap, markers, entityMarkers, markersOf, refreshMarkers,
        /** The health report of /atlas3d:diag (atlas/diag.js, minimap-log.js). */
        diag: { report: () => minimap.diag() } };
}
