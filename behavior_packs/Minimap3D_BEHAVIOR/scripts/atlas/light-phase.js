// The light of the 3D views (2026-11-22, the user watching night-time play: "hay sombras de noche, cosa que no tiene mucho sentido"):
// day while the sun stands over the horizon, night while it is under it. At night the overworld's surface draws no cast sun shadow
// (angled-job.js skips the shadow pass); its colours, faces, outlines, occlusion, the canopy's shade, the water and the clouds stay as by
// day, so the map reads as well as by day. Caves, the Nether and the End keep their shadows (no sun there, but no decision to change
// them either). The world's clock is read once every PHASE_READ_TICKS for the whole world, however many views ask, and a band round dusk
// and dawn keeps a reading near either from flipping the phase back and forth. Pure: the callers pass their world and system.
import { debugEvent, quiet } from './diag.js';
import { isSurfaceLayer } from './layers.js';

/** @typedef {'day'|'night'} LightPhase */

/** Ticks of the game's day. */
export const DAY_TICKS = 24000;
/** The game's clock (World.getTimeOfDay): 0 is sunrise (06:00), 6000 noon, 12000 sunset (18:00), 18000 midnight, 1000 ticks an hour. Sunrise
 *  and sunset there are the start of the sky's change; the sun's disc itself crosses the horizon later in the evening and earlier in the
 *  morning: going down at about 12800 (18:48), coming up at about 23200 (05:12). The night of the maps lies between those. */
export const DUSK_TICKS = 12800, DAWN_TICKS = 23200;
/** The phase turns only once the clock is this far past dusk or dawn (5 seconds of play): a reading within it of either keeps the phase it
 *  has, so a clock set back and forth near a threshold cannot flip the maps' light each time. */
export const PHASE_HYSTERESIS = 100;
/** Ticks between two reads of the clock (5 seconds): one native call for the whole world, whatever the views. */
export const PHASE_READ_TICKS = 100;
const OVERWORLD = 'minecraft:overworld';

/** The reads of the clock, those that threw, the phase changes, the tiles marked out of date by one and drawn again for it (tile-view.js),
 *  and the book's frames served while captured again under the other light (book/frame-cache.js): for /atlas3d:diag (minimap-log.js). */
export const lightCounts = { reads: 0, failed: 0, changes: 0, staled: 0, redrawn: 0, frames: 0 };

/** The phase of the clock at `time` (ticks; any value wraps into one day), from the phase it had: dusk and dawn turn it once the clock is
 *  PHASE_HYSTERESIS past them, and within that of either it keeps `previous`. With no phase yet the plain thresholds decide; a reading
 *  that is not a finite number keeps the phase (day when there is none: the look of every version before).
 *  @param {unknown} time @param {LightPhase} [previous] @returns {LightPhase} */
export function phaseOf(time, previous) {
    if (typeof time !== 'number' || !Number.isFinite(time)) return previous ?? 'day';
    const t = ((Math.floor(time) % DAY_TICKS) + DAY_TICKS) % DAY_TICKS;
    const band = previous === undefined ? 0 : PHASE_HYSTERESIS;
    if (t >= DUSK_TICKS + band && t < DAWN_TICKS - band) return 'night';
    if (t >= DAWN_TICKS + band || t < DUSK_TICKS - band) return 'day';
    return /** @type {LightPhase} */ (previous);
}

/** The clock as the HUD's line shows it (compass/info.js clockText): tick 0 is 06:00, the minutes floored. @param {number} time */
function clockOf(time) {
    const t = ((Math.floor(time) % DAY_TICKS) + DAY_TICKS) % DAY_TICKS;
    const hours = (Math.floor(t / 1000) + 6) % 24, minutes = Math.floor((t % 1000) * 3 / 50);
    return `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}`;
}

/** @typedef {{tick:number, phase:LightPhase|undefined, time:number|undefined}} PhaseState */
/** The phase of each world (a test or a tool may pass its own). @type {WeakMap<object, PhaseState>} */
const states = new WeakMap();

/** The light phase now: the clock is read when PHASE_READ_TICKS have passed since the last read (the first call reads it), and between
 *  reads every caller gets the same answer. A clock that throws (a world not ready) keeps the phase. A change is counted and writes one
 *  event line with the time of day (a release build too: it explains a map that changed by itself).
 *  @param {{getTimeOfDay:()=>number}} world @param {{currentTick:number}} system @returns {LightPhase} */
export function lightPhaseNow(world, system) {
    let state = states.get(world);
    if (state === undefined) states.set(world, state = { tick: -Infinity, phase: undefined, time: undefined });
    const tick = system.currentTick;
    if (state.phase !== undefined && tick >= state.tick && tick - state.tick < PHASE_READ_TICKS) return state.phase;
    state.tick = tick;
    let time;
    lightCounts.reads++;
    try { time = world.getTimeOfDay(); } catch { lightCounts.failed++; quiet('light phase'); }
    const before = state.phase, next = phaseOf(time, before);
    if (typeof time === 'number' && Number.isFinite(time)) state.time = time;
    state.phase = next;
    if (before !== undefined && next !== before) {
        lightCounts.changes++;
        const at = /** @type {number} */ (state.time);
        debugEvent('light', () => `${next} at ${Math.floor(at)} (${clockOf(at)}): the overworld's surface is drawn `
            + `${next === 'night' ? 'without' : 'with'} the sun's shadows, its tiles drawn again a few at a time`, true);
    }
    return next;
}

/** The phase a world was last read in and its time of day, for the report (nothing is read). @param {object} world
 *  @returns {{phase:LightPhase|undefined, time:number|undefined}} */
export function lightPhaseState(world) {
    const state = states.get(world);
    return { phase: state?.phase, time: state?.time };
}

/** Whether a view casts the sun's shadows: always, but on the overworld's surface at night. An id without its namespace reads as the
 *  vanilla one; another pack's dimension keeps today's look. @param {LightPhase|undefined} phase @param {string|undefined} dimensionId
 *  @param {number|undefined} layerY @returns {boolean} */
export function sunShadows(phase, dimensionId, layerY) {
    if (phase !== 'night') return true;
    return !((dimensionId === OVERWORLD || dimensionId === 'overworld') && typeof layerY === 'number' && isSurfaceLayer(layerY));
}
