// The height a 3D view draws at its own row (its reference): the ground the player stands on, or flies over. A view drawn from the
// player's feet while they fly high put the land far below its middle, and the rows north of it showed nothing but clouds over land that
// was loaded (2026-11-15). Shared by the minimap and the live map. Pure: the store is passed in.
import { CHUNK, FINE_CANOPY, indexOf } from './raster.js';

/** The ground is looked for this far round the point, every GROUND_STEP blocks (7 x 7 columns). */
export const GROUND_RADIUS = 6;
export const GROUND_STEP = 2;
/** Feet more than this many blocks over the ground under them are flying (or falling): the view takes the ground. */
export const AIRBORNE_BLOCKS = 3;
/** How far the reference of a standing or walking player may move before the view follows it (a step or a jump does not). */
export const REF_HOLD_BLOCKS = 2;
/** The same for a flying player: the ground under a flight rises and falls with every forest and hill (a jungle's open ground is a
 *  few columns between crowns 20 blocks up), and each change moved the whole picture by rows, or past REBASE_BLOCKS drew it anew
 *  (minimap.js): the user's flight over a jungle flickered between two pictures (2026-11-17, "evita los parpadeos ... y que se repiten
 *  zonas que ya habían sido pintadas correctamente"). Counting the crowns where open ground was scarce made it worse in a bench (the
 *  ground flipped between the floor and the crowns): the crowns stay out, and the flight holds through a forest's height. */
export const REF_HOLD_FLYING = 24;
/** The height code of the highest block a world has (y 319); a higher code is a column the scan could not read. */
const TOP_CODE = 192;

/** The ground round (x, z): the median top (world y) of the known columns within GROUND_RADIUS blocks, the crowns of trees left out
 *  (walking under a tree is not standing on it); undefined when none is known.
 *  @param {{peek:(dimensionId:string, layerY:number, cx:number, cz:number)=>import('./raster.js').Raster|undefined}} store
 *  @param {string} dimensionId @param {number} layerY @param {number} x @param {number} z @returns {number|undefined} */
export function groundAt(store, dimensionId, layerY, x, z) {
    const tops = [];
    const x0 = Math.floor(x), z0 = Math.floor(z);
    // The 49 columns lie in at most four chunks: each is looked up once.
    /** @type {Map<string, import('./raster.js').Raster|undefined>} */
    const chunks = new Map();
    for (let dz = -GROUND_RADIUS; dz <= GROUND_RADIUS; dz += GROUND_STEP) {
        for (let dx = -GROUND_RADIUS; dx <= GROUND_RADIUS; dx += GROUND_STEP) {
            const bx = x0 + dx, bz = z0 + dz;
            const cx = Math.floor(bx / CHUNK), cz = Math.floor(bz / CHUNK), key = `${cx},${cz}`;
            let raster = chunks.get(key);
            if (raster === undefined && !chunks.has(key)) { raster = store.peek(dimensionId, layerY, cx, cz); chunks.set(key, raster); }
            if (raster === undefined) continue;
            const cell = indexOf(((bx % CHUNK) + CHUNK) % CHUNK, ((bz % CHUNK) + CHUNK) % CHUNK);
            // Heights only: a column the scan could not read is stored at a height over the build limit (scan.js UNKNOWN_HEIGHT).
            const code = raster.heights[cell], fine = raster.fine?.[cell] ?? 0;
            if (code === 0 || code > TOP_CODE || (fine & FINE_CANOPY) !== 0) continue;
            // The top's world y: the code holds two blocks, the step bit takes the one-block correction (raster.js).
            tops.push(code * 2 - 64 - (fine & 1));
        }
    }
    if (tops.length === 0) return undefined;
    tops.sort((a, b) => a - b);
    return tops[tops.length >> 1];
}

/** The reference of a view for a player whose feet stand at `feet` (the block under them, world y): the feet while they stand or walk,
 *  the ground under them once they are more than AIRBORNE_BLOCKS over it. @param {number} feet @param {number|undefined} ground
 *  @returns {number} */
export function viewReference(feet, ground) {
    return ground !== undefined && feet - ground > AIRBORNE_BLOCKS ? ground : feet;
}

/** The reference a view keeps (`held`, undefined at first) for a player whose feet stand at `feet` over `ground` (groundAt): a flying
 *  player keeps it while the land under them is not known yet (it fell back to their feet in the air, a jump of 50 blocks and back) and
 *  through changes under REF_HOLD_FLYING; a standing one through changes under REF_HOLD_BLOCKS.
 *  @param {number|undefined} held @param {number} feet @param {number|undefined} ground @returns {number} */
export function heldReference(held, feet, ground) {
    const airborne = ground !== undefined ? feet - ground > AIRBORNE_BLOCKS : held !== undefined && feet - held > AIRBORNE_BLOCKS;
    if (ground === undefined && airborne && held !== undefined) return held;
    const ref = viewReference(feet, ground);
    if (held === undefined) return ref;
    return Math.abs(ref - held) < (airborne ? REF_HOLD_FLYING : REF_HOLD_BLOCKS) ? held : ref;
}

/** Only for the flying surface HUD. Its target keeps normal ground hysteresis; its displayed
 * height advances at most one block per tick. Never interpolate a teleport or a layer change.
 * @param {number} shown @param {number} target @param {number} ticks */
export function advanceReference(shown, target, ticks) {
    const step = Math.max(0, Math.min(4, ticks));
    return shown + Math.max(-step, Math.min(step, target - shown));
}
