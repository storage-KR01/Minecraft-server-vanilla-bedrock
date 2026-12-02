// The minimap's lines in the content log (moved out of minimap.js, 2026-11-20): one line every LOG_TICKS while it draws anything, with its
// tile jobs and why they ran, the scan, the pictures, the saving, the land kept loaded ahead, what the player saw not drawable yet, the
// layer changes and the mobs; and in a development build a line for each layer change, once the view is drawable again. What to read
// when the minimap feels slow (a job's script time in the game is the number to watch). The minimap hands it its counters and calls it.
// It writes the health line (diag.js) after the profile's, puts /atlas3d:diag's report together, and (development) the tile job phases.
import { system, world } from '@minecraft/server';
import { GRID_PREVIEW_SAMPLES } from './store.js';
import { plantHopCount, scanReadCounts } from './scan.js';
import { lookaheadEnabled, lookaheadSwitchStats } from './lookahead.js';
import { CHUNK } from './raster.js';
import { MINIMAP_COLS, MINIMAP_ROWS } from './minimap-layout.js';
import { snapshot } from './snapshot.js';
import { LOG_TAG } from './log.js';
import { tickProfile } from './tick-profile.js';
import { errorTally } from './report.js';
import { counts, healthVerdicts, healthLine, quiet, quietCounts } from './diag.js';
import { paletteStats } from './glyph.js';
import { colourCacheStats } from './angled-light.js';
import { playerListStats } from './players-tick.js';
import { tintSwitchStats } from './tint.js';
import { heightRangeStats } from './layers.js';
import { stampedRowCount } from './view.js';
import { lightCounts, lightPhaseState } from './light-phase.js';

/** The minimap writes one line of its work to the content log this often (every half minute), while it draws anything. */
export const LOG_TICKS = 600;
/** How often (ticks) a development build's minimap counts the chunks of the view it cannot draw yet, for its line (countWaiting). */
export const WAITING_TICKS = 5;

/** @param {number|undefined} chars */
const saveKb = chars => Math.round((chars ?? 0) / 1024);
/** The share of the saved chunks the conversion (store.js convertStep) has still to look at, while it runs; undefined otherwise.
 *  @param {{left?:number, of?:number, done?:boolean}|undefined} conversion */
const converting = conversion => (conversion && !conversion.done && (conversion.of ?? 0) > 0
    ? (conversion.left ?? 0) / /** @type {number} */ (conversion.of) : undefined);
/** All the world properties of the pack (the game saves them whole), in KB; '?' on an engine without the count. */
const savedTotalKb = () => {
    try { return Math.round(/** @type {number} */ (world.getDynamicPropertyTotalByteCount()) / 1024); } catch { quiet('saved size'); return '?'; }
};

/** The phases of the 3D tile job (angled-job.js) in their order; `setup` is choosing the tiles and making the job. */
export const JOB_PHASES = Object.freeze(['setup', 'collect', 'relief', 'project', 'lines']);
const msText = (/** @type {number} */ ms) => (ms >= 10 ? Math.round(ms).toString() : ms.toFixed(1));

/**
 * @param {{stats:Record<string, any>, store:ReturnType<typeof import('./store.js').createStore>, scanner:ReturnType<typeof import('./scanner.js').createScanner>,
 *  lookahead:ReturnType<typeof import('./lookahead.js').createLookahead>, timing?:unknown, scale:number, openGap?:(tick:number)=>number}} deps the minimap's
 *  counters (`stats`), its store, scanner and lookahead, whether it is a development build (`timing`), its blocks a cell, the open gap
 */
export function createMinimapLog({ stats, store, scanner, lookahead, timing, scale, openGap }) {
    /** Where the last picture was (dimension and layer), for the line. */
    let lastWhere = '';
    /** The stats at the last line. */
    let logged = { ...stats, tilesByWhy: { ...stats.tilesByWhy } }, logTick = -Infinity;
    /** The scan's counts at the last line. */
    let loggedScan = { samples: 0, failures: 0, lastError: '', unloaded: 0, completed: 0 };
    /** The store's held writes at the last line. */
    let loggedDeferred = 0;
    /** The plants the ray saw through (scan.js groundHit) at the last line. */
    let loggedHops = 0;
    /** The chunks of the view the minimap could not draw yet (neither read whole nor to its 2-block grid), counted every WAITING_TICKS for
     *  each player who sees the minimap: their sum and the counts, the worst, and the view's chunks (2026-11-19, the user: "NO DEBERIAMOS
     *  VER LAS NUBES EN EL MINIMAPA PRACTICAMENTE NUNCA"). */
    let waiting = { sum: 0, counts: 0, worst: 0, chunks: 0 };
    /** The mobs the frames dressed since the last line: the faces drawn and the ones left out next to a nearer one (icon-spacing.js),
     *  summed over the frames dressed. The minimap's dressing adds to it (view.js iconCounts). */
    const icons = { shown: 0, hidden: 0 };
    /** The last layer change of each player not drawable yet (development builds): when it happened and from which layer to which. The
     *  count of the view's chunks not drawable reaching 0 ends it (2026-11-19, the user: "al cambiar de capa ... PARA QUE SEA AUN MAS
     *  RAPIDO"). @type {Map<string,{tick:number, from:number, to:number, missing:number}>} */
    const layerChanges = new Map();
    /** The layer changes since the last line: how many, the ticks each took to be drawable, summed, and the worst. */
    let changes = { count: 0, done: 0, ticks: 0, worst: 0 };
    /** The land kept loaded ahead at the last line. */
    let loggedLookahead = lookahead.stats();
    /** The 3D tile job's script by phase since the last line (development builds; tile-view.js times each step): ms, worst step, steps.
     *  @type {Map<string, {ms:number, worst:number, steps:number}>} */
    const phaseTotals = new Map();
    const phases = timing ? { add(/** @type {string} */ phase, /** @type {number} */ ms) {
        let entry = phaseTotals.get(phase);
        if (entry === undefined) phaseTotals.set(phase, entry = { ms: 0, worst: 0, steps: 0 });
        entry.ms += ms; entry.steps++;
        if (ms > entry.worst) entry.worst = ms;
    } } : undefined;
    const phaseText = () => [...phaseTotals].sort((a, b) => JOB_PHASES.indexOf(a[0]) - JOB_PHASES.indexOf(b[0]))
        .map(([name, e]) => `${name} ${msText(e.ms)} ms (worst step ${msText(e.worst)}, ${e.steps} steps)`).join(', ');
    /** The chunks of the view not drawable yet since the last health line (development builds). */
    let healthWaiting = { sum: 0, counts: 0 };

    /** Counts the chunks of a player's view not drawable yet (development builds, every WAITING_TICKS), and ends their layer change when
     *  none is left. @param {import('@minecraft/server').Player} player @param {number} layerY */
    function countWaiting(player, layerY) {
        const snap = snapshot(player);
        const { x, z } = snap.location, half = Math.max(MINIMAP_COLS, MINIMAP_ROWS) * scale / 2;
        const dimensionId = snap.dimensionId;
        let missing = 0, chunks = 0;
        for (let cz = Math.floor((z - half) / CHUNK); cz <= Math.floor((z + half - 1) / CHUNK); cz++)
            for (let cx = Math.floor((x - half) / CHUNK); cx <= Math.floor((x + half - 1) / CHUNK); cx++) {
                chunks++;
                const peeked = store.peek(dimensionId, layerY, cx, cz);
                const preview = peeked !== undefined && peeked === store.peekPreview?.(dimensionId, layerY, cx, cz);
                if (peeked === undefined || (preview && (/** @type {any} */ (peeked).samples ?? 0) < GRID_PREVIEW_SAMPLES)) missing++;
            }
        waiting.sum += missing; waiting.counts++; waiting.worst = Math.max(waiting.worst, missing); waiting.chunks = chunks;
        healthWaiting.sum += missing; healthWaiting.counts++;
        const change = layerChanges.get(player.id);
        if (change !== undefined && change.to === layerY) {
            change.missing = Math.max(change.missing, missing);
            if (missing === 0) {
                const ticks = system.currentTick - change.tick;
                layerChanges.delete(player.id);
                changes.done++; changes.ticks += ticks; changes.worst = Math.max(changes.worst, ticks);
                console.warn(`${LOG_TAG} [dev] layer ${change.from} -> ${change.to} on ${dimensionId}: the view drawable ${ticks} ticks after the change (${change.missing} of ${chunks} chunks were not)`);
            }
        }
    }
    /** A player's layer changed (minimap.js refreshOrigin). @param {string} playerId @param {number} from @param {number} to @param {number} tick */
    function layerChanged(playerId, from, to, tick) {
        changes.count++;
        if (timing) layerChanges.set(playerId, { tick, from, to, missing: 0 });
    }
    /** The land kept loaded ahead: the areas made and moved since the last line, the ones the pack's allowance refused, and the chunks
     *  kept loaded now. */
    function lookaheadLine() {
        const now = lookahead.stats(), was = loggedLookahead;
        loggedLookahead = now;
        return `; lookahead: ${now.made - was.made} areas made, ${now.moved - was.moved} moved, ${now.smaller - was.smaller} smaller and ${now.full - was.full} refused (allowance), `
            + `${now.failed - was.failed} failed, ${now.chunks} chunks loaded ahead of the pack's ${now.allowance ?? '?'}`
            + `${now.leftover > 0 ? `, ${now.leftover} left by an earlier session removed` : ''}`
            + `${!now.available ? ' (no ticking area manager)' : lookaheadEnabled(world) ? '' : ' (switched off)'}`;
    }
    /** The line, every LOG_TICKS while the minimap drew anything. @param {number} tick */
    function logWork(tick) {
        if (tick - logTick < LOG_TICKS) return;
        logTick = tick;
        const jobs = stats.tileJobs - logged.tileJobs, sent = stats.sent - logged.sent;
        if (jobs > 0) {
            const avg = jobs > 0 ? ((stats.tileMs - logged.tileMs) / jobs).toFixed(1) : '0';
            // And what the scan did meanwhile: the clouds of a flight are land not scanned yet, or land the game had not loaded yet.
            const scan = scanner.health(), was = loggedScan, seen = scanner.reach();
            const why = stats.tilesByWhy, before = logged.tilesByWhy, saving = store.saving?.();
            console.warn(`${LOG_TAG} minimap ${LOG_TICKS / 20} s: ${jobs} tile jobs drew ${stats.tiles - logged.tiles} tiles (${avg} ms script each, worst `
                + `${stats.worstTileMs} ms; ${why.missing - before.missing} new, ${why.reveal - before.reveal} under land just read, ${why.stale - before.stale} out of date, `
                + `${why.ahead - before.ahead} ahead; ${stats.tilesFilled - logged.tilesFilled} unexplored without a job), ${sent} frames sent, ${store.size()} chunks in memory; scan `
                + `${scan.samples - was.samples} columns (${plantHopCount() - loggedHops} plants seen through), ${scan.completed - was.completed} chunks read whole (${(scan.recoloured ?? 0) - (was.recoloured ?? 0)} read again for the colours of their biome), ${scan.unloaded - was.unloaded} tries on `
                + `chunks the game had not loaded, ${scan.failures - was.failures} failed reads`
                + (seen.loaded >= 0 ? `, loaded land read up to ${seen.loaded} chunks away` : '')
                + (Number.isFinite(seen.unloaded) ? `, not loaded from ${seen.unloaded}` : '')
                // A tile set made is a picture drawn from nothing (another band or reference); one taken back drew nothing.
                + `; pictures: ${stats.setsMade - logged.setsMade} tile sets made, ${stats.setsReused - logged.setsReused} taken back, the reference moved `
                + `${stats.refMoves - logged.refMoves} times, ${stats.wholeRedraws - logged.wholeRedraws} drawn whole again (change log overflow), last on ${lastWhere}`
                // The game warns past 10 MB of saved properties a minute (store.js SAVE_BYTES_PER_MINUTE keeps it at a third of that).
                + `; saved ${saveKb(saving?.lastMinute)} KB in the last minute (${saving?.bursts ?? 0} bursts so far), `
                + `${(saving?.deferred ?? 0) - loggedDeferred} writes held for later, the pack's saved data ${savedTotalKb()} KB`
                // The regions of the earlier schema rewritten compact in the background (region-store.js migrate), while it runs.
                + (saving?.migration && !saving.migration.done && saving.migration.of > 0 ? `, regions looked at for the compact schema ${saving.migration.at} of ${saving.migration.of}` : '')
                // The chunks of the earlier schemas rewritten compact in the background (store.js convertStep), while it runs.
                + (converting(saving?.conversion) !== undefined ? `, chunks rewritten compact ${saving?.conversion?.converted}, `
                    + `${saving?.conversion?.left} of ${saving?.conversion?.of} left to look at` : '')
                + lookaheadLine()
                // What the player saw of clouds: the chunks of the view not drawable yet, on average and at worst, counted every
                // WAITING_TICKS ticks.
                + (waiting.counts > 0 ? `; on screen not drawable yet: ${(waiting.sum / waiting.counts).toFixed(2)} chunks on average, ${waiting.worst} at worst, of ${waiting.chunks}` : '')
                // How long a layer change left the view not drawable (development builds: countWaiting).
                + (changes.count > 0 ? `; layer changes: ${changes.count}, ${changes.done} drawable after ${changes.done > 0 ? (changes.ticks / changes.done).toFixed(0) : '-'} ticks on average, ${changes.worst} at worst` : '')
                // The mobs on the frames: the faces drawn a frame, and the ones left out next to a nearer one (icon-spacing.js).
                + (icons.shown + icons.hidden > 0 ? `; mobs: ${(icons.shown / Math.max(1, stats.dressed - logged.dressed)).toFixed(1)} faces a frame, ${icons.hidden} left out next to a nearer one of ${icons.shown + icons.hidden}` : '')
                + (phaseTotals.size > 0 ? `; tile job phases: ${phaseText()}` : ''));
            loggedDeferred = saving?.deferred ?? 0;
        }
        loggedScan = scanner.health();
        loggedHops = plantHopCount();
        waiting = { sum: 0, counts: 0, worst: 0, chunks: 0 };
        changes = { count: 0, done: 0, ticks: 0, worst: 0 };
        icons.shown = 0; icons.hidden = 0;
        phaseTotals.clear();
        logged = { ...stats, tilesByWhy: { ...stats.tilesByWhy } };
        stats.worstTileMs = 0;
    }
    /** The cumulative counts the verdicts read as differences. */
    function gather() {
        const save = store.diag?.(), tally = errorTally();
        return { errors: tally.total, scopes: new Map(tally.scopes), rotations: colourCacheStats().rotations, searches: paletteStats().searches,
            held: save?.held ?? 0, failed: save?.failed ?? 0, refused: save?.refused ?? 0, mismatches: save?.recolour?.mismatches ?? 0,
            convertFailed: save?.conversion?.failed ?? 0, converting: converting(save?.conversion) };
    }
    /** The counts at the last health line. */
    let healthSeen = gather();
    /** The window since the last health line, the script read from `profile`. @param {number} tick
     *  @param {import('./tick-profile.js').ProfileWindow|undefined} profile */
    function windowOf(tick, profile) {
        const now = gather(), was = healthSeen;
        /** @type {Array<[string, number]>} */
        const errorScopes = [];
        for (const [scope, count] of now.scopes) { const more = count - (was.scopes.get(scope) ?? 0); if (more > 0) errorScopes.push([scope, more]); }
        errorScopes.sort((a, b) => b[1] - a[1]);
        const gap = Math.max(stats.worstGap ?? 0, openGap?.(tick) ?? 0);
        /** @type {import('./diag.js').HealthWindow} */
        const window = {
            scriptMs: profile?.scriptMs, ticks: profile?.ticks, slowTicks: profile?.slowTicks, top: profile?.top,
            errors: now.errors - was.errors, errorScopes, rotations: now.rotations - was.rotations, searches: now.searches - was.searches,
            held: now.held - was.held, failed: now.failed - was.failed, refused: now.refused - was.refused, pending: store.pending?.() ?? 0,
            gapTicks: gap > 0 ? gap : undefined, mismatches: now.mismatches - was.mismatches,
            waiting: timing && healthWaiting.counts > 0 ? healthWaiting.sum / healthWaiting.counts : undefined,
            convertFailed: now.convertFailed - was.convertFailed, converting: now.converting,
        };
        return { now, window };
    }
    /** The health line of the profile's window just closed (right after the profile's line); the counts start over. @param {number} tick */
    function health(tick) {
        const { now, window } = windowOf(tick, tickProfile.closed());
        console.warn(`${LOG_TAG} ${healthLine(healthVerdicts(window))}`);
        healthSeen = now;
        stats.worstGap = 0;
        healthWaiting = { sum: 0, counts: 0 };
    }
    /** /atlas3d:diag: the verdicts since the last health line and the session's counts, a line an area; no world read.
     *  @param {number} tick @returns {{verdicts:import('./diag.js').AreaVerdict[], detail:string[]}} */
    function report(tick) {
        const open = tickProfile.summary(tick);
        const { window } = windowOf(tick, open !== undefined && open.ticks >= 20 ? open : tickProfile.closed() ?? open);
        const tally = errorTally(), pairs = (/** @type {Iterable<[string, number]>} */ list) => [...list].map(([k, n]) => `${k} ${n}`).join(', ');
        const errorsOf = (/** @type {RegExp} */ area) => [...tally.scopes].reduce((sum, [scope, n]) => sum + (area.test(scope) ? n : 0), 0);
        const p = paletteStats(), c = colourCacheStats(), pl = playerListStats(), d = pl.drops, la = lookaheadSwitchStats(), ti = tintSwitchStats();
        const hr = heightRangeStats(), s = /** @type {any} */ (store.diag?.() ?? {}), r = s.recolour ?? {}, cv = s.conversion ?? {}, sc = scanner.health(), reads = scanReadCounts();
        const gap = Math.max(stats.worstGap ?? 0, openGap?.(tick) ?? 0), by = stats.byStyle ?? {}, light = lightPhaseState(world);
        const detail = [
            `errors: ${tally.total} reported (${pairs([...tally.scopes].sort((a, b) => b[1] - a[1]).slice(0, 8)) || 'none'}); caught on purpose: ${pairs(quietCounts()) || 'none'}`,
            `palette: ${p.decoded}/${p.size} nodes decoded, ${p.searches} searches (cache misses), first ${p.firstMs} ms; glyph cache hits ${c.hits} misses ${c.misses} `
                + `rotations ${c.rotations}; RGB444 table fills ${p.fills}`,
            `players: lists shared ${pl.shared}, asked ${pl.fresh}; dropped on leave ${d.leave}, remove ${d.remove}, join ${d.join}, spawn ${d.spawn}`,
            `caches (cached/read/changes): lookahead ${la.cached}/${la.reads}/${la.changes}, tint ${ti.cached}/${ti.reads}/${ti.changes}; (hits/misses): `
                + `dimensions ${stats.dimensionHits}/${stats.dimensionMisses}, height ranges ${hr.hits}/${hr.misses}`,
            `save: written ${s.written}, unchanged ${s.unchanged}, rescans not queued ${s.rescans}, read-backs avoided ${s.avoided} done ${s.readBacks}, `
                + `failed ${s.failed}, refused ${s.refused}, held ${s.held}, pending ${s.pending}, ${saveKb(store.saving?.()?.lastMinute)} KB in the last minute, bursts ${s.bursts}`,
            // The saved chunks of the earlier schemas rewritten compact in the background (store.js convertStep), this session; `done`
            // once the world's mark says so (store.js FORMAT_KEY: read at the session's start, or written after a clean walk).
            `chunk format: ${cv.marked ? 'done' : cv.done ? `walked, ${cv.behind ?? 0} left for the next session` : cv.phase === 'list' ? 'listing'
                : cv.of === undefined ? 'conversion not started' : 'converting'}; rewritten compact ${cv.converted ?? 0}, left to look at `
                + `${cv.left ?? '-'} of ${cv.of ?? '-'} (bucket ${cv.at ?? 0}), not readable ${cv.undecodable ?? 0}, reads failing ${cv.unreadable ?? 0}, `
                + `failed ${cv.failed ?? 0}, read whole and queued ${cv.queued ?? 0}, ${saveKb(cv.saved)} KB saved`,
            `recolour: regions loaded ${r.regions}, chunks known ${r.known} (${r.known * 256} rays saved), marked ${r.marked}, bits written ${r.bits}, `
                + `stamp mismatches ${r.mismatches}`,
            `scan: rays ${reads.rays}, water floors ${reads.waterFloors}, steps budget-bound ${sc.bound} idle ${sc.idle}, columns ${sc.samples}, `
                + `chunks read whole ${sc.completed}, failed reads ${sc.failures}`,
            `frame: composed ${stats.composed}, masks ${stats.masks}, stamped rows ${stampedRowCount()}, sent ${stats.sent}, keep-alive ${stats.keepAlive}, `
                + `longest gap ${(gap / 20).toFixed(1)} s (the HUD holds 6 s)`,
            `hud frames: atlas ${by.atlas}, vanilla ${by.vanilla}, round ${by.vanilla_round}`,
            `live map: opens ${counts.liveOpens}, frames ${counts.liveFrames}, errors ${errorsOf(/^live map/)}; book: opens ${counts.bookOpens}, `
                + `frames ${counts.bookFrames}, errors ${errorsOf(/^book/)}`,
            // The light of the 3D views (light-phase.js): the phase and the time of day it was last read at, nothing read now.
            `light: ${light.phase ?? 'not read yet'}${light.time !== undefined ? ` at ${Math.floor(light.time)}` : ''}; clock reads ${lightCounts.reads} `
                + `(failed ${lightCounts.failed}), phase changes ${lightCounts.changes}; tiles marked ${lightCounts.staled}, drawn again ${lightCounts.redrawn}; `
                + `book frames captured again ${lightCounts.frames}`,
            ...(phaseTotals.size > 0 ? [`tile job phases since the last line: ${phaseText()}`] : []),
        ];
        return { verdicts: healthVerdicts(window), detail };
    }
    return {
        icons, countWaiting, layerChanged, logWork, health, report, phases,
        /** Where the picture is now (dimension and layer), for the line. @param {string} where */
        where(where) { lastWhere = where; },
        /** A player who left. @param {string} playerId */
        forget(playerId) { layerChanges.delete(playerId); },
    };
}
