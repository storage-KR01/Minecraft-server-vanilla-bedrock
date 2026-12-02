// Decoded cold rasters kept between the book's captures, so zooming or panning re-reads nothing it read a moment ago. It is
// separate from the minimap's LRU (the overview must never churn that one) and only ever holds what a capture already read
// from disk. An entry expires after `ttl` ticks: a chunk scanned again in the meantime is in the minimap's memory or pending
// writes, which the capture prefers anyway, and anything older is read again. Pure: the clock is passed in. Half an hour and 6144
// chunks since 0.8.3.38 (two minutes and 4096 before): the book's frames are captured again in the background now, and each of
// those read everything explored from disk again once the two minutes had gone.
import { touch, trimOldest } from '../atlas/lru.js';

export const RASTER_CACHE_CAP = 6144;
export const RASTER_CACHE_TTL = 36000;

/** @param {{ now: () => number, cap?: number, ttl?: number }} options */
export function createRasterCache({ now, cap = RASTER_CACHE_CAP, ttl = RASTER_CACHE_TTL }) {
  if (typeof now !== 'function' || !Number.isInteger(cap) || cap < 1 || !Number.isFinite(ttl) || ttl <= 0) throw new Error('Invalid raster cache');
  /** @type {Map<string, { tick: number, raster: unknown }>} */
  const entries = new Map();
  return {
    /** @param {string} key */
    get(key) {
      const entry = entries.get(key);
      if (!entry) return undefined;
      if (now() - entry.tick > ttl) { entries.delete(key); return undefined; }
      touch(entries, key, entry); // most recently used last
      return entry.raster;
    },
    /** @param {string} key @param {unknown} raster */
    set(key, raster) {
      touch(entries, key, { tick: now(), raster });
      trimOldest(entries, cap);
    },
    /** @param {string} key */
    delete(key) { entries.delete(key); },
    clear() { entries.clear(); },
    get size() { return entries.size; },
  };
}
