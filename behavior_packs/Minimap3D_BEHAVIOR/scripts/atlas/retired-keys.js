// What earlier builds saved and nothing reads any more: the block-texture sidecars of the flat book map (world properties `ifa:t...`)
// and the per-player switch between the flat and the 3D view. They are deleted in the background, a few a tick, once the join work is
// over, so a world that ran those builds gets its storage back. Pure of game imports: the world and the scheduler are passed in.

/** World property ids that start with one of these are retired. */
export const RETIRED_WORLD_PREFIXES = Object.freeze(['ifa:t']);
/** Player properties that are retired. */
export const RETIRED_PLAYER_PROPERTIES = Object.freeze(['icedfox_atlas:map_view']);
/** World properties deleted per step of the clean-up job. */
export const PURGE_PER_STEP = 16;
/** The clean-up waits this long after the script loads: the minimap's join warm-up goes first. */
export const PURGE_DELAY_TICKS = 200;

/**
 * @param {object} deps
 * @param {{ getDynamicPropertyIds: () => string[], setDynamicProperty: (id: string, value?: unknown) => void,
 *   afterEvents: { playerSpawn: { subscribe: (callback: (event: { player: any, initialSpawn: boolean }) => void) => unknown } } }} deps.world
 * @param {{ runTimeout: (callback: () => void, ticks: number) => unknown, runJob: (job: Generator<void, void, void>) => unknown }} deps.system
 * @param {import('./saved-keys.js').SavedKeys} deps.savedKeys the world's saved ids, kept current here too
 * @param {(scope: string, error: unknown) => void} deps.report
 */
export function installRetiredKeyCleanup({ world, system, savedKeys, report }) {
  world.afterEvents.playerSpawn.subscribe(({ player, initialSpawn }) => {
    if (!initialSpawn) return;
    for (const id of RETIRED_PLAYER_PROPERTIES) {
      try { if (player.getDynamicProperty(id) !== undefined) player.setDynamicProperty(id, undefined); }
      catch (error) { report('retired property', error); }
    }
  });
  system.runTimeout(() => {
    try { system.runJob(purgeWorld(world, savedKeys, report)); }
    catch (error) { report('retired keys', error); }
  }, PURGE_DELAY_TICKS);
}

/** Deletes the retired world properties, PURGE_PER_STEP a step. @param {any} world @param {import('./saved-keys.js').SavedKeys} savedKeys
 *  @param {(scope: string, error: unknown) => void} report @returns {Generator<void, void, void>} */
export function* purgeWorld(world, savedKeys, report) {
  let retired;
  try { retired = [...savedKeys.ids(world)].filter(id => RETIRED_WORLD_PREFIXES.some(prefix => id.startsWith(prefix))); }
  catch (error) { report('retired keys', error); return; }
  for (let i = 0; i < retired.length; i++) {
    try {
      world.setDynamicProperty(retired[i], undefined);
      savedKeys.deleted(retired[i]);
    } catch (error) {
      // A native delete may throw after applying: the ids are listed again when next needed.
      savedKeys.forget();
      report('retired keys', error);
      return;
    }
    if ((i + 1) % PURGE_PER_STEP === 0) yield;
  }
}
