// The content-log limiter of the behaviour pack. A failing subsystem must not flood the log, and a failure that never goes away must not write the same line every few seconds
// for the whole session:
//  - one line per scope every REPORT_TICKS (a different message of the same scope waits for the next window);
//  - the same line (scope and message) once in REPEAT_TICKS: the repeats are counted, and the next line says how many were held back;
//  - at most SCOPE_LINES lines per scope in REPEAT_TICKS, whatever they say: a message that changes every time (a chunk key, a position) is held to those and the count of the rest
//    comes with the first line of the next window.
// The scope table and the table of lines are bounded too: a failure whose scope or message names something new every time would otherwise grow them for the whole session. Past the
// caps the oldest entry is forgotten (it may log again early, which is harmless).
// Every report is counted (errorTally, for diag.js); a scope's first line carries the error's stack, on one line.
import { LOG_TAG } from './log.js';
import { touch, trimOldest } from './lru.js';

export const REPORT_TICKS = 200;
export const REPORT_SCOPES = 64;
/** Ticks before the same line may be written again: ten minutes. */
export const REPEAT_TICKS = 12000;
/** Lines one scope may write in REPEAT_TICKS. */
export const SCOPE_LINES = 5;
/** Distinct lines remembered for the repeat check. */
const LINE_KEYS = 128;
/** The frames of a stack a line carries. */
export const STACK_FRAMES = 6;

/** Every report of every reporter, written or held back: the total and each scope's count. */
const tally = { total: 0, scopes: /** @type {Map<string, number>} */ (new Map()) };
export const errorTally = () => tally;
/** An error's first STACK_FRAMES frames, joined by ' < ' ('' without a stack). @param {unknown} error @returns {string} */
export function stackLine(error) {
    const stack = typeof error === 'object' && error !== null ? /** @type {{stack?:unknown}} */ (error).stack : undefined;
    if (typeof stack !== 'string') return '';
    const frames = [];
    for (const line of stack.split('\n')) {
        const frame = line.trim();
        if (frame.startsWith('at ')) frames.push(frame.slice(3));
        if (frames.length >= STACK_FRAMES) break;
    }
    return frames.join(' < ');
}

/** @param {{now:()=>number, log?:(line:string)=>void}} deps
 *  @returns {((scope:string, error:unknown)=>void) & {size:()=>number}} */
export function createReporter({ now, log = line => console.warn(line) }) {
    /** The state of each scope, oldest first: its last line, the start of its window, the lines written in it, the reports held back and
     *  whether it wrote a stack. @type {Map<string, {last:number, windowStart:number, lines:number, held:number, stacked:boolean}>} */
    const scopes = new Map();
    /** The lines written, oldest first: when, and how many repeats were held back since. @type {Map<string, {tick:number, held:number}>} */
    const written = new Map();
    /** @param {string} scope @param {unknown} error */
    function report(scope, error) {
        tally.total++;
        touch(tally.scopes, scope, (tally.scopes.get(scope) ?? 0) + 1);
        trimOldest(tally.scopes, REPORT_SCOPES);
        const tick = now(), message = String(error), key = `${scope}\n${message}`;
        const same = written.get(key);
        if (same !== undefined && tick - same.tick < REPEAT_TICKS) { same.held++; return; }
        const entry = scopes.get(scope) ?? { last: -Infinity, windowStart: tick, lines: 0, held: 0, stacked: false };
        if (tick - entry.windowStart >= REPEAT_TICKS) { entry.windowStart = tick; entry.lines = 0; }
        touch(scopes, scope, entry);
        trimOldest(scopes, REPORT_SCOPES);
        if (tick - entry.last < REPORT_TICKS || entry.lines >= SCOPE_LINES) { entry.held++; return; }
        const held = entry.held + (same?.held ?? 0);
        entry.last = tick;
        entry.lines++;
        entry.held = 0;
        touch(written, key, { tick, held: 0 });
        trimOldest(written, LINE_KEYS);
        const stack = entry.stacked ? '' : stackLine(error);
        if (stack) entry.stacked = true;
        log(`${LOG_TAG} ${scope}: ${message}${held > 0 ? ` (${held} more held back since the last line)` : ''}${stack ? ` [stack: ${stack}]` : ''}`);
    }
    report.size = () => scopes.size;
    return report;
}
