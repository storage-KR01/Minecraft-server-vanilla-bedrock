// Light beams over the saved places (and the deaths, when their layer is shown), Atlas's own marker in the world: a tall thin
// column of light that only its owner sees (`Player.spawnParticle`), so a place can be found from afar. Off by default; the
// book's Settings tab turns it on per player. The particle is `icedfox_atlas:beam` (RP particles/atlas_beam.particle.json),
// tinted with the colour of the place's icon, respawned every BEAM_TICKS for the nearest BEAM_LIMIT places within BEAM_RANGE.
import { snapshot } from '../atlas/snapshot.js';
import { playersNow } from '../atlas/players-tick.js';
import { isHidden } from '../atlas/places.js';
import { guard } from '../atlas/diag.js';

export const BEAM_PARTICLE = 'icedfox_atlas:beam';
export const BEAM_TICKS = 20;
export const BEAM_RANGE = 128;
export const BEAM_LIMIT = 6;
/** The colour of each icon on the compass bar and the minimap, as 0..1 RGB. */
export const BEAM_COLORS = Object.freeze({
  home: [0.35, 0.85, 1], chest: [1, 0.72, 0.25], star: [1, 0.85, 0.3], diamond: [0.4, 0.95, 0.95],
  heart: [1, 0.35, 0.4], mark: [1, 1, 1], mine: [0.75, 0.75, 0.8], farm: [0.95, 0.85, 0.35], village: [1, 0.8, 0.3],
  portal: [0.7, 0.35, 1], death: [0.95, 0.9, 0.85],
});

/**
 * The beams one player should see now: their shown places (and shown deaths when that layer is on) in their dimension, within
 * BEAM_RANGE blocks horizontally, the nearest first. Pure.
 * @param {{ location: { x: number, y: number, z: number }, dimensionId: string, places: any[], deaths: any[],
 *   layers: { beams: boolean, places: boolean, deaths: boolean } }} input
 * @returns {Array<{ x: number, y: number, z: number, color: number[] }>}
 */
export function beamTargets({ location, dimensionId, places, deaths, layers }) {
  if (!layers.beams || !location) return [];
  const candidates = [];
  const add = (entry, icon) => {
    if (entry.dimension !== dimensionId || isHidden(entry)) return;
    const distance = Math.hypot(entry.x - location.x, entry.z - location.z);
    if (distance > BEAM_RANGE) return;
    candidates.push({ distance, x: Math.floor(entry.x) + 0.5, y: Math.floor(entry.y) + 0.1, z: Math.floor(entry.z) + 0.5,
      color: BEAM_COLORS[icon] ?? BEAM_COLORS.mark });
  };
  if (layers.places) for (const place of places) add(place, place.icon);
  if (layers.deaths) for (const death of deaths) add(death, 'death');
  return candidates.sort((a, b) => a.distance - b.distance).slice(0, BEAM_LIMIT).map(({ distance: _d, ...beam }) => beam);
}

/**
 * Spawns the beams of every player who turned them on. A place in an unloaded chunk throws; that beam is skipped quietly. Any other
 * failure goes to `report`, the add-on's rate-limited reporter (atlas/report.js), so a later one is still told.
 * @param {{ system: any, world: any, places: any, layers: { mapLayers: (player: any) => any }, MolangVariableMap: any,
 *   report?: (scope: string, error: unknown) => void }} deps
 */
export function installBeams({ system, world, places, layers, MolangVariableMap, report = () => {} }) {
  system.runInterval(guard('beams tick', () => {
    for (const player of playersNow(world, system)) {
      try {
        const playerLayers = layers.mapLayers(player);
        if (!playerLayers.beams) continue;
        const here = snapshot(player);
        const targets = beamTargets({ location: here.location, dimensionId: here.dimensionId,
          places: places.readPlaces(player), deaths: places.readDeaths(player), layers: playerLayers });
        for (const beam of targets) {
          const variables = new MolangVariableMap();
          variables.setColorRGB('variable.color', { red: beam.color[0], green: beam.color[1], blue: beam.color[2] });
          try { player.spawnParticle(BEAM_PARTICLE, { x: beam.x, y: beam.y, z: beam.z }, variables); }
          catch { /* the place is in an unloaded chunk */ }
        }
      } catch (error) { report('beams', error); }
    }
  }, report), BEAM_TICKS);
}
