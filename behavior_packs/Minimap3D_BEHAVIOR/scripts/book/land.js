// A teleport to typed coordinates (0.8.3.41, the "Teleport" switch of the coordinates' card): only x and z are known, so the player
// lands on the ground there. A chunk that is not loaded has no ground to read yet: the player goes there first, falling slowly, and
// is put on the ground once it has loaded (or back where they stood if it never does). In the Nether the topmost block is its bedrock roof, so the ground is the first floor
// with two blocks of air over it, searched down from under the roof. Pure of game imports: the player and its dimension are passed.

/** How long a far chunk is waited for, in checks of WAIT_TICKS each. */
const WAIT_CHECKS = 40, WAIT_TICKS = 5;
const NETHER = 'minecraft:nether';
/** Where the Nether search starts: under its bedrock roof. */
const NETHER_TOP = 120;

/** The middle of the block column at x and z: where a teleport to a typed point or to a saved place (stored floored) lands.
 *  @param {{ x: number, z: number }} at @returns {{ x: number, z: number }} */
export const blockCentre = ({ x, z }) => ({ x: Math.floor(x) + 0.5, z: Math.floor(z) + 0.5 });

/** @param {any} block */
const solid = block => !!block && !block.isAir && !block.isLiquid;
/** @param {any} block */
const open = block => !block || block.isAir;

/**
 * The y to stand on at the middle of a column, or undefined when its chunk is not loaded (or it has no floor).
 * @param {any} dimension @param {number} x @param {number} z @returns {number | undefined}
 */
export function groundY(dimension, x, z) {
  try {
    if (dimension.id !== NETHER) {
      const top = dimension.getTopmostBlock({ x, z });
      return top ? top.location.y + 1 : undefined;
    }
    for (let y = NETHER_TOP; y > (dimension.heightRange?.min ?? 0); y--) {
      if (solid(dimension.getBlock({ x, y, z })) && open(dimension.getBlock({ x, y: y + 1, z })) && open(dimension.getBlock({ x, y: y + 2, z }))) return y + 1;
    }
    return undefined;
  } catch { return undefined; } // the chunk is not loaded
}

/**
 * Teleports the player onto the ground at x and z of their dimension. @param {any} player @param {{ x: number, z: number }} at
 * @param {(ticks: number) => Promise<void>} wait @returns {Promise<boolean>} whether they reached the ground
 */
export async function landAt(player, { x, z }, wait) {
  const dimension = player.dimension;
  const column = blockCentre({ x, z });
  let y = groundY(dimension, column.x, column.z);
  if (y === undefined) {
    // Go there first, high and falling slowly, so the chunk loads round the player.
    const from = { ...player.location };
    const high = Math.min((dimension.heightRange?.max ?? 320) - 2, Math.max(Math.floor(from.y), dimension.id === NETHER ? 100 : 160));
    try { player.addEffect('slow_falling', WAIT_CHECKS * WAIT_TICKS + 100, { showParticles: false }); } catch { /* no effect: they still land */ }
    player.teleport({ x: column.x, y: high, z: column.z }, { dimension });
    for (let n = 0; n < WAIT_CHECKS && y === undefined; n++) {
      await wait(WAIT_TICKS);
      y = groundY(dimension, column.x, column.z);
    }
    // Never loaded: back where they stood, never left high up to fall once the effect ends.
    if (y === undefined) { player.teleport(from, { dimension }); return false; }
    try { player.removeEffect('slow_falling'); } catch { /* it ends by itself */ }
  }
  player.teleport({ x: column.x, y, z: column.z }, { dimension });
  return true;
}
