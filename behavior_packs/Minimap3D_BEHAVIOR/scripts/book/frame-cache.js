// The terrain frames of the book: the frames a player saw last, kept so opening the book again shows at once, and the captures, run
// one at a time for the whole world (their read budget is per tick, not per player). Pure of game imports.
//
// A frame is served as it is while it is fresh. Older, while the player is still near where it was captured, it is served at once and
// a fresh one is captured in the background for the next time (0.8.3.38: every opening after thirty seconds captured everything
// explored again, 5 to 21 seconds with the book closed, in the user's video and log). A capture runs at the gentle pace while nobody
// waits for it and at the quick pace while somebody does; a capture already running is sped up when a player starts to wait.
import { captureRequest, isHome, scaleOf } from './book-view.js';
import { touch, trimOldest } from '../atlas/lru.js';
import { lightCounts } from '../atlas/light-phase.js';

/** A save or a read of the frame kept between sessions this long or longer (ms) is told to the log. */
export const SLOW_KEEP_MS = 40;
/** The frames kept per player. */
export const FRAME_CACHE = 8;
/** A frame this many ticks old or younger is served as it is. */
export const FRAME_FRESH = 600;
/** A frame up to this many ticks old is served at once, and captured again in the background, while the player is near where it was. */
export const FRAME_STALE = 36000;
/** How far (blocks) the player may be from where the map round them was captured and still be served it: a quarter of what the frame
 *  spans, at least this (0.8.3.40; a fixed 96 blocks before, which made the player wait again after a short walk on a wide map). */
export const FRAME_DRIFT = 96;
/** The capture paces (overview.js captureExploredOverview): while a player waits, and in the background. The quick one keeps a tick
 *  under about a quarter of its 50 ms; the gentle one under the watchdog's 10 ms with the minimap's own work. */
export const PACES = Object.freeze({
  waiting: Object.freeze({ readsPerTick: 16, budgetMs: 6, workBudgetMs: 10 }),
  background: Object.freeze({ readsPerTick: 4, budgetMs: 1.5, workBudgetMs: 2 }),
});

/** The map the book opens on (round the player, wherever they are now) is one frame per dimension and layer; a map moved to a point
 *  is one per point and scale. @param {any} view */
const frameKey = view => `${view.dimensionId}|${view.layerY}|${isHome(view) ? 'home|' : `${view.center.x}|${view.center.z}|${scaleOf(view)}`}`;
const HOME = '|home|';

/** Whether a capture was given up because its player moved on under it: the minimap's layer or the dimension changed while it ran
 *  (map/overview.js `current`), as it does right after a teleport. @param {unknown} error */
export const cancelledCapture = error => /Overview cancelled/.test(String(error));

/**
 * @param {{ system: { currentTick: number }, capture: (player: any, request: any) => Promise<any>, report?: (scope: string, error: unknown) => void,
 *   persist?: ReturnType<typeof import('./frame-store.js').createFrameStore>, shadowsOf?: (view: any) => boolean }} deps
 *   `capture` gets the view and `pace`, a mutable copy of one of PACES that the capture reads on every tick; `persist` keeps the
 *   map round each player between sessions (frame-store.js), so the first opening after joining shows it at once; `shadowsOf` tells
 *   whether a view is drawn with the sun's shadows now (atlas/light-phase.js): a kept frame drawn under the other light (its `shadows`)
 *   is out of date, served at once and captured again, as a frame past FRAME_FRESH is
 */
export function createFrameCache({ system, capture, report = () => {}, persist, log = () => {}, now = Date.now, shadowsOf }) {
  /** Runs `work` and tells the log when it took SLOW_KEEP_MS or more: the frame kept between sessions is some 250 kB of the world's
   *  data, written and read in one tick. @template T @param {string} what @param {() => T} work @returns {T} */
  const timed = (what, work) => {
    const began = now(), result = work(), spent = now() - began;
    if (spent >= SLOW_KEEP_MS) log(`book frame ${what}: ${spent} ms`);
    return result;
  };
  /** @type {Map<string, Map<string, { tick: number, at: { x: number, z: number }, frame: any }>>} */
  const frames = new Map();
  /** The captures queued or running, by player and key, with the middle of their view.
   *  @type {Map<string, { done: Promise<any>, centre: { x: number, z: number } }>} */
  const running = new Map();
  /** The pace of every capture queued or running, a replaced one included (it is still ahead in the queue). @type {Set<any>} */
  const paces = new Set();
  let queue = Promise.resolve();
  /** @param {any} player */
  const mineOf = player => {
    let mine = frames.get(player.id);
    if (!mine) { mine = new Map(); frames.set(player.id, mine); }
    return mine;
  };
  /** How far the player may drift from where a frame round them was captured. @param {any} frame */
  const driftOf = frame => Math.max(FRAME_DRIFT, (frame?.bounds?.side ?? 0) * (frame?.bounds?.scale ?? 1) / 4);
  /** How far the player is from where a kept frame was captured. @param {any} player @param {{ at: { x: number, z: number } }} kept */
  const movedFrom = (player, kept) => { const now = where(player); return Math.hypot(now.x - kept.at.x, now.z - kept.at.z); };
  /** @param {any} player */
  const where = player => { try { return { x: player.location.x, z: player.location.z }; } catch { return { x: 0, z: 0 }; } };
  /** Reports a failed background capture, but not one cancelled because its player moved on (cancelledCapture). @param {string} scope */
  const quietly = scope => (/** @type {unknown} */ error) => { if (!cancelledCapture(error)) report(scope, error); };
  /** Every capture queued or running goes at the quick pace: a player waits for the queue to reach theirs. */
  const hurry = () => { for (const pace of paces) Object.assign(pace, PACES.waiting); };
  /** Whether a capture queued or running answers a request for `view`: a map moved to a point is that point (its key says so); the
   *  map round the player has no centre in its key, so a capture round where they stood answers only while they are near it (a
   *  teleport from the book needs a capture round where they landed, or the map came back blank).
   *  @param {{ centre: { x: number, z: number } }} entry @param {any} view @param {string} key */
  const answers = (entry, view, key) => !key.includes(HOME)
    || Math.hypot(entry.centre.x - view.center.x, entry.centre.z - view.center.z) <= FRAME_DRIFT / 2;
  /** Queues a capture of `view` for `player` (one per player and key, round one point) and keeps its frame. @param {boolean} waiting */
  function start(player, view, key, waiting) {
    const id = `${player.id}|${key}`;
    const existing = running.get(id);
    if (existing && answers(existing, view, key)) { if (waiting) hurry(); return existing.done; }
    const pace = { ...(waiting ? PACES.waiting : PACES.background) };
    if (waiting) hurry();
    const at = where(player);
    /** Clears the entry of this capture once it is over, unless a newer capture of the same key (round another point) took its place
     *  meanwhile: that one stays. */
    const settle = () => { paces.delete(pace); if (running.get(id)?.done === done) running.delete(id); };
    const done = queue.then(() => capture(player, { ...captureRequest(view), dimensionId: view.dimensionId, layerY: view.layerY, pace })).then(frame => {
      if (persist && key.includes(HOME)) timed('kept for the next session', () => persist.save(player, key, at, frame));
      const mine = mineOf(player);
      touch(mine, key, { tick: system.currentTick, at, frame });
      trimOldest(mine, FRAME_CACHE);
      return frame;
    // Not .finally(): the game's script engine reported the rejection its inner promise forwards as unhandled for a moment (the lab's
    // Content Log, 0.8.3.40), so the capture's own two outcomes clear it.
    }).then(frame => { settle(); return frame; }, error => { settle(); throw error; });
    running.set(id, { done, centre: { x: view.center.x, z: view.center.z } });
    paces.add(pace);
    queue = done.catch(() => {});
    return done;
  }
  /** The players whose kept frame of an earlier session was looked for. @type {Set<string>} */
  const restored = new Set();
  /** The map round the player of their last session, the first time this session asks for it: kept as stale, so it is served at
   *  once and captured again in the background. @param {any} player @param {string} key */
  const restore = (player, key) => {
    if (!persist || restored.has(player.id) || !key.includes(HOME)) return;
    restored.add(player.id);
    const mine = mineOf(player);
    if (mine.has(key)) return;
    try {
      const kept = timed('of the last session read', () => persist.load(player, key));
      if (kept) mine.set(key, { tick: system.currentTick - FRAME_FRESH - 1, at: kept.at, frame: kept.frame });
    } catch (error) { report('book frame restore', error); }
  };
  /** @param {any} player @param {any} view */
  const keyOf = (player, view) => {
    const key = frameKey(view);
    restore(player, key);
    return key;
  };
  /** Whether a kept frame was drawn under the other light than its view's now (dusk or dawn since its capture). A frame that does not say
   *  (kept between sessions: frame-store.js keeps no light) is taken as it is. @param {{ frame: any }|undefined} kept @param {any} view */
  const otherLight = (kept, view) => shadowsOf !== undefined && typeof kept?.frame?.shadows === 'boolean' && kept.frame.shadows !== shadowsOf(view);
  /** How a kept frame of a view would be served: 'fresh', 'stale' (at once, captured again in the background) or undefined (the
   *  player waits for a capture). @param {any} player @param {string} key @param {any} view @returns {'fresh'|'stale'|undefined} */
  const keptState = (player, key, view) => {
    const kept = mineOf(player).get(key);
    const age = kept ? system.currentTick - kept.tick : Infinity;
    if (!kept || age > FRAME_STALE) return undefined;
    // The map round the player is served only while they are near where it was captured (a teleport makes a fresh one useless); a
    // map moved to a point is the same wherever the player is. Half the drift away it is still served, and captured again.
    if (key.includes(HOME)) {
      const moved = movedFrom(player, kept), drift = driftOf(kept.frame);
      if (moved > drift) return undefined;
      if (moved > drift / 2) return 'stale';
    }
    return age <= FRAME_FRESH && !otherLight(kept, view) ? 'fresh' : 'stale';
  };
  return {
    /** The terrain frame of a view: a recent one of this player when it has it (and, when it is stale, a new one captured in the
     *  background for the next time), else a capture at the quick pace. @param {any} player @param {any} view */
    async frameOf(player, view) {
      const key = keyOf(player, view);
      const state = keptState(player, key, view);
      if (state === 'stale') {
        if (otherLight(mineOf(player).get(key), view)) lightCounts.frames++;
        start(player, view, key, false).catch(quietly('book frame refresh'));
      }
      if (state) return /** @type {any} */ (mineOf(player).get(key)).frame;
      return start(player, view, key, true);
    },
    /** Whether the frame of a view is served at once (the book then says nothing about preparing it). @param {any} player @param {any} view */
    ready: (player, view) => keptState(player, keyOf(player, view), view) !== undefined,
    /** @param {string} playerId */
    forget(playerId) { frames.delete(playerId); restored.delete(playerId); persist?.forget(playerId); },
  };
}
