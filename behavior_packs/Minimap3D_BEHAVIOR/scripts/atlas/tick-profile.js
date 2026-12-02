// Where the add-on's script time goes, a section at a time, written to the content log every half minute while it works: the line to read
// when the game's Watchdog warns of a slowdown (the user's game, 2026-11-15: 700 warnings a minute of 10 to 14 ms a tick, and nothing in
// the log to tell which part of the add-on spent them). It is also the tick's shared budget: the sections that run later in a tick
// (the minimap's tiles, the live map) take what the earlier ones left of TICK_TARGET_MS. Pure: the callers measure and pass the game tick.

/** Ticks between two lines (half a minute: the sessions in the user's videos were often shorter than a minute). */
export const PROFILE_TICKS = 600;
/** A tick whose sections spent this much script together counts as slow (the Watchdog warns from an average of 10 ms). */
export const SLOW_TICK_MS = 10;
/** The script a tick of the add-on aims at, all sections together: under the Watchdog's 10 ms with room for a step that runs over. Each
 *  section kept its own budget and they added up: the scan's 3.5 ms and the live map's 6 held the game at 10 to 17 ms a tick while the
 *  map was open after a flight (2026-11-16). */
// 16 since 2026-11-17 (14 the day before, 7 before that): the user asked for the loading first and twice the ticks, and then for faster
// painting ("el rendimiento va espléndidamente ... sigue aumentando la velocidad de la pintura"): the tiles get the 2 ms more.
// 24 since 2026-11-19 ("INTENTA DUPLICARLO O CUADRUPLICARLO"): a tick with land on screen to draw may take half again; a tick with
// nothing missing spends what it spent (the background and idle tiers, the tiles that wait for nothing), a game tick being 50 ms.
export const TICK_TARGET_MS = 24;
/** The script a section may spend: its own `budget`, cut to what the tick has left of TICK_TARGET_MS after `spent`, and `least` at least
 *  (a job always moves on). @param {number} budget @param {number} spent @param {number} least @returns {number} */
export function withinTick(budget, spent, least) {
    return Math.max(least, Math.min(budget, TICK_TARGET_MS - spent));
}

/** A window: mean script a tick (ms), its ticks, the slow ones, the section that spent most (ms a tick).
 *  @typedef {{scriptMs:number, ticks:number, slowTicks:number, top?:[string, number]}} ProfileWindow */
export function createTickProfile() {
    /** @type {Map<string, number>} */
    const totals = new Map();
    /** The sections of the tick in progress. @type {Map<string, number>} */
    const current = new Map();
    /** Parts measured inside a section (the mobs' query and the actionbar's send inside a paint): their time is the section's already,
     *  so they add to no tick; the line says each one's average a tick and its worst call. @type {Map<string, {ms:number, worst:number, calls:number}>} */
    const inside = new Map();
    let first = -1, tick = -1, tickMs = 0, worst = 0, slow = 0, worstSection = '', worstSectionMs = 0;
    /** The last window line() closed (diag.js). @type {ProfileWindow|undefined} */
    let closed;
    /** The window in progress, up to `now`. @param {number} now @returns {ProfileWindow|undefined} */
    const summary = now => {
        if (first < 0) return undefined;
        const span = Math.max(1, now - first + 1);
        let all = 0;
        /** @type {[string, number]|undefined} */ let top;
        for (const [name, ms] of totals) { all += ms; if (top === undefined || ms > top[1]) top = [name, ms]; }
        return { scriptMs: all / span, ticks: span, slowTicks: slow + (tickMs >= SLOW_TICK_MS ? 1 : 0), top: top && [top[0], top[1] / span] };
    };
    /** The tick in progress, into the worst (with its largest section) and the slow count. */
    const close = () => {
        if (tick < 0) return;
        if (tickMs > worst) {
            worst = tickMs; worstSection = ''; worstSectionMs = 0;
            for (const [name, ms] of current) if (ms > worstSectionMs) { worstSectionMs = ms; worstSection = name; }
        }
        if (tickMs >= SLOW_TICK_MS) slow++;
        current.clear();
    };
    return {
        /** `ms` of script spent in `section` during game tick `now` (the sections of one tick add up to that tick's script time).
         *  @param {string} section @param {number} ms @param {number} now */
        add(section, ms, now) {
            if (now !== tick) {
                close();
                tick = now; tickMs = 0;
                if (first < 0) first = now;
            }
            tickMs += ms;
            totals.set(section, (totals.get(section) ?? 0) + ms);
            current.set(section, (current.get(section) ?? 0) + ms);
        },
        /** `ms` of a part measured inside a section (see `inside`). @param {string} part @param {number} ms */
        within(part, ms) {
            const entry = inside.get(part);
            if (entry === undefined) inside.set(part, { ms, worst: ms, calls: 1 });
            else { entry.ms += ms; entry.calls++; if (ms > entry.worst) entry.worst = ms; }
        },
        summary,
        /** @returns {ProfileWindow|undefined} */
        closed: () => closed,
        /** The script the sections measured so far have spent in game tick `now`. @param {number} now @returns {number} */
        spent(now) { return now === tick ? tickMs : 0; },
        /** The line of the ticks since the last one, once PROFILE_TICKS of them have passed (the counts then start over); undefined
         *  meanwhile. Each section is its average script time a tick, the largest first; the worst tick says its largest section.
         *  @param {number} now @returns {string|undefined} */
        line(now) {
            if (first < 0 || now - first < PROFILE_TICKS) return undefined;
            close();
            const span = now - first;
            let all = 0;
            /** @type {[string, number]|undefined} */ let top;
            for (const [name, ms] of totals) { all += ms; if (top === undefined || ms > top[1]) top = [name, ms]; }
            closed = { scriptMs: all / span, ticks: span, slowTicks: slow, top: top && [top[0], top[1] / span] };
            const parts = [...totals].sort((a, b) => b[1] - a[1]).map(([name, ms]) => `${name} ${(ms / span).toFixed(2)}`).join(', ');
            // Nothing measured (a clock that did not move): no line.
            const parts2 = [...inside].map(([name, part]) => `${name} ${(part.ms / span).toFixed(2)} (${part.calls} calls, worst ${part.worst} ms)`).join(', ');
            const text = all === 0 ? undefined : `script ${(all / span).toFixed(2)} ms a tick over ${Math.round(span / 20)} s (${parts}), `
                + `worst tick ${worst} ms${worstSection ? ` (${worstSection} ${worstSectionMs})` : ''}, ${slow} ticks of ${SLOW_TICK_MS} ms or more`
                + (parts2 ? `; inside them ${parts2}` : '');
            totals.clear();
            inside.clear();
            first = -1; tick = -1; tickMs = 0; worst = 0; slow = 0; worstSection = ''; worstSectionMs = 0;
            return text;
        },
    };
}
/** The add-on's one profile: the minimap's and the live map's sections add to it, and the minimap writes its line. */
export const tickProfile = createTickProfile();
