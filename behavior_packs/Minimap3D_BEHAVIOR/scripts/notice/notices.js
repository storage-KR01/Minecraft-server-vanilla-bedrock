// The notice queue of each player: a title shows one string at a time,
// so each player gets at most one notice title per tick, banners before toasts. A notice stays for its time and is then hidden by
// a title of its own; queues keep the newest MAX_QUEUE. All game access is injected, so the pacing is tested without the game.
import { coverPacket, hiddenNotice, shownNotice } from './notice-wire.js';
import { playersNow } from '../atlas/players-tick.js';
import { guard } from '../atlas/diag.js';

/** The title's own timing: shown at once, held long enough to survive a slow tick, never faded (the HUD draws the notice). */
export const NOTICE_TIMES = Object.freeze({ fadeInDuration: 0, stayDuration: 40, fadeOutDuration: 0 });
export const TOAST_TICKS = 80;
export const BANNER_TICKS = 110;
export const MAX_QUEUE = 4;
/** The book's cover is hidden a second time this many ticks after the first, in case a title of the same tick replaced it. */
export const COVER_REPEAT_TICKS = 10;

/** @typedef {import('./notice-wire.js').Notice & { ticks?: number }} QueuedNotice */
/** @typedef {{ want: boolean, message?: any, pending: boolean, repeatAt?: number }} CoverState */

/**
 * @param {object} deps
 * @param {() => number} deps.now the current tick
 * @param {(player: any, message: any) => boolean} deps.send shows one title; false when the player cannot get it now
 */
export function createNotices({ now, send }) {
  /** @type {Map<string, { toast: QueuedNotice[], banner: QueuedNotice[], active: Record<string, { until: number } | null>, seq: number, cover: CoverState | null }>} */
  const players = new Map();
  /** @param {any} player */
  const stateOf = player => {
    let state = players.get(player.id);
    if (!state) { state = { toast: [], banner: [], active: { toast: null, banner: null }, seq: 0, cover: null }; players.set(player.id, state); }
    return state;
  };
  /** Whether the cover of a state has a title to send now. @param {CoverState | null} cover @param {number} tick */
  const coverDue = (cover, tick) => !!cover && (cover.pending || (cover.repeatAt !== undefined && tick >= cover.repeatAt));
  /** @param {'toast'|'banner'} channel @param {any} player @param {QueuedNotice} notice */
  function queue(channel, player, notice) {
    shownNotice(channel, 0, notice); // validates the kind and the icon now, where the caller can see the error
    const list = stateOf(player)[channel];
    list.push(notice);
    if (list.length > MAX_QUEUE) list.shift();
  }
  /** One title for one player, the most important first. @param {any} player */
  function pumpOne(player) {
    const state = players.get(player.id);
    if (!state) return;
    const tick = now();
    // The book's cover first, the one title that must never be lost: a cover left up would hide the world.
    const cover = state.cover;
    if (cover && coverDue(cover, tick)) {
      const seq = (state.seq + 1) % 10;
      if (!send(player, coverPacket(cover.want, seq, cover.message))) return;
      state.seq = seq;
      if (cover.pending) { cover.pending = false; cover.repeatAt = cover.want ? undefined : tick + COVER_REPEAT_TICKS; }
      else cover.repeatAt = undefined;
      if (!cover.want && cover.repeatAt === undefined) state.cover = null;
      return;
    }
    for (const channel of /** @type {const} */ (['banner', 'toast'])) {
      const active = state.active[channel];
      if (active && tick < active.until) continue;
      if (state[channel].length) {
        const notice = /** @type {QueuedNotice} */ (state[channel][0]);
        const seq = (state.seq + 1) % 10;
        if (!send(player, shownNotice(channel, seq, notice))) return;
        state[channel].shift();
        state.seq = seq;
        state.active[channel] = { until: tick + (notice.ticks ?? (channel === 'toast' ? TOAST_TICKS : BANNER_TICKS)) };
        return;
      }
      if (active) {
        if (send(player, hiddenNotice(channel, state.seq))) state.active[channel] = null;
        return;
      }
    }
  }
  return {
    /** A small notice at the top of the screen. @param {any} player @param {QueuedNotice} notice */
    toast: (player, notice) => queue('toast', player, notice),
    /** A large notice in the middle of the screen. @param {any} player @param {QueuedNotice} notice */
    banner: (player, notice) => queue('banner', player, notice),
    /** Shows or hides the book's cover on the HUD (notice-wire.js CHANNELS.cover), with an optional line of text on it. Hiding it
     *  is sent twice, COVER_REPEAT_TICKS apart. Nothing for a player who left (the book's session hides its cover as it ends, after
     *  they went): a state made again for them was never pumped, so it stayed pending and the interval read every player each tick.
     *  @param {any} player @param {boolean} shown @param {any} [message] */
    cover(player, shown, message) {
      if (player.isValid === false) { players.delete(player.id); return; }
      const state = stateOf(player);
      state.cover = { want: shown, message: shown ? message : undefined, pending: true };
    },
    /** @param {Iterable<any>} list the players online */
    pump(list) { for (const player of list) pumpOne(player); },
    /** Whether a player has nothing queued or shown. @param {string} playerId */
    idle(playerId) {
      const state = players.get(playerId);
      return !state || (!state.toast.length && !state.banner.length && !state.active.toast && !state.active.banner && !coverDue(state.cover, Infinity));
    },
    /** Whether any player has a notice queued or shown (the interval does nothing otherwise). */
    pending() {
      for (const id of players.keys()) if (!this.idle(id)) return true;
      return false;
    },
    /** @param {string} playerId */
    forget: playerId => players.delete(playerId),
  };
}

/** The notices of the game: one interval for every player, a title per player and tick at most. A title that cannot be sent goes to
 *  `report`, the add-on's rate-limited reporter (atlas/report.js), every time: it holds back the repeats itself.
 *  @param {{ system: any, world: any, report?: (scope: string, error: unknown) => void }} deps */
export function installNotices({ system, world, report = () => {} }) {
  const notices = createNotices({
    now: () => system.currentTick,
    send: (player, message) => {
      try { player.onScreenDisplay.setTitle(message, NOTICE_TIMES); return true; }
      catch (error) { report('notice', error); return false; }
    },
  });
  system.runInterval(guard('notice tick', () => { if (notices.pending()) notices.pump(playersNow(world, system)); }, report), 1);
  world.afterEvents.playerLeave.subscribe(guard('notice leave', ({ playerId }) => notices.forget(playerId), report));
  return notices;
}
