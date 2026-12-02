// Diagnostics (2026-11-22, the user: "CUALQUIER ERROR, O COSA QUE FUNCIONE LO TENGAS CON DATOS"): the guard of the handlers, the errors
// caught on purpose, the rare events, and the verdicts of the health line and /atlas3d:diag (OK, WARN or BAD against HEALTH, with a hint).
// Per tick only a guard's try and counters run; a line is built only when written. No game import: the tools load it.
import { LOG_TAG } from './log.js';
import { createReporter } from './report.js';
import { chatMessage, send } from './chat.js';

let devBuild = false;
/** A development build writes every kind of event. @param {boolean} on */
export function setDevBuild(on) { devBuild = on === true; }
/** The game tick (main.js hands the engine's over). */
let clock = () => Math.floor(Date.now() / 50);
/** Where a module without a reporter of its own (the palette) tells a failure. @type {(scope:string, error:unknown)=>void} */
let reporter = createReporter({ now: () => clock() });
/** @param {(scope:string, error:unknown)=>void} report @param {()=>number} [now] the game tick */
export function setReporter(report, now) { reporter = report; if (now) clock = now; }
/** @param {string} scope @param {unknown} error */
export function reportError(scope, error) { reporter(scope, error); }

/** `run` with its errors told to `report` under `scope`; one that throws returns undefined and runs again next time. Never per cell.
 *  @template {(arg?: any) => any} F @param {string} scope @param {F} run @param {(scope:string, error:unknown)=>void} [report] @returns {F} */
export function guard(scope, run, report) {
    return /** @type {F} */ (/** @type {unknown} */ ((/** @type {any} */ arg) => {
        try { return run(arg); } catch (error) { (report ?? reporter)(scope, error); return undefined; }
    }));
}

/** The errors caught on purpose (an expected engine refusal), by scope: counted, never logged. @type {Map<string, number>} */
const quietScopes = new Map();
/** @param {string} scope */
export function quiet(scope) {
    quietScopes.set(scope, (quietScopes.get(scope) ?? 0) + 1);
    if (quietScopes.size > 64) quietScopes.delete(/** @type {string} */ (quietScopes.keys().next().value));
}
export const quietCounts = () => quietScopes;

/** What the live map and the Atlas book did this session. */
export const counts = { liveOpens: 0, liveFrames: 0, bookOpens: 0, bookFrames: 0 };

/** A kind of event writes a line at most every EVENT_GAP_TICKS; a release build RELEASE_EVENT_LINES a session of a kind marked for it. */
export const EVENT_GAP_TICKS = 100, RELEASE_EVENT_LINES = 3;
/** @type {Map<string, {last:number, lines:number, held:number}>} */
const events = new Map();
/** One line for a rare event; `text` runs only when written. @param {string} kind @param {() => string} text
 *  @param {boolean} [release] written by a release build too (it helps a report) */
export function debugEvent(kind, text, release = false) {
    if (!devBuild && !release) return;
    const tick = clock();
    let entry = events.get(kind);
    if (entry === undefined) events.set(kind, entry = { last: -Infinity, lines: 0, held: 0 });
    if (!devBuild && entry.lines >= RELEASE_EVENT_LINES) return;
    if (tick - entry.last < EVENT_GAP_TICKS) { entry.held++; return; }
    const held = entry.held;
    entry.last = tick; entry.lines++; entry.held = 0;
    console.warn(`${LOG_TAG} event ${kind}: ${text()}${held > 0 ? ` (${held} more since the last line)` : ''}`);
}

// The thresholds (a healthy bench session reads OK everywhere): mean script ms a tick (benches 0.1-0.5; 5 is half the Watchdog's 10);
// the share of ticks of 10 ms or more (a join or a burst makes a few; the user's flight of 2026-11-22 had 30-80%); errors in the window
// (a scope that repeats is BAD); colour cache generations (more than one: too small); chunks pending a save (a burst gap of walking
// leaves a few hundred; 1024 refuses new land); the longest wait between two frames on screen, ticks (keep-alive 80, the HUD clears at
// 120); recolour stamps of other biome data; chunks of the view not drawable on average (development builds).
export const HEALTH = Object.freeze({ scriptWarnMs: 2, scriptBadMs: 5, slowWarnShare: 0.1, slowBadShare: 0.4, errorsWarn: 1, errorsBad: 10,
    rotationsWarn: 1, pendingWarn: 512, pendingBad: 1024, gapWarnTicks: 90, gapBadTicks: 120, mismatchesWarn: 1, waitingWarn: 2, waitingBad: 6 });

/** @typedef {'OK'|'WARN'|'BAD'} Verdict */
/** @typedef {{area:string, verdict:Verdict, text:string}} AreaVerdict */
/** A window of the verdicts. `top`: the section that spent most (ms a tick); `errorScopes`: most first; `gapTicks` undefined: no frame.
 *  @typedef {{scriptMs?:number, ticks?:number, slowTicks?:number, top?:[string, number], errors:number, errorScopes:Array<[string, number]>,
 *  rotations:number, searches:number, held:number, failed:number, refused:number, pending:number, gapTicks?:number, mismatches:number,
 *  waiting?:number, convertFailed?:number, converting?:number}} HealthWindow
 *  `convertFailed`: conversions of saved chunks to the compact schema that failed (store.js convertStep); `converting`: the share of the
 *  saved chunks it has still to look at, while it runs. */

const RANK = { OK: 0, WARN: 1, BAD: 2 };
/** @param {Verdict} a @param {Verdict} b @returns {Verdict} */
const worse = (a, b) => (RANK[b] > RANK[a] ? b : a);
/** @param {AreaVerdict[]} verdicts @returns {Verdict} */
export const worstVerdict = verdicts => verdicts.reduce((worst, { verdict }) => worse(worst, verdict), /** @type {Verdict} */ ('OK'));
/** @param {string} area @param {Verdict} verdict @param {string} value @param {string} [hint] shown unless OK @returns {AreaVerdict} */
const field = (area, verdict, value, hint) => ({ area, verdict, text: `${area} ${verdict} ${value}${verdict !== 'OK' && hint ? ` (${hint})` : ''}` });
/** @param {number} value @param {number} warn @param {number} bad @returns {Verdict} */
const grade = (value, warn, bad) => (value >= bad ? 'BAD' : value >= warn ? 'WARN' : 'OK');

/** Each area's verdict over a window. @param {HealthWindow} w @returns {AreaVerdict[]} */
export function healthVerdicts(w) {
    const out = [];
    // What pushes the script: the scan and the tiles are the loading of new land.
    const hint = w.top && `${w.top[0]} ${w.top[1].toFixed(1)} ms/tick${/^(scan|minimap tiles|live tiles)$/.test(w.top[0]) ? ': loading-bound' : ''}`;
    const ms = w.scriptMs;
    out.push(ms === undefined ? field('script', 'OK', '-')
        : field('script', ms > HEALTH.scriptBadMs ? 'BAD' : ms > HEALTH.scriptWarnMs ? 'WARN' : 'OK', `${ms.toFixed(2)} ms`, hint));
    const share = (w.ticks ?? 0) > 0 ? (w.slowTicks ?? 0) / /** @type {number} */ (w.ticks) : 0;
    out.push(field('ticks', share > HEALTH.slowBadShare ? 'BAD' : share > HEALTH.slowWarnShare ? 'WARN' : 'OK', `${Math.round(share * 100)}% at 10 ms+`, hint));
    const [scope, times] = w.errorScopes[0] ?? ['', 0], repeated = times > 1;
    out.push(field('errors', w.errors >= HEALTH.errorsBad || repeated ? 'BAD' : w.errors >= HEALTH.errorsWarn ? 'WARN' : 'OK', `${w.errors}`,
        `${scope}${repeated ? ` x${times}` : ''}: see its line`));
    out.push(w.rotations > HEALTH.rotationsWarn ? field('palette', 'WARN', `${w.rotations} rotations`, 'cache too small')
        : field('palette', 'OK', `${w.searches} searches`));
    /** @type {Verdict} */ let save = grade(w.pending, HEALTH.pendingWarn, HEALTH.pendingBad);
    const convertFailed = w.convertFailed ?? 0;
    if (w.refused > 0) save = 'BAD';
    if (w.failed > 0 || w.held > 0 || convertFailed > 0) save = worse(save, 'WARN');
    // The conversion's progress is a note: it reads OK while it runs, unless one of its conversions fails.
    const notes = [w.refused > 0 && `refused ${w.refused}`, w.failed > 0 && `failed ${w.failed}`, convertFailed > 0 && `conversion failed ${convertFailed}`,
        w.held > 0 && `held ${w.held}`, `${w.pending} pending`, w.converting !== undefined && `converting ${Math.ceil(w.converting * 100)}% left`];
    out.push(field('save', save, notes.filter(Boolean).join(', '), w.refused > 0 || w.pending >= HEALTH.pendingBad ? 'queue full: new land not saved'
        : w.failed > 0 ? 'writes failing: see store write' : convertFailed > 0 ? 'chunk conversion failing: see store convert'
        : w.held > 0 ? 'budget: the writes wait for the next minute' : 'saving behind'));
    const gap = w.gapTicks;
    out.push(gap === undefined ? field('frame', 'OK', 'no frame on screen')
        : field('frame', gap >= HEALTH.gapBadTicks ? 'BAD' : gap > HEALTH.gapWarnTicks ? 'WARN' : 'OK', `gap ${(gap / 20).toFixed(1)} s`, 'frame may clear'));
    out.push(field('recolour', w.mismatches >= HEALTH.mismatchesWarn ? 'WARN' : 'OK', `${w.mismatches} mismatches`,
        'biome colours changed: those chunks are read again once'));
    if (w.waiting !== undefined) out.push(field('view', grade(w.waiting, HEALTH.waitingWarn, HEALTH.waitingBad),
        `${w.waiting.toFixed(2)} chunks not drawable`, hint ?? 'land on screen not drawn yet'));
    return out;
}
/** The health line: one area a field, its verdict after its name. @param {AreaVerdict[]} verdicts */
export const healthLine = verdicts => `health: ${verdicts.map(v => v.text).join(' | ')}`;

/** The script event alias of /atlas3d:diag (cheats on); the development tools own icedfox_atlas:diag. */
export const DIAG_EVENT = 'icedfox_atlas:health';
const COLOUR = { OK: '§a', WARN: '§e', BAD: '§c' };
/** The report: a few chat lines (the verdicts, coloured), all of it in the Content Log; English, like the log.
 *  @param {{sendMessage:(message:any)=>void}} player @param {{verdicts:AreaVerdict[], detail:string[]}} report */
export function tellReport(player, report) {
    const worst = worstVerdict(report.verdicts), flagged = report.verdicts.filter(v => v.verdict !== 'OK').map(v => v.area);
    // The header and the footer are lang lines (the player's language); the verdicts and areas stay as the Content Log writes them.
    const verdict = `${COLOUR[worst]}${worst}§r${flagged.length > 0 ? ` (${flagged.join(', ')})` : ''}`;
    send(player, chatMessage('diag_health', 'map', [verdict]));
    const coloured = report.verdicts.map(v => v.text.replace(` ${v.verdict}`, ` ${COLOUR[v.verdict]}${v.verdict}§r`)), half = Math.ceil(coloured.length / 2);
    send(player, coloured.slice(0, half).join(' | '));
    send(player, coloured.slice(half).join(' | '));
    send(player, chatMessage('diag_full'));
    for (const line of [healthLine(report.verdicts), ...report.detail]) console.warn(`${LOG_TAG} diag ${line}`);
}
