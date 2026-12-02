// The start of a session, spread over ticks. When a player joins, a lot of code runs for the first time at once: the first sample of the vertical probe, the first scan of the
// chunks round the player, the first full render of the minimap, the first compass title with its bar, its coordinates and the biome of the info line. Each of them is cheap once
// it has run, but the engine's interpreter pays for first-use costs, and a single tick that holds all of them was the 100 ms to 650 ms spike the Content Log named in game (and,
// 40 ticks later, the 39 `[Watchdog] Slowdown` lines that one spike leaves behind in the 40 tick average).
//
// For STARTUP_TICKS ticks after a player is first seen, at most ONE heavy section runs in a tick, shared by the minimap (its origin probe, its scan with the hydration, its tile
// work or one paint) and the compass (its first update of each player): a section that finds the tick taken waits for the next one. The caps are structural, not timed: no
// tick holds two sections, the minimap's tile work gets JOIN_WARMUP.tileMs (atlas/minimap.js), and the existing warm-up caps (rays, saved-chunk reads, one paint every few
// ticks) still apply inside each. Outside the window every section runs whenever it wants, as before.
/** Ticks after a player is first seen during which one heavy section a tick runs (3 seconds, the length of the minimap's join warm-up). */
export const STARTUP_TICKS = 60;

export function createStartup() {
    let until = -Infinity;
    let spentTick = -1;
    return {
        /** A player showed up at this tick: the window opens, or is extended. @param {number} tick */
        open(tick) { until = Math.max(until, tick + STARTUP_TICKS); },
        /** Whether the window is open at this tick. @param {number} tick */
        active(tick) { return tick < until; },
        /** Whether this tick may still run a heavy section: always outside the window, once inside it. @param {number} tick */
        free(tick) { return tick >= until || spentTick !== tick; },
        /** A heavy section ran at this tick (a no-op outside the window). @param {number} tick */
        spend(tick) { if (tick < until) spentTick = tick; },
    };
}
