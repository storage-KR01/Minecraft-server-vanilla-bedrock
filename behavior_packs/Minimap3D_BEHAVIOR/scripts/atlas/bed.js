// The player's bed (or respawn anchor) as a marker of the minimap and the book, a marker of its own: the runtime's
// readBase hook, which drew nothing until 0.8.3.27. `Player.getSpawnPoint` is read at most once every BED_TICKS per player, since
// the minimap asks on every paint; a player without a bed has no marker (the world spawn is not theirs). Pure: the player is
// passed in.
export const BED_TICKS = 100;

/** @param {{ now: () => number }} deps */
export function createBedReader({ now }) {
  /** @type {Map<string, { tick: number, base: { x: number, z: number, dimension: string } | null }>} */
  const cache = new Map();
  /** @param {any} player @returns {{ x: number, z: number, dimension: string } | null} */
  function readBase(player) {
    const kept = cache.get(player.id);
    if (kept && now() - kept.tick < BED_TICKS) return kept.base;
    let base = null;
    try {
      const point = player.getSpawnPoint?.();
      const dimension = point?.dimension?.id;
      if (point && typeof dimension === 'string' && Number.isFinite(point.x) && Number.isFinite(point.z)) base = { x: Math.floor(point.x), z: Math.floor(point.z), dimension };
    } catch { /* no spawn point to read now: no marker */ }
    cache.set(player.id, { tick: now(), base });
    return base;
  }
  /** @param {string} playerId */
  readBase.forget = playerId => { cache.delete(playerId); };
  return readBase;
}
