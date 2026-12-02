// What the HUD notices announce (0.8.3.27): every biome a player enters for the first time (a banner that also counts how many of
// the game's biomes they have found), arriving at one of their saved places, a place saved, and the death marker after a respawn
// (toasts). The rules are pure functions; installDiscoveries wires them to the game with two light intervals.
import { BIOME_TOTAL, biomeName, biomeText } from '../compass/info.js';
import { isHidden, placeIcon, placeName } from '../atlas/places.js';
import { snapshot } from '../atlas/snapshot.js';
import { playersNow } from '../atlas/players-tick.js';
import { guard } from '../atlas/diag.js';

/** The biomes a player has found, by English name (compass/info.js biomeText: each biome once, whatever id the game used); the
 *  notice names them in the player's language. */
export const BIOMES_PROPERTY = 'icedfox_atlas:biomes_v1';
export const BIOME_CHECK_TICKS = 20;
export const ARRIVAL_CHECK_TICKS = 10;
/** A place counts as reached within this many blocks across (and 12 up or down); the player must go this far away for it to count again. */
export const ARRIVE_RADIUS = 5;
export const LEAVE_RADIUS = 24;
const ARRIVE_HEIGHT = 12;

/** The biomes a player has found; a missing or damaged property is an empty list. @param {any} player @returns {string[]} */
export function readBiomes(player) {
  try {
    const raw = player.getDynamicProperty(BIOMES_PROPERTY);
    if (typeof raw !== 'string') return [];
    const list = JSON.parse(raw);
    return Array.isArray(list) ? list.filter(name => typeof name === 'string' && name.length > 0 && name.length <= 64) : [];
  } catch { return []; }
}

/**
 * The discovery a biome id makes, or undefined when it is not new (or has no name).
 * @param {readonly string[]} known @param {string | undefined} id
 * @returns {{ name: any, key: string, known: string[], count: number, total: number } | undefined} `name` is the biome's name as a message
 */
export function biomeDiscovery(known, id) {
  const key = typeof id === 'string' ? biomeText(id) : undefined;
  if (!key || known.includes(key)) return undefined;
  const next = [...known, key];
  return { name: biomeName(/** @type {string} */ (id)), key, known: next, count: next.length, total: Math.max(BIOME_TOTAL, next.length) };
}

/** @param {{ name: any, count: number, total: number }} found @returns {import('./notice-wire.js').Notice} */
export function biomeNotice(found) {
  return { kind: 'v', icon: 'biome', text: [{ translate: 'icedfox_atlas.notice.biome_title' }, { text: '\n' },
    { translate: 'icedfox_atlas.notice.biome', with: { rawtext: [found.name, { text: String(found.count) }, { text: String(found.total) }] } }] };
}

/** @param {{ icon?: string, label?: string, x: number, y: number, z: number }} place @returns {import('./notice-wire.js').Notice} */
export function placeSavedNotice(place) {
  return { kind: 's', icon: placeIcon(place.icon), text: [{ translate: 'icedfox_atlas.notice.place_saved' }, { text: '\n' },
    placeName(place), { text: `  ${Math.floor(place.x)} ${Math.floor(place.y)} ${Math.floor(place.z)}` }] };
}

/** @param {{ icon?: string, label?: string }} place @returns {import('./notice-wire.js').Notice} */
export function arrivalNotice(place) {
  return { kind: 'i', icon: placeIcon(place.icon), text: [{ translate: 'icedfox_atlas.notice.arrived' }, { text: '\n' }, placeName(place)] };
}

/** @param {{ x: number, y: number, z: number }} death @returns {import('./notice-wire.js').Notice} */
export function deathNotice(death) {
  return { kind: 'e', icon: 'death', text: [{ translate: 'icedfox_atlas.notice.death' }, { text: '\n' },
    { translate: 'icedfox_atlas.notice.death_at', with: [String(Math.floor(death.x)), String(Math.floor(death.y)), String(Math.floor(death.z))] }] };
}

/**
 * Which saved places each player has just reached. The first look after a join or a dimension change only notes where the
 * player already is (standing at home on join is no arrival); a place counts again once the player went LEAVE_RADIUS away.
 */
export function createArrivals() {
  /** @type {Map<string, { dimension: string, near: Set<string> }>} */
  const players = new Map();
  /** @param {any} place */
  const keyOf = place => `${Math.floor(place.x)}|${Math.floor(place.y)}|${Math.floor(place.z)}`;
  return {
    /**
     * @param {string} playerId @param {{ x: number, y: number, z: number }} at @param {string} dimension
     * @param {readonly any[]} places the player's saved places (hidden ones never count)
     * @returns {any[]} the places reached now
     */
    update(playerId, at, dimension, places) {
      let state = players.get(playerId);
      const seeding = !state || state.dimension !== dimension;
      if (seeding) { state = { dimension, near: new Set() }; players.set(playerId, state); }
      const reached = [];
      for (const place of places) {
        if (place.dimension !== dimension || isHidden(place)) continue;
        const key = keyOf(place), across = Math.hypot(place.x - at.x, place.z - at.z);
        if (across <= ARRIVE_RADIUS && Math.abs(place.y - at.y) <= ARRIVE_HEIGHT) {
          if (!state.near.has(key)) { state.near.add(key); if (!seeding) reached.push(place); }
        } else if (across > LEAVE_RADIUS) state.near.delete(key);
      }
      return reached;
    },
    /** @param {string} playerId */
    forget: playerId => players.delete(playerId),
  };
}

/**
 * Failures go to `report`, the add-on's rate-limited reporter (atlas/report.js), every time: it holds back the repeats itself.
 * @param {{ system: any, world: any, places: { readPlaces: (player: any) => any[] },
 *   notices: { toast: Function, banner: Function }, report?: (scope: string, error: unknown) => void }} deps
 */
export function installDiscoveries({ system, world, places, notices, report = () => {} }) {
  /** @type {Map<string, string[]>} */
  const biomes = new Map();
  const arrivals = createArrivals();
  /** Players who died and have not respawned yet, with where they died (undefined when it could not be read).
   *  @type {Map<string, { x: number, y: number, z: number } | undefined>} */
  const dead = new Map();

  system.runInterval(guard('biome discovery tick', () => {
    for (const player of playersNow(world, system)) {
      try {
        if (dead.has(player.id)) continue;
        let id;
        try { const here = snapshot(player); id = here.dimension.getBiome(here.location)?.id; } catch { continue; }
        const known = biomes.get(player.id) ?? readBiomes(player);
        biomes.set(player.id, known);
        const found = biomeDiscovery(known, id);
        if (!found) continue;
        player.setDynamicProperty(BIOMES_PROPERTY, JSON.stringify(found.known));
        biomes.set(player.id, found.known);
        notices.banner(player, biomeNotice(found));
      } catch (error) { report('biome discovery', error); }
    }
  }, report), BIOME_CHECK_TICKS);

  system.runInterval(guard('arrivals tick', () => {
    for (const player of playersNow(world, system)) {
      try {
        if (dead.has(player.id)) continue;
        const here = snapshot(player);
        for (const place of arrivals.update(player.id, here.location, here.dimensionId, places.readPlaces(player))) notices.toast(player, arrivalNotice(place));
      } catch (error) { report('arrivals', error); }
    }
  }, report), ARRIVAL_CHECK_TICKS);

  // The toast names this death's own place, read as it happens: the newest saved death is the one before when this one could not be
  // saved (atlas/deaths.js), and the toast named that one.
  world.afterEvents.entityDie.subscribe(guard('death notice', ({ deadEntity }) => {
    if (deadEntity.typeId !== 'minecraft:player') return;
    let at;
    try {
      const { x, y, z } = deadEntity.location;
      if ([x, y, z].every(Number.isFinite)) at = { x, y, z };
    } catch { /* no place: no toast */ }
    dead.set(deadEntity.id, at);
  }, report), { entityTypes: ['minecraft:player'] });
  world.afterEvents.playerSpawn.subscribe(guard('death notice', ({ player, initialSpawn }) => {
    if (initialSpawn || !dead.has(player.id)) return;
    const at = dead.get(player.id);
    dead.delete(player.id);
    try { if (at) notices.toast(player, deathNotice(at)); } catch (error) { report('death notice', error); }
  }, report));
  world.afterEvents.playerLeave.subscribe(guard('discoveries leave', ({ playerId }) => { biomes.delete(playerId); arrivals.forget(playerId); dead.delete(playerId); }, report));
}
