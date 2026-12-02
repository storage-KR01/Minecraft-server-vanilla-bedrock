// Per-player map layers chosen in the book's Settings tab, show or hide the mobs, the saved
// places and the death markers (on the minimap and on the book's map alike), and light beams over the places. One versioned
// dynamic property per player; only an explicit boolean changes a default, so an unset, foreign or damaged value never hides
// anything. The minimap reads the layers on every paint, so they are cached per player and written through. Pure: the player
// is passed in.
import { createPlayerSetting } from '../atlas/player-setting.js';

export const LAYERS_PROPERTY = 'icedfox_atlas:book_layers_v1';
/** The map layers. A saved value of a layer that went is ignored: `follow`, the book opening where it was left (0.8.3.34: the map
 *  always opens round the player), and `textures`, the block textures of the book's map (the map is always the 3D view). */
export const LAYER_IDS = Object.freeze(['mobs', 'places', 'deaths', 'pins', 'beams']);
/** `pins` (0.8.3.27): the minimap pins the places and deaths outside its view to its edge, in their direction. */
export const DEFAULT_LAYERS = Object.freeze({ mobs: true, places: true, deaths: true, pins: true, beams: false });

/** @typedef {{ mobs: boolean, places: boolean, deaths: boolean, pins: boolean, beams: boolean }} Layers */
/** @param {unknown} raw @returns {Layers} */
export function parseLayers(raw) {
  /** @type {Layers} */
  const layers = { ...DEFAULT_LAYERS };
  if (typeof raw !== 'string' || raw.length > 512) return layers;
  try {
    const data = JSON.parse(raw);
    if (!data || data.v !== 1) return layers;
    for (const id of LAYER_IDS) if (typeof data[id] === 'boolean') layers[/** @type {keyof Layers} */ (id)] = data[id];
  } catch { /* a damaged value keeps the defaults */ }
  return layers;
}

const saved = createPlayerSetting(LAYERS_PROPERTY, parseLayers);

/** @param {{ id?: unknown, getDynamicProperty: (id: string) => unknown }} player @returns {Layers} */
export function mapLayers(player) {
  return saved.get(player);
}

/** Sets one layer and saves all of them. @param {{ id: string, setDynamicProperty: (id: string, value: string) => void,
 *  getDynamicProperty: (id: string) => unknown }} player @param {string} layer @param {boolean} on @returns {boolean} whether it was saved */
export function setMapLayer(player, layer, on) {
  if (!LAYER_IDS.includes(layer)) return false;
  const next = { ...mapLayers(player), [layer]: on === true };
  return saved.set(player, next, JSON.stringify({ v: 1, ...next }));
}

/** Drops the cached layers of a player who left. @param {string} playerId */
export function forgetMapLayers(playerId) {
  saved.forget(playerId);
}

/**
 * The markers a player sees with their layers: the runtime's saved places (stamp 'place', and the base icon) and deaths
 * (stamp 'death-x'), and its live entities. Pure, so the minimap and the book filter alike.
 * @template {{ stamp?: string }} M @param {Layers} layers @param {M[]} saved @param {M[]} entities @returns {M[]}
 */
export function visibleMarkers(layers, saved, entities) {
  const kept = saved.filter(marker => marker.stamp === 'death-x' ? layers.deaths : layers.places);
  return layers.mobs ? [...kept, ...entities] : kept;
}
