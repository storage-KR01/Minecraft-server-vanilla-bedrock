// Bounded memory cache and deferred persistence. Rendering only peeks/requests;
// the service hydrates a small queue once per tick instead of reading the world
// for every cell. Pending writes own their raster so LRU eviction cannot lose it.
// The live map retains every saved chunk. The bounded-cache mode used by offline tools can evict distant entries (evictionJob).
import { isSurfaceLayer } from './layers.js';
import { MAX_ENCODED_LENGTH, SCHEMA, copyRaster, decode, encode, sameCells } from './raster.js';
import { createSavedKeys } from './saved-keys.js';
import { touch, trimOldest } from './lru.js';
import { SUMMARY_SAMPLES, createRegionStore } from './region-store.js';
import { createRecolourMemory } from './recolour-memory.js';
import { debugEvent } from './diag.js';

export const MEMORY_CAP = 1024;
// 1536 since 2026-11-18 (4096 before), for a store made without `keepExplored` (the offline tools, the tests): the farthest chunks are
// forgotten first (the region summaries keep that land at 4 blocks a cell). The game's store (minimap.js) keeps every explored chunk, so
// neither the cap nor the eviction runs there; its saved chunks shrink instead by their compact schema (raster.js SCHEMA, about 270
// characters a chunk instead of 2,049).
export const DISK_CAP = 1536;
export const REQUEST_CAP = 512;
export const MISSING_CAP = 4096;
export const PENDING_CAP = 1024;
// Coarse terrain is a disposable presentation cache, never persisted as a
// completed chunk. Four distant minimaps fit without evicting one another.
export const PREVIEW_CAP = 512;
export const CHANGE_CAP = 256;
/** The chunks whose latest change the store keeps past the ring of CHANGE_CAP (one entry a chunk, the oldest dropped first): a reader
 *  that fell behind (the minimap while the live map held the actionbar, a tile set taken back, the live map's tiles kept for the next
 *  opening) gets the chunks that changed instead of an overflow, which drew every tile anew and showed land already drawn being drawn
 *  again (2026-11-17: "se repiten zonas que ya habían sido pintadas correctamente"). */
export const LAST_CHANGE_CAP = 8192;
export const RETRY_MS = 2000;
/** A store at DISK_CAP forgets this share of it at once, so the work comes in rare batches instead of one eviction per new chunk. */
export const EVICT_SHARE = 0.05;
export const EVICT_BATCH = Math.ceil(DISK_CAP * EVICT_SHARE);
/** Saved chunks one flush call deletes while evicting, and (below) saved keys it ranks: the eviction is spread over ticks. */
export const EVICT_STEP = 32;
const EVICT_RANK_STEP = 256;
export const DISK_PREFIX = 'ifa:c';
/** One changed region summary is written every this many flush calls (a flush runs every tick): one property write every 10 s at most.
 *  A region is its whole summary (up to ~25 KB) and the previews of a walk change one every second: written every 20 calls, the game
 *  logged "11.55 MB of dynamic properties were saved during the last minute, exceeding the 10 MB threshold" (2026-11-16). */
export const REGION_FLUSH_EVERY = 200;
/** What the store writes to the world in any minute, chunks and regions together (characters): a third of the game's warning threshold
 *  (10 MB a minute). Past it the writes wait in memory for the next minute; nothing is lost while the world stays open. */
export const SAVE_BYTES_PER_MINUTE = 3 * 1024 * 1024;
/** How often the game's store writes, when it is given `saveEveryMs` (minimap.js): all its writes in one burst of SAVE_BURST_MS a minute.
 *  The game saves a pack's world properties whole whenever one of them changed: with about 2,200 chunks saved (some 5-6 MB) it logged
 *  "17.95 MB of dynamic properties were saved during the last minute" while this store wrote 220 KB in it (2026-11-16): a write every
 *  tick made the game save everything again two or three times a minute. */
// Every 2 minutes since 2026-11-16 evening (1 before): with 6 MB saved, a burst a minute still logged 12.5-25 MB a minute (two to
// four of the game's saves of the whole); one burst every 2 minutes, short enough for one save, keeps it near 3 MB a minute.
export const SAVE_EVERY_MS = 120_000;
/** The length of a burst, and the chunks a flush call may write within it (the minimap calls it every tick). */
export const SAVE_BURST_MS = 1_000;
export const SAVE_BURST_BUDGET = 24;
/** The room a region write needs under SAVE_BYTES_PER_MINUTE (a full region summary is about 25 KB). */
const REGION_WRITE_ROOM = 32 * 1024;
/** How often (flush calls, about a tick each) a saved region is looked at for the earlier schema (region-store.js migrate). */
export const MIGRATE_EVERY = 40;
/** The regions of recolour bits (recolour-memory.js, some 50 characters each) one flush call writes, with the room they need. */
export const RECOLOUR_WRITES = 8;
const RECOLOUR_ROOM = 1024;
/** The chunks saved in the earlier schemas ('D', '5') are rewritten in raster.js SCHEMA by a background pass, inside the save bursts only
 *  (convertStep): a flush call of a burst works for at most CONVERT_TICK_MS after its own writes, and not when those stopped at the
 *  burst's budget (more chunks wait); a burst converts CONVERT_BURST_CHUNKS chunks at most (a chunk already in SCHEMA is only read, and
 *  counts against the time alone); and it writes only while the minute's writes stay under CONVERT_BYTES_PER_MINUTE (half
 *  SAVE_BYTES_PER_MINUTE: the rest is the gameplay's). A chunk costs about 16 us in Node (a read, the old text decoded, the new one
 *  encoded and decoded back, the cells compared): some 0.8-1.6 ms in the game, so a burst of 20 calls converts some 55-95 chunks and
 *  the user's 17,171 (2026-11-22) take about 6-10 hours of play, however short the sessions (the walk goes on where the last stopped).
 *  4 ms since 2026-11-23 (8 before): the game's ticks already run 7-18 ms. */
export const CONVERT_TICK_MS = 4;
export const CONVERT_BURST_CHUNKS = 192;
export const CONVERT_BYTES_PER_MINUTE = SAVE_BYTES_PER_MINUTE / 2;
/** The world property of the conversion (its own prefix: not a chunk (DISK_PREFIX), a region (region-store.js), recolour bits
 *  (recolour-memory.js) or a retired key (retired-keys.js)). FORMAT_MARK: done, every saved chunk is in SCHEMA (the schema and a
 *  version); a later session that reads it lists and reads no chunk for the walk. While the walk runs it holds where the walk is:
 *  FORMAT_MARK, '>' and the JSON of {at, left, over} (convertState), written at most once a burst, so the next session goes on from it.
 *  A chunk an earlier build saves after it stays in its schema, read as it is, until it is written again or read whole (convertRead). */
export const FORMAT_KEY = 'ifa:fmt';
export const FORMAT_MARK = `${SCHEMA}1`;
/** The walk's order, which FORMAT_KEY's place refers to: the saved chunk keys sorted by their bucket (convertBucket, CONVERT_BUCKETS of
 *  them, walked in order), each bucket in the order of the listing. A place is a bucket: a session that stops inside one walks it again
 *  (its chunks in SCHEMA are only read). Fixed for FORMAT_MARK: other buckets are another version. */
export const CONVERT_BUCKETS = 256;
/** The keys a walk leaves behind (a read that threw CONVERT_READ_TRIES times in a session, a value that does not decode, a write that
 *  threw), kept in FORMAT_KEY for the next session to look at again; past CONVERT_LEFT_CAP the next session walks again from the start. */
export const CONVERT_LEFT_CAP = 32;
export const CONVERT_READ_TRIES = 3;
/** The chunks get() read whole in an earlier schema, waiting for their conversion (convertRead), at most. */
export const CONVERT_READ_CAP = 256;
/** The walk's preparation (convertPrepare: FORMAT_KEY read, the saved ids sorted into buckets) a flush call outside the bursts: no
 *  write, so it need not wait for one. The user's 18,400 ids take about 1.4 ms in Node (2026-11-23), some 70-140 ms in the game: a few
 *  seconds of play once a session, and the bursts after it convert from their first call. */
export const CONVERT_LIST_MS = 1;
/** A saved chunk key's bucket of the walk: FNV-1a of its characters after DISK_PREFIX. @param {string} key @returns {number} */
export function convertBucket(key) {
    let hash = 0x811c9dc5;
    for (let i = DISK_PREFIX.length; i < key.length; i++) hash = Math.imul(hash ^ key.charCodeAt(i), 0x01000193);
    return (hash >>> 0) % CONVERT_BUCKETS;
}
/** @param {string} dimensionId */
function dimensionTag(dimensionId) { return dimensionId.slice(10, 11) || '?'; }
/** @param {number} value */
function coordinate(value) { return (value < 0 ? 'n' : 'p') + Math.abs(value).toString(36); }
/** @param {string} dimensionId @param {number} layerY @param {number} cx @param {number} cz */
export function chunkKey(dimensionId, layerY, cx, cz) { return `${dimensionId}:${layerY}:${cx}:${cz}`; }
/** The layer is always two base-36 digits: with one digit for the deep layers, the sign letters n and p (base-36 digits themselves)
 *  made two chunks share a key (layer -61 at x 905 and layer 69 at x 5 both wrote `3pp5`).
 *  @param {string} dimensionId @param {number} layerY @param {number} cx @param {number} cz */
export function diskKey(dimensionId, layerY, cx, cz) {
    return `${DISK_PREFIX}${dimensionTag(dimensionId)}${(layerY + 64).toString(36).padStart(2, '0')}${coordinate(cx)}_${coordinate(cz)}`;
}
/** The key the earlier builds wrote for a deep layer (one base-36 digit), or undefined when it is the same as diskKey's: the chunks saved
 *  under it are still read. @param {string} dimensionId @param {number} layerY @param {number} cx @param {number} cz */
export function legacyDiskKey(dimensionId, layerY, cx, cz) {
    const layer = (layerY + 64).toString(36);
    return layer.length === 1 ? `${DISK_PREFIX}${dimensionTag(dimensionId)}${layer}${coordinate(cx)}_${coordinate(cz)}` : undefined;
}
/** The saved key of a chunk among `ids` (the world's saved ids, atlas/saved-keys.js): its own, else an earlier build's.
 *  @param {ReadonlySet<string>} ids @param {string} dimensionId @param {number} layerY @param {number} cx @param {number} cz
 *  @returns {string|undefined} */
export function savedKeyOf(ids, dimensionId, layerY, cx, cz) {
    const key = diskKey(dimensionId, layerY, cx, cz);
    if (ids.has(key)) return key;
    const legacy = legacyDiskKey(dimensionId, layerY, cx, cz);
    return legacy !== undefined && ids.has(legacy) ? legacy : undefined;
}
/** The address a saved key names, read back (the coordinates sit in the key, so eviction needs no per-chunk metadata). A key of the
 *  earlier builds wrote the deep layers with one digit, so an old key can read two ways; both are returned, and a caller that must
 *  not lose a nearby chunk takes the nearer. Anything that is not a key written by diskKey reads as undefined.
 *  @param {string} key @returns {{tag:string, readings:Array<{layerY:number,cx:number,cz:number}>}|undefined} */
export function readDiskKey(key) {
    if (!key.startsWith(DISK_PREFIX)) return undefined;
    const body = key.slice(DISK_PREFIX.length);
    const split = body.indexOf('_');
    if (split < 0) return undefined;
    const cz = signedCoordinate(body.slice(split + 1));
    if (cz === undefined) return undefined;
    /** @type {Array<{layerY:number,cx:number,cz:number}>} */
    const readings = [];
    for (const width of [1, 2]) {
        const layer = body.slice(1, 1 + width), cx = signedCoordinate(body.slice(1 + width, split));
        // Two digits may start with a zero (the padded deep layers); one digit is an old key's.
        const digits = width === 2 ? /^[0-9a-z]{2}$/.test(layer) : canonicalBase36(layer);
        if (cx !== undefined && digits) readings.push({ layerY: parseInt(layer, 36) - 64, cx, cz });
    }
    return readings.length ? { tag: body[0], readings } : undefined;
}
/** The chunk a saved key names in one dimension and layer, or undefined when it names none there (the Atlas book's map lists the
 *  saved chunks of the layer it draws, map/overview.js). Of the two ways a key can read, the one of that layer is taken.
 *  @param {string} key @param {string} dimensionId @param {number} layerY @returns {{cx:number,cz:number}|undefined} */
export function savedChunkAt(key, dimensionId, layerY) {
    const read = typeof key === 'string' ? readDiskKey(key) : undefined;
    if (!read || read.tag !== dimensionTag(dimensionId)) return undefined;
    const reading = read.readings.find(r => r.layerY === layerY);
    return reading ? { cx: reading.cx, cz: reading.cz } : undefined;
}
/** @param {string} text @returns {boolean} base 36 as Number.prototype.toString writes it: digits, no leading zero */
function canonicalBase36(text) { return /^[0-9a-z]+$/.test(text) && parseInt(text, 36).toString(36) === text; }
/** coordinate() read back. @param {string} text @returns {number|undefined} */
function signedCoordinate(text) {
    const sign = text[0], magnitude = text.slice(1);
    if ((sign !== 'n' && sign !== 'p') || !canonicalBase36(magnitude)) return undefined;
    const value = parseInt(magnitude, 36);
    return sign === 'n' ? (value === 0 ? undefined : -value) : value;
}
/** The address a chunkKey names. @param {string} key @returns {Address} */
function addressOf(key) {
    const parts = key.split(':');
    const cz = Number(parts.pop()), cx = Number(parts.pop()), layerY = Number(parts.pop());
    return { dimensionId: parts.join(':'), layerY, cx, cz };
}
/** Eviction order: the larger, the sooner a saved chunk is forgotten. Another dimension, then another cave band, count as farther than
 *  any chunk of the writer's own layer; the surface layer ranks with the writer's layer, so a long cave session forgets the bands the
 *  player left before it touches the surface map. Within a class, the farther from the writer (squared chunk distance) goes first.
 *  1e15 is above any squared distance a world border allows (about 3e13), and below 2^53, so the sum stays exact.
 *  @param {string} tag @param {{layerY:number,cx:number,cz:number}} reading @param {{tag:string,layerY:number,cx:number,cz:number}} writer */
function evictionRank(tag, reading, writer) {
    const away = (reading.cx - writer.cx) ** 2 + (reading.cz - writer.cz) ** 2;
    const sameClass = reading.layerY === writer.layerY || isSurfaceLayer(reading.layerY);
    return (tag !== writer.tag ? 2e15 : sameClass ? 0 : 1e15) + away;
}

/** @typedef {ReturnType<typeof import('./raster.js').createRaster>} Raster */
/** @typedef {{dimensionId:string,layerY:number,cx:number,cz:number}} Address */
/** @typedef {Address & {revision:number,detail:'exact'|'preview'|'removed',refinement:boolean,samples?:number}} Change
 *  `samples`: a preview's columns read so far (a view drawn only from the 2-block grid on skips the earlier ones). */
/** The columns a preview is read to at the 2-block grid (scanner.js GRID_SAMPLES): from there it is drawn as it is, so a view drawn only
 *  from exact land (the minimap, 2026-11-19) shows it from then on. */
export const GRID_PREVIEW_SAMPLES = 64;
/** `onInfo` receives the one line a session says about a full disk (scope, text); `onWarn` the failures. `savedKeys` is the index of
 *  the world's saved ids that the store keeps current with its writes and deletes (atlas/saved-keys.js; the Atlas book's captures read
 *  the same one), so the ids are listed once a session.
 *  `saveEveryMs`: write only in a burst of SAVE_BURST_MS once every this many ms (the game's store, SAVE_EVERY_MS); without it every
 *  flush call writes (tests, tools).
 *  @param {import('@minecraft/server').World} world @param {{onWarn?:(scope:string,error:unknown)=>void,onInfo?:(scope:string,text:string)=>void,now?:()=>number,
 *    savedKeys?:import('./saved-keys.js').SavedKeys, saveEveryMs?:number, keepExplored?:boolean, lastChangeCap?:number}} [options] lastChangeCap: LAST_CHANGE_CAP, for tests. */
export function createStore(world, options = {}) {
    const now = options.now ?? (() => Date.now());
    // The published runtime is an exploration journal, not a disposable disk cache. Keep the
    // same property keys/schemas that every reader knows. Only RAM and per-minute writes are
    // bounded in that mode: an exact map must grow as new land is explored.
    const keepExplored = options.keepExplored === true;
    const savedKeys = options.savedKeys ?? createSavedKeys();
    /** The region summaries of the saved land (region-store.js): every chunk saved or read is noted, the changed regions are written
     *  back one every REGION_FLUSH_EVERY flushes. */
    /** The writes of the last minute (when, characters) and their sum, for SAVE_BYTES_PER_MINUTE; `deferred` counts the flushes that
     *  stopped at it. @type {Array<[number, number]>} */
    const writes = [];
    let minuteChars = 0, deferred = 0;
    /** The characters written in the last minute. */
    const recentBytes = () => {
        const since = now() - 60_000;
        while (writes.length > 0 && writes[0][0] < since) minuteChars -= /** @type {[number, number]} */ (writes.shift())[1];
        return minuteChars;
    };
    /** @param {unknown} value */
    const spend = value => { if (typeof value === 'string') { writes.push([now(), value.length]); minuteChars += value.length; } };
    // The region store writes through this, so its writes count against the same minute.
    const counted = {
        getDynamicProperty: (/** @type {string} */ key) => world.getDynamicProperty(key),
        setDynamicProperty: (/** @type {string} */ key, /** @type {string|undefined} */ value) => { world.setDynamicProperty(key, value); spend(value); },
        // The region store lists the saved regions for its migration (region-store.js migrate): without it the migration stopped at its
        // first call in the game (2026-11-20), the tests' worlds having the listing.
        getDynamicPropertyIds: () => world.getDynamicPropertyIds(),
    };
    const regions = createRegionStore(counted, { savedKeys, onWarn: options.onWarn });
    let migrateCalls = 0;
    let flushes = 0;
    /** The burst being written (until `burstUntil`) and when the next may start; `bursts` counts them. */
    /** The region keys (summaries and recolour bits) written in this burst: each once. @type {Set<string>} */ const burstRegions = new Set();
    let burstUntil = -Infinity, nextBurst = -Infinity, bursts = 0;
    /** For diag.js: chunks written, settled with no write, rescans not queued, read-backs avoided and made, failed writes, refused puts. */
    const counts = { written: 0, unchanged: 0, rescans: 0, avoided: 0, readBacks: 0, failed: 0, refused: 0 };
    /** The counts when the burst began (its event). @type {typeof counts|undefined} */
    let burstFrom;
    /** The background conversion (convertStep). `phase`: reading FORMAT_KEY ('start'), listing the saved chunk keys of the buckets from
     *  `at` on into `buckets` ('list', a few a call: the listing iterator), looking again at the keys an earlier session left in a bucket
     *  before `at` ('retry'), walking the buckets ('walk', `cursor` in bucket `at`), then over for the session ('ended'). `left` and `over`:
     *  the keys this session leaves behind (CONVERT_LEFT_CAP) and whether there were more. `converted` this burst (CONVERT_BURST_CHUNKS),
     *  `readTries` the reads that threw by key, `stateBurst` the burst FORMAT_KEY was last written in, `stateDue` whether it is behind.
     *  @type {'start'|'list'|'retry'|'walk'|'ended'} */
    let phase = 'start';
    let at = 0, cursor = 0, retryAt = 0, over = false, listed = 0, walked = 0;
    let convertLooked = 0, convertRetryAt = 0, stateBurst = -1, stateDue = false;
    /** Whether FORMAT_KEY says FORMAT_MARK: read at the conversion's first step, or written after a clean walk. */
    let marked = false;
    /** @type {Iterator<string>|undefined} */ let listing;
    /** FORMAT_KEY's value as read at the start or last written: the same place is not written again. @type {unknown} */ let stateRead;
    /** @type {Array<string[]|undefined>} */ let buckets = [];
    /** @type {string[]} */ let retryKeys = [];
    /** @type {string[]} */ const left = [];
    /** @type {Map<string, number>} */ const readTries = new Map();
    /** The chunks get() read whole from their own key in an earlier schema: converted in the bursts before the walk (convertRead).
     *  @type {Set<string>} */
    const readStale = new Set();
    /** For diag.js: chunks rewritten, values left as they were (they do not decode), keys whose read threw CONVERT_READ_TRIES times,
     *  conversions that failed (a write that threw, or a new text that did not read back the same cells), characters saved, keys walked. */
    const conversion = { converted: 0, undecodable: 0, unreadable: 0, failed: 0, saved: 0, looked: 0 };
    /** The conversion's counts and where it is: the keys left to walk of this session's (undefined until listed), whether the session's
     *  walk is over (`done`), whether the world is marked done, the phase, the bucket, the keys left behind and the reads queued. */
    const conversionStats = () => {
        const of = phase === 'start' || phase === 'list' ? undefined : listed + retryKeys.length;
        return { ...conversion, left: of === undefined ? undefined : of - walked, of, done: phase === 'ended', marked, phase, at,
            behind: left.length, queued: readStale.size };
    };
    /** Whether a flush call may write now, and how many chunks: always `budget` without `saveEveryMs`; with it, SAVE_BURST_BUDGET within a
     *  burst and nothing between bursts. A burst starts once SAVE_EVERY_MS has passed and something waits to be written.
     *  @param {number} budget @returns {number} */
    function burstBudget(budget) {
        const every = options.saveEveryMs;
        if (!every) return budget;
        const t = now();
        if (t < burstUntil) return Math.max(budget, SAVE_BURST_BUDGET);
        if (burstFrom !== undefined) {
            const from = burstFrom, number = bursts;
            burstFrom = undefined;
            debugEvent('save', () => `burst ${number} done: ${counts.written - from.written} written, ${counts.unchanged - from.unchanged} unchanged, `
                + `${counts.failed - from.failed} failed, ${pending.size} pending`);
        }
        if (t < nextBurst || (pending.size === 0 && regions.dirty() === 0)) return 0;
        burstUntil = t + SAVE_BURST_MS;
        nextBurst = t + every;
        burstRegions.clear();
        convertLooked = 0;
        bursts++;
        burstFrom = { ...counts };
        return Math.max(budget, SAVE_BURST_BUDGET);
    }
    /** Every saved chunk key. @returns {string[]} */
    const savedChunkKeys = () => [...savedKeys.ids(world)].filter(id => id.startsWith(DISK_PREFIX));
    /** @type {Map<string,Raster>} */
    const memory = new Map();
    /** @type {Map<string,Raster & {samples:number}>} */
    const previews = new Map();
    /** `base`: the cells saved under the key when the store read or wrote them, compared with instead of a read back.
     *  @type {Map<string,Address & {raster:Raster,retryAt:number,base?:Raster}>} */
    const pending = new Map();
    /** The rasters saved as they are (read from their own key, in any schema decode reads, or written): a scan finding them again is not
     *  queued.
     *  Objects, not texts. An eviction starts it over and marks nothing while it runs (it may delete any key it did not keep).
     *  @type {WeakSet<object>} */
    let clean = new WeakSet();
    /** @type {Map<string,Address>} */
    const requests = new Map();
    /** @type {Set<string>} */
    const missing = new Set();
    /** @type {Set<string>} */
    const dirty = new Set();
    /** The saved chunks already in the colours of their biome (scanner.js lookAt), kept across sessions; a bit is written once its chunk's
     *  text on disk is the one it stands for: nothing pending, nothing marked for a rescan. */
    const recolour = createRecolourMemory(counted, { savedKeys, onWarn: options.onWarn, settled: key => !pending.has(key) && !dirty.has(key) });
    /** @type {Map<string,number>} */
    const failedReads = new Map();
    /** @type {number|undefined} */
    let diskCount;
    let revision = 0;
    /** @type {Change[]} Bounded ring of visible changes; no world reads. */
    const changes = [];
    /** @type {Map<string, Change>} */
    const lastChange = new Map();
    /** The newest revision dropped from lastChange: a reader older than it gets an overflow. `lateReads` counts the readers it served. */
    let forgottenRevision = 0, lateReads = 0;
    let invalidationRevision = 0;
    /** The chunk keys of the latest invalidations, by invalidation revision (a ring of CHANGE_CAP): the scanner restarts only those.
     *  @type {string[]} */
    const invalidatedKeys = [];
    /** Preview sample counts that advanced in place, which changes how a view paints the chunk (the interpolation stage, or whether it
     *  hides behind a fallback band) without changing a cell, so without a store revision. A view that reuses chunks it resolved
     *  earlier starts over when this moves. */
    let previewAdvances = 0;
    let countRetryAt = 0;
    /** The eviction in progress (one bounded step per flush call; it returns how many chunks it forgot), and the earliest time another
     *  may start after one that freed nothing.
     *  @type {Generator<void,number,void>|undefined} */
    let eviction;
    let evictBlockedUntil = 0;
    /** The chunk the store wrote last: where an eviction of a disk over its cap is centred. @type {Address|undefined} */
    let lastWritten;
    let announcedFull = false;
    /** The saved chunk keys the last count enumerated, kept until the end of that flush so an eviction it finds necessary reuses them:
     *  one enumeration of the world's property ids per eviction. @type {string[]|undefined} */
    let enumerated;
    /** @param {string} key @param {Change['detail']} detail @param {boolean} refinement @param {number} [samples] a preview's */
    function changed(key, detail, refinement, samples) {
        const { dimensionId, layerY, cx, cz } = addressOf(key);
        revision++;
        const change = { revision, dimensionId, layerY, cx, cz, detail, refinement, ...(samples === undefined ? {} : { samples }) };
        changes[revision % CHANGE_CAP] = change;
        // The latest change of each chunk, in revision order (moved to the end), the oldest dropped past LAST_CHANGE_CAP.
        lastChange.delete(key);
        lastChange.set(key, change);
        if (lastChange.size > (options.lastChangeCap ?? LAST_CHANGE_CAP)) {
            const [oldest, dropped] = /** @type {[string, Change]} */ (lastChange.entries().next().value);
            lastChange.delete(oldest);
            forgottenRevision = dropped.revision;
        }
    }
    /** The changes after revision `since`: from the ring while it holds them (every change, in order), else the latest change of each chunk
     *  that changed since (LAST_CHANGE_CAP); `overflow` only when even those are gone, or `since` is not a revision of this store.
     *  @param {number} since */
    function changesSince(since) {
        /** @type {Change[]} */ const recent = [];
        if (!Number.isInteger(since) || since > revision) return { revision, overflow: true, changes: recent };
        if (since >= revision - CHANGE_CAP) {
            for (let n = since + 1; n <= revision; n++) recent.push(changes[n % CHANGE_CAP]);
            return { revision, overflow: false, changes: recent };
        }
        if (since < forgottenRevision) return { revision, overflow: true, changes: recent };
        lateReads++;
        for (const change of lastChange.values()) if (change.revision > since) recent.push(change);
        return { revision, overflow: false, changes: recent };
    }
    /** @param {string} scope @param {unknown} error */
    function warn(scope, error) { options.onWarn?.(scope, error); }
    /** @param {Set<string>} set @param {string} key @param {number} cap */
    function remember(set, key, cap) {
        touch(set, key);
        trimOldest(set, cap);
    }
    /** @param {string} key @param {Raster} raster */
    function cache(key, raster) {
        const differs = !sameCells(memory.get(key), raster);
        const refinement = !memory.has(key);
        memory.delete(key);
        memory.set(key, raster);
        while (memory.size > MEMORY_CAP) {
            const oldest = /** @type {string} */ (memory.keys().next().value);
            memory.delete(oldest); changed(oldest, 'removed', false);
        }
        missing.delete(key);
        failedReads.delete(key);
        requests.delete(key);
        previews.delete(key);
        if (differs) changed(key, 'exact', refinement);
    }
    /** @returns {number|undefined} */
    function persistedChunks() {
        if (diskCount !== undefined) return diskCount;
        if (now() < countRetryAt) return undefined;
        try {
            enumerated = savedChunkKeys();
            diskCount = enumerated.length;
            return diskCount;
        } catch (error) {
            countRetryAt = now() + RETRY_MS;
            warn('store count', error);
            return undefined; // An unreadable count never grants new disk capacity.
        }
    }
    /** Synchronous scanner read. Render callers use peek/request instead.
     * @param {string} dimensionId @param {number} layerY @param {number} cx @param {number} cz @returns {Raster|undefined} */
    function get(dimensionId, layerY, cx, cz) {
        const key = chunkKey(dimensionId, layerY, cx, cz);
        const cached = memory.get(key) ?? pending.get(key)?.raster;
        if (cached !== undefined) { cache(key, cached); return cached; }
        if (missing.has(key) || now() < (failedReads.get(key) ?? 0)) return undefined;
        const disk = diskKey(dimensionId, layerY, cx, cz), legacy = legacyDiskKey(dimensionId, layerY, cx, cz);
        // Once listed the index is complete (every saved id, the one-digit keys too; this store, the only writer of chunk keys, keeps it
        // and drops it after a write that threw): a chunk under neither key was never saved, no read.
        const indexed = savedKeys.has(disk), legacyIndexed = legacy === undefined ? false : savedKeys.has(legacy);
        if (indexed === false && legacyIndexed === false) {
            remember(missing, key, MISSING_CAP);
            return undefined;
        }
        let text, fromLegacy = false;
        try {
            text = indexed === false ? undefined : world.getDynamicProperty(disk);
            // A deep layer saved by an earlier build sits under its one-digit key.
            if (text === undefined && legacy !== undefined && legacyIndexed !== false) { text = world.getDynamicProperty(legacy); fromLegacy = true; }
        }
        catch (error) {
            failedReads.set(key, now() + RETRY_MS);
            trimOldest(failedReads, REQUEST_CAP);
            warn('store read', error);
            return undefined;
        }
        const raster = typeof text === 'string' ? decode(text) : undefined;
        if (!raster) {
            // Old/corrupt entries are overwritten by a fresh scan, not deleted
            // in the hot read path. Their reserved disk slot remains accurate.
            remember(missing, key, MISSING_CAP);
            return undefined;
        }
        // The cells saved under the chunk's own key, in any schema decode reads ('D' and '5' too: not rewritten for being read or scanned
        // again unchanged, the background conversion rewrites them, convertStep). The one-digit key's is written anew by the next scan,
        // under the chunk's own key, as before.
        if (!fromLegacy && eviction === undefined) clean.add(raster);
        // A chunk of an earlier schema read whole is converted in a later burst (convertRead): one an earlier build saved after the
        // world was marked done, or one the walk has not reached yet.
        if (!fromLegacy && /** @type {string} */ (text)[0] !== SCHEMA) remember(readStale, disk, CONVERT_READ_CAP);
        cache(key, raster);
        regions.note(dimensionId, layerY, cx, cz, raster);
        return raster;
    }
    /** @param {string} dimensionId @param {number} layerY @param {number} cx @param {number} cz */
    function peek(dimensionId, layerY, cx, cz) {
        const key = chunkKey(dimensionId, layerY, cx, cz);
        return memory.get(key) ?? previews.get(key);
    }
    /** Coarse previews cannot satisfy a scanner's authoritative get().
     * @param {string} dimensionId @param {number} layerY @param {number} cx @param {number} cz */
    function peekPreview(dimensionId, layerY, cx, cz) { return previews.get(chunkKey(dimensionId, layerY, cx, cz)); }
    /** peekPreview by an already built chunkKey (the scanner keeps one per candidate). @param {string} key */
    function peekPreviewKey(key) { return previews.get(key); }
    /** The chunk read whole, by an already built chunkKey (memory only, as peek). @param {string} key */
    function peekWholeKey(key) { return memory.get(key); }
    /** @param {string} dimensionId @param {number} layerY @param {number} cx @param {number} cz @param {Raster} raster @param {number} [samples]
     *  @param {boolean} [owned] the raster is the store's from now on (the scanner's, built for this call): kept as it is, not copied */
    function putPreview(dimensionId, layerY, cx, cz, raster, samples = 16, owned = false) {
        const key = chunkKey(dimensionId, layerY, cx, cz);
        const prior = previews.get(key);
        // Into the region's summary, which is saved: a preview is dropped past PREVIEW_CAP and never written, so the land a fast flight
        // only previewed was lost behind the player (2026-11-16). From SUMMARY_SAMPLES columns, one a cell of the summary.
        // Up to the 2-block grid only: past it a cell of the summary is already read four times over, and the whole chunk notes it again.
        if (samples >= SUMMARY_SAMPLES && samples <= GRID_PREVIEW_SAMPLES && (prior === undefined || prior.samples < SUMMARY_SAMPLES || !sameCells(prior, raster))) {
            regions.note(dimensionId, layerY, cx, cz, raster, true);
        }
        if (prior && sameCells(prior, raster)) {
            // Quality metadata may advance without changing any displayed cell.
            // Preserve the immutable colour/height snapshot and render revision.
            if (prior.samples !== samples) previewAdvances++;
            const reached = prior.samples < GRID_PREVIEW_SAMPLES && samples >= GRID_PREVIEW_SAMPLES;
            prior.samples = samples;
            if (reached && !memory.has(key)) changed(key, 'preview', true, samples);
            return;
        }
        previews.delete(key);
        // The faces and the canopy and water marks come along: a preview at the 2-block grid is drawn in 3D as it is (view.js flattened).
        previews.set(key, owned ? Object.assign(raster, { samples }) : { ...copyRaster(raster), samples });
        if (!memory.has(key)) changed(key, 'preview', true, samples);
        while (previews.size > PREVIEW_CAP) {
            const oldest = /** @type {string} */ (previews.keys().next().value);
            if (!memory.has(oldest)) changed(oldest, 'removed', false);
            previews.delete(oldest);
        }
    }
    /** @param {string} dimensionId @param {number} layerY @param {number} cx @param {number} cz */
    function dropPreview(dimensionId, layerY, cx, cz) {
        const key = chunkKey(dimensionId, layerY, cx, cz);
        if (previews.delete(key) && !memory.has(key)) changed(key, 'removed', false);
    }
    /** Teleports and layer changes release the approximations nobody reads now, retaining other players' interests. A preview read to
     * the 2-block grid (GRID_PREVIEW_SAMPLES) stays: the minimap draws it as it is, so the band a player goes back to (or the band they
     * just left, which a new band falls back to, view.js resolveChunk) shows at once, and its scan goes on from it (scanner.js workFor)
     * instead of reading it all again; in the user's caves (2026-11-19) the band changed 12 times in 30 s and every change threw the band
     * left away. PREVIEW_CAP still bounds them. Persisted exact exploration is untouched.
     * @param {Set<string>} keys */
    function retainPreviews(keys) {
        for (const [key, preview] of previews) if (!keys.has(key) && preview.samples < GRID_PREVIEW_SAMPLES) {
            previews.delete(key);
            if (!memory.has(key)) changed(key, 'removed', false);
        }
    }
    /** Bounded deduplicated queue: admission does no world IO.
     * @param {string} dimensionId @param {number} layerY @param {number} cx @param {number} cz */
    function request(dimensionId, layerY, cx, cz) {
        const key = chunkKey(dimensionId, layerY, cx, cz);
        if (memory.has(key) || missing.has(key) || requests.has(key) || requests.size >= REQUEST_CAP
            || now() < (failedReads.get(key) ?? 0)) return;
        requests.set(key, { dimensionId, layerY, cx, cz });
    }
    /** The queued saved chunks and region summaries, `budget` reads in all: a region a view asked for (region-store.js peek) first, one
     *  at most, so a view of explored land fills in from its summaries while its chunks follow.
     *  @param {number} [budget] @param {number} [deadline] @returns {number} successful loads */
    function hydrate(budget = 8, deadline = Infinity) {
        let loaded = 0, attempts = budget > 0 ? regions.loadQueued(1) : 0;
        for (const [key, entry] of requests) {
            if (attempts >= budget || now() >= deadline) break;
            attempts++;
            requests.delete(key);
            if (get(entry.dimensionId, entry.layerY, entry.cx, entry.cz)) loaded++;
        }
        return loaded;
    }
    /** Returns false under persistence backpressure; scanner keeps its work.
     * @param {string} dimensionId @param {number} layerY @param {number} cx @param {number} cz @param {Raster} raster */
    function put(dimensionId, layerY, cx, cz, raster) {
        const key = chunkKey(dimensionId, layerY, cx, cz);
        const queued = pending.get(key);
        const prior = memory.get(key) ?? queued?.raster;
        const same = prior !== undefined && sameCells(prior, raster);
        // A scan that found what is saved (an edit nothing on top shows, a recolour that kept the colours): nothing to write.
        if (same && clean.has(prior)) {
            counts.rescans++;
            cache(key, prior);
            dirty.delete(key);
            return key;
        }
        if (queued === undefined && pending.size >= PENDING_CAP) { counts.refused++; return false; }
        // Own a snapshot, faces and bits included: a producer can reuse its scratch raster without silently mutating frames or the
        // raster-keyed downsampling cache.
        const snapshot = same ? prior : copyRaster(raster);
        const base = queued !== undefined ? queued.base : prior !== undefined && clean.has(prior) ? prior : undefined;
        cache(key, snapshot);
        dirty.delete(key);
        pending.set(key, { dimensionId, layerY, cx, cz, raster: snapshot, retryAt: 0, base });
        return key;
    }
    /** @param {string} dimensionId @param {number} layerY @param {number} cx @param {number} cz */
    function has(dimensionId, layerY, cx, cz) {
        const key = chunkKey(dimensionId, layerY, cx, cz);
        return memory.has(key) || !missing.has(key);
    }
    /** The one line a session says about a full disk. @param {string} text */
    function announceFull(text) {
        if (announcedFull) return;
        announcedFull = true;
        options.onInfo?.('store full', text);
    }
    /** Makes room on a full disk by forgetting the saved chunks farthest from `writer`, about EVICT_SHARE of the cap. The saved keys are
     *  ranked from the coordinates they carry (readDiskKey), spread over ticks: each `next()` ranks EVICT_RANK_STEP keys or deletes
     *  EVICT_STEP of them. Not forgotten: the chunks held in memory (what the minimap is drawing) and the pending writes,
     *  both as they were when the eviction started. A key it cannot read is left alone.
     *  @param {{tag:string,layerY:number,cx:number,cz:number}} writer @param {string[]} saved every saved chunk key, enumerated once
     *  @returns {Generator<void,number,void>} the number of chunks forgotten */
    function* evictionJob(writer, saved) {
        let work = 0;
        /** @type {Set<string>} */
        const keep = new Set();
        for (const entry of pending.values()) keep.add(diskKey(entry.dimensionId, entry.layerY, entry.cx, entry.cz));
        for (const key of memory.keys()) {
            const at = addressOf(key);
            keep.add(diskKey(at.dimensionId, at.layerY, at.cx, at.cz));
            if (++work % EVICT_RANK_STEP === 0) yield;
        }
        /** @type {string[]} */
        const candidates = [];
        const ranks = new Float64Array(saved.length);
        for (const id of saved) {
            const read = keep.has(id) ? undefined : readDiskKey(id);
            if (read) {
                // A key that reads two ways is as near as its nearer reading: it is forgotten only when both are far.
                let rank = Infinity;
                for (const reading of read.readings) rank = Math.min(rank, evictionRank(read.tag, reading, writer));
                ranks[candidates.length] = rank;
                candidates.push(id);
            }
            if (++work % EVICT_RANK_STEP === 0) yield;
        }
        const take = Math.min(candidates.length, saved.length - DISK_CAP + EVICT_BATCH);
        if (take <= 0) return 0;
        // The take-th largest rank is the cut: everything above it goes, then enough of the ties to make up the batch.
        const cut = ranks.slice(0, candidates.length).sort()[candidates.length - take];
        const doomed = candidates.filter((_, i) => ranks[i] > cut);
        for (let i = 0; i < candidates.length && doomed.length < take; i++) if (ranks[i] === cut) doomed.push(candidates[i]);
        yield;
        let forgotten = 0, visited = 0;
        for (const key of doomed) {
            // Another eviction may have retired it since the keys were listed: the index of saved ids says, without a read of the chunk's
            // text (some 3 KB, thousands of them for a disk far over the cap), or, when the index was dropped after a failed write, a read.
            const known = savedKeys.has?.(key);
            if (known === true || (known === undefined && world.getDynamicProperty(key) !== undefined)) {
                world.setDynamicProperty(key, undefined);
                savedKeys.deleted(key);
                if (diskCount !== undefined) diskCount = Math.max(0, diskCount - 1);
                forgotten++;
            }
            if (++visited % EVICT_STEP === 0) yield;
        }
        return forgotten;
    }
    /** A write found the disk full. Starts an eviction centred on that chunk, or finds the disk was not full after all (a stale count).
     *  @param {Address} at @returns {boolean} whether the write should wait; false: nothing can be forgotten, give it up */
    function startEviction(at) {
        let saved = enumerated;
        if (saved === undefined) {
            try { saved = savedChunkKeys(); }
            catch (error) {
                evictBlockedUntil = now() + RETRY_MS;
                warn('store evict', error);
                return false;
            }
        }
        diskCount = saved.length;
        if (saved.length < DISK_CAP) return true;
        eviction = evictionJob({ tag: dimensionTag(at.dimensionId), layerY: at.layerY, cx: at.cx, cz: at.cz }, saved);
        clean = new WeakSet();
        return true;
    }
    /** One bounded step of the running eviction. */
    function stepEviction() {
        if (!eviction) return;
        try {
            const step = eviction.next();
            if (!step.done) return;
            if (step.value > 0) announceFull(`${DISK_CAP} chunks are saved, so the ${step.value} farthest from you were forgotten to keep new terrain saving. This is logged once per session.`);
            else evictBlockedUntil = now() + RETRY_MS;
        } catch (error) {
            // A native delete may throw after applying: the count is unknown until the ids are listed again.
            diskCount = undefined;
            savedKeys.forget();
            countRetryAt = 0;
            evictBlockedUntil = now() + RETRY_MS;
            warn('store evict', error);
        }
        eviction = undefined;
    }
    /** What a pending chunk's key holds: its `base`, else the index (a new chunk), else the text read back.
     *  @param {{base?:Raster}} entry @param {string} disk @returns {{existed:boolean, base?:Raster, previous?:unknown}} */
    function savedAt(entry, disk) {
        if (entry.base !== undefined) { counts.avoided++; return { existed: true, base: entry.base }; }
        if (savedKeys.has(disk) === false) { counts.avoided++; return { existed: false }; }
        counts.readBacks++;
        const previous = world.getDynamicProperty(disk);
        return { existed: typeof previous === 'string', previous };
    }
    /** The text to write, or undefined when it is saved already (equal cells: no encode). @param {{raster:Raster}} entry @param {ReturnType<typeof savedAt>} saved @returns {string|undefined} */
    function textFor(entry, saved) {
        if (saved.base !== undefined && sameCells(saved.base, entry.raster)) return undefined;
        const text = encode(entry.raster);
        return text === saved.previous ? undefined : text;
    }
    /** A pending chunk the world now holds. @param {Address & {raster:Raster}} entry @param {string} disk */
    function settle(entry, disk) {
        savedKeys.saved(disk);
        regions.note(entry.dimensionId, entry.layerY, entry.cx, entry.cz, entry.raster);
        if (eviction === undefined) clean.add(entry.raster);
    }
    /** The budget counts attempts, including failed writes and full storage. A write that finds the disk full waits for the eviction to
     *  free a slot, behind the writes that do not need one.
     * @param {number} budget @returns {number} written */
    function flush(budget) {
        // The eviction steps on every call, burst or not: a delete writes no bytes, and a disk over its cap (one an older session filled
        // under a higher cap) shrinks in seconds. Stepped only within bursts it took a step every 2 minutes: the user's world kept 12.9 MB
        // saved, which the game saves whole two or three times a minute (2026-11-18).
        stepEviction();
        // The regions of the earlier schema are looked at in the background, one every MIGRATE_EVERY calls (region-store.js migrate), burst
        // or not: the writes wait for the next burst. After the burst's gate it ran only within bursts, about once in two (2026-11-20).
        if (++migrateCalls % MIGRATE_EVERY === 0) regions.migrate();
        // The conversion's place is read and the saved ids sorted into its buckets in every call, burst or not (convertPrepare): no
        // write, CONVERT_LIST_MS a call, so the bursts are left for the chunks.
        if (options.saveEveryMs) convertPrepare(now() + CONVERT_LIST_MS);
        budget = burstBudget(budget);
        if (budget <= 0) return 0;
        let written = 0, attempts = 0;
        /** @type {Array<[string, typeof pending extends Map<string, infer Entry> ? Entry : never]>} */
        const waiting = [];
        try {
            for (const [key, entry] of pending) {
                if (attempts >= budget) break;
                attempts++;
                if (entry.retryAt > now()) {
                    // Rotate, then leave this call: an unavailable key cannot starve
                    // later chunks or cause an O(pending) walk on every tick.
                    pending.delete(key); pending.set(key, entry);
                    break;
                }
                // The minute's writes are spent: the chunk waits in memory (SAVE_BYTES_PER_MINUTE).
                if (recentBytes() >= SAVE_BYTES_PER_MINUTE) { deferred++; break; }
                const stored = keepExplored ? 0 : persistedChunks();
                if (stored === undefined) break;
                try {
                    const disk = diskKey(entry.dimensionId, entry.layerY, entry.cx, entry.cz);
                    const saved = savedAt(entry, disk);
                    if (!keepExplored && !saved.existed && stored >= DISK_CAP) {
                        pending.delete(key);
                        if (eviction || (now() >= evictBlockedUntil && startEviction(entry))) waiting.push([key, entry]);
                        else announceFull(`${DISK_CAP} chunks are saved and none could be forgotten, so new terrain is not saved for now. This is logged once per session.`);
                        continue;
                    }
                    const text = textFor(entry, saved);
                    // The write itself must fit in the minute too, not only start under it.
                    if (text !== undefined && recentBytes() + text.length > SAVE_BYTES_PER_MINUTE) { deferred++; break; }
                    if (text !== undefined) { world.setDynamicProperty(disk, text); spend(text); counts.written++; } else counts.unchanged++;
                    settle(entry, disk);
                    if (!keepExplored) { diskCount = saved.existed ? stored : stored + 1; lastWritten = entry; }
                    pending.delete(key);
                    written++;
                } catch (error) {
                    entry.retryAt = now() + RETRY_MS;
                    entry.base = undefined; // the write may have applied
                    savedKeys.forget();
                    counts.failed++;
                    warn('store write', error);
                }
            }
            // A disk over its cap (one an older session filled under a higher cap) is trimmed round the chunk just written, not only when
            // a new chunk finds it full: rewrites of chunks already saved never do, and the user's session of 2026-11-18 rewrote only
            // those (12.9 MB stayed saved).
            if (!eviction && lastWritten !== undefined && diskCount !== undefined && diskCount > DISK_CAP && now() >= evictBlockedUntil) startEviction(lastWritten);
        } finally {
            for (const [key, entry] of waiting) pending.set(key, entry);
            enumerated = undefined;
        }
        // In a burst every changed region goes with the chunks (one write each); without bursts one every REGION_FLUSH_EVERY calls.
        if (options.saveEveryMs ? regions.dirty() > 0 : ++flushes % REGION_FLUSH_EVERY === 0) {
            if (recentBytes() + REGION_WRITE_ROOM <= SAVE_BYTES_PER_MINUTE) regions.flush(1, options.saveEveryMs ? burstRegions : undefined);
            else deferred++;
        }
        // The recolour bits ride with the chunks they stand for, after them (the chunks written above are settled now).
        if (recolour.dirty() > 0 && recentBytes() + RECOLOUR_ROOM <= SAVE_BYTES_PER_MINUTE) recolour.flush(RECOLOUR_WRITES, options.saveEveryMs ? burstRegions : undefined);
        // Fold cold upgrades into the existing burst only. Never open another native save window
        // or displace gameplay writes to perform maintenance. Each property is under 32 KiB.
        if (options.saveEveryMs && now() < burstUntil) {
            const stop = now() + 4;
            for (let i = 0; i < 6 && now() < stop && recentBytes() + REGION_WRITE_ROOM <= SAVE_BYTES_PER_MINUTE; i++) {
                if (!regions.migrate() && !regions.dirty()) break;
                regions.flush(1, burstRegions);
            }
            // Last, the chunks of the earlier schemas, and not while more of this burst's chunks wait for their write.
            if (attempts < budget) convertStep();
        }
        return written;
    }
    /** One flush call's share of the background conversion (CONVERT_TICK_MS, within a burst): first the chunks get() read in an earlier
     *  schema (convertRead), then the walk (convertWalk), then where it is into FORMAT_KEY (saveState). Nothing in memory changes: a
     *  converted chunk holds the same cells, so the clean rasters, the pending bases, the region summaries and the recolour bits hold. */
    function convertStep() {
        if (now() < convertRetryAt) return;
        const stop = now() + CONVERT_TICK_MS;
        convertRead(stop);
        if (!marked && phase !== 'ended') {
            try { convertWalk(stop); }
            catch (error) { convertRetryAt = now() + RETRY_MS; warn('store convert', error); }
        }
        saveState();
    }
    /** Whether the call may look at one more chunk: time, the burst's conversions, the minute's room for the longest text, a pause.
     *  @param {number} stop */
    const convertRoom = stop => now() < stop && now() >= convertRetryAt && convertLooked < CONVERT_BURST_CHUNKS
        && recentBytes() + MAX_ENCODED_LENGTH <= CONVERT_BYTES_PER_MINUTE;
    /** Looks at one saved chunk: a 'D' or '5' value is written in SCHEMA once its new text decodes to exactly the cells the old one did.
     *  A conversion counts against CONVERT_BURST_CHUNKS; a key gone or already in SCHEMA is only read. No key is made or deleted.
     *  @param {string} key @returns {'passed'|'converted'|'undecodable'|'mismatch'|'refused'|'unread'} */
    function convertOne(key) {
        let text;
        try { text = world.getDynamicProperty(key); }
        catch (error) { warn('store convert', error); return 'unread'; }
        if (text === undefined || (typeof text === 'string' && text[0] === SCHEMA)) return 'passed';
        convertLooked++;
        if (typeof text !== 'string') { conversion.undecodable++; return 'undecodable'; }
        const cells = decode(text);
        if (cells === undefined) { conversion.undecodable++; return 'undecodable'; }
        const next = encode(cells);
        if (!sameCells(decode(next), cells)) {
            conversion.failed++;
            warn('store convert', new Error(`${key}: the compact text does not read back the same cells; left as it was`));
            return 'mismatch';
        }
        // A write that throws leaves the value as it was, or written: either reads the same cells.
        try { world.setDynamicProperty(key, next); }
        catch (error) { conversion.failed++; warn('store convert', error); return 'refused'; }
        spend(next);
        conversion.converted++;
        conversion.saved += text.length - next.length;
        return 'converted';
    }
    /** The chunks get() read whole in an earlier schema, converted before the walk within its budgets; one that cannot be is dropped
     *  (it stays as it is, and its next read queues it again). @param {number} stop */
    function convertRead(stop) {
        for (const key of readStale) {
            if (!convertRoom(stop)) return;
            readStale.delete(key);
            const outcome = convertOne(key);
            if (outcome === 'refused' || outcome === 'unread') convertRetryAt = now() + RETRY_MS;
        }
    }
    /** A key the walk leaves behind for the next session. @param {string} key */
    function leave(key) {
        if (left.includes(key)) return;
        if (left.length < CONVERT_LEFT_CAP) left.push(key); else over = true;
    }
    /** Looks at one key of the walk. @param {string} key @returns {boolean} whether the walk goes past it (false: it comes back to it) */
    function walkOne(key) {
        const outcome = convertOne(key);
        if (outcome === 'unread') {
            // Read again after RETRY_MS (the next burst); after CONVERT_READ_TRIES reads that threw it is left behind.
            const tries = (readTries.get(key) ?? 0) + 1;
            readTries.set(key, tries);
            convertRetryAt = now() + RETRY_MS;
            if (tries < CONVERT_READ_TRIES) return false;
            conversion.unreadable++;
            leave(key);
        } else if (outcome !== 'passed' && outcome !== 'converted') {
            leave(key);
            if (outcome === 'refused') convertRetryAt = now() + RETRY_MS;
        }
        walked++;
        conversion.looked++;
        return true;
    }
    /** The walk's preparation, in any flush call (no write: burst or not, CONVERT_LIST_MS a call outside the bursts): FORMAT_KEY read
     *  once a session, then the saved ids sorted into the buckets from its place on, a few a call. A world marked done (FORMAT_MARK) reads
     *  that one value and lists nothing. A key of a bucket before the place is either one an earlier session's walk looked at, or one saved
     *  since that place was written: by this build, so in SCHEMA (an earlier build's, after a downgrade, is converted once read whole,
     *  convertRead). @param {number} stop */
    function convertPrepare(stop) {
        if (marked || now() < convertRetryAt) return;
        try {
            if (phase === 'start') {
                const value = savedKeys.has(FORMAT_KEY) === false ? undefined : world.getDynamicProperty(FORMAT_KEY);
                if (value === FORMAT_MARK) { marked = true; phase = 'ended'; return; }
                const state = convertState(value);
                at = state?.at ?? 0;
                over = state?.over ?? false;
                // The keys left behind in an earlier bucket are looked at again; those of the buckets still to walk come with them.
                retryKeys = (state?.left ?? []).filter(key => convertBucket(key) < at);
                stateRead = value;
                // A walk that went through every bucket only looks again at what it left behind: nothing to list.
                listing = at < CONVERT_BUCKETS ? savedKeys.ids(world).values() : undefined;
                buckets = [];
                phase = listing ? 'list' : 'retry';
            }
            if (phase !== 'list') return;
            const ids = /** @type {Iterator<string>} */ (listing);
            for (let n = 0; ; n++) {
                if (n % 64 === 63 && now() >= stop) return;
                const next = ids.next();
                if (next.done) break;
                const id = next.value;
                if (!id.startsWith(DISK_PREFIX)) continue;
                const bucket = convertBucket(id);
                if (bucket < at) continue;
                (buckets[bucket] ??= []).push(id);
                listed++;
            }
            listing = undefined;
            phase = 'retry';
        } catch (error) {
            // FORMAT_KEY's read, or the listing, threw: tried again after RETRY_MS, from the start of the session's preparation.
            phase = 'start';
            listed = 0;
            convertRetryAt = now() + RETRY_MS;
            warn('store convert', error);
        }
    }
    /** The walk, inside a burst, from where it is: the keys an earlier session left behind in the buckets before the place, then the
     *  buckets in order, each in the order of the listing. @param {number} stop */
    function convertWalk(stop) {
        convertPrepare(stop);
        if (phase === 'retry') {
            while (retryAt < retryKeys.length) {
                if (!convertRoom(stop)) return;
                if (walkOne(retryKeys[retryAt])) retryAt++;
            }
            phase = 'walk';
        }
        if (phase !== 'walk') return;
        while (at < CONVERT_BUCKETS) {
            const keys = buckets[at] ?? [];
            while (cursor < keys.length) {
                if (!convertRoom(stop)) return;
                if (walkOne(keys[cursor])) cursor++;
            }
            buckets[at] = undefined;
            at++;
            cursor = 0;
            stateDue = true;
        }
        phase = 'ended';
        stateDue = true;
        const clean = left.length === 0 && !over;
        if (conversion.converted + conversion.undecodable + conversion.unreadable + conversion.failed > 0) {
            debugEvent('convert', () => `chunk conversion done: ${conversion.converted} saved chunks rewritten compact (${Math.round(conversion.saved / 1024)} KB `
                + `smaller), ${conversion.undecodable} left as they were (not readable), ${conversion.unreadable} whose reads failed, ${conversion.failed} failed, `
                + `of ${conversion.looked} looked at; ${clean ? 'every saved chunk compact' : 'those left are looked at again next session'}`, true);
        }
    }
    /** FORMAT_KEY's value of a walk under way, read back; undefined for any other value (the walk starts over).
     *  @param {unknown} value @returns {{at:number, left:string[], over:boolean}|undefined} */
    function convertState(value) {
        if (typeof value !== 'string' || !value.startsWith(`${FORMAT_MARK}>`)) return undefined;
        try {
            const state = JSON.parse(value.slice(FORMAT_MARK.length + 1));
            const keys = state?.left;
            if (!Number.isInteger(state?.at) || state.at < 0 || state.at > CONVERT_BUCKETS || !Array.isArray(keys) || keys.length > CONVERT_LEFT_CAP
                || !keys.every(key => typeof key === 'string' && key.startsWith(DISK_PREFIX))) return undefined;
            return { at: state.at, left: keys, over: state.over === true };
        } catch { return undefined; }
    }
    /** Writes where the conversion is into FORMAT_KEY through the counted world, at most once a burst, when it moved: FORMAT_MARK once a
     *  walk ended with nothing left behind; after one that left more than CONVERT_LEFT_CAP, the start again; else the bucket it is in, the
     *  keys left behind (and those still to look at again) and whether there were more. The index learns the key; a write that threw
     *  leaves it as it was (FORMAT_KEY is read only at a session's start, from a fresh listing), and is tried again after RETRY_MS. */
    function saveState() {
        if (!stateDue || marked || stateBurst === bursts || now() < convertRetryAt) return;
        const behind = [...left];
        for (const key of retryKeys.slice(retryAt)) if (!behind.includes(key)) behind.push(key);
        const more = over || behind.length > CONVERT_LEFT_CAP;
        const ended = phase === 'ended';
        const value = ended && !more && behind.length === 0 ? FORMAT_MARK
            : `${FORMAT_MARK}>${JSON.stringify(ended ? (more ? { at: 0, left: [] } : { at: CONVERT_BUCKETS, left: behind })
                : { at, left: behind.slice(0, CONVERT_LEFT_CAP), over: more })}`;
        if (value === stateRead) { stateDue = false; return; }
        if (recentBytes() + value.length > SAVE_BYTES_PER_MINUTE) return;
        try {
            counted.setDynamicProperty(FORMAT_KEY, value);
            stateRead = value;
            savedKeys.saved(FORMAT_KEY);
            stateBurst = bursts;
            stateDue = false;
            if (value === FORMAT_MARK) marked = true;
        } catch (error) {
            convertRetryAt = now() + RETRY_MS;
            warn('store convert', error);
        }
    }
    /** On a clean shutdown no more ticks are guaranteed. Commit owned snapshots and summaries now,
     * without deleting any older exact chunks to make room. The live map also retains them
     * on subsequent gameplay writes. No mutation on a second checkpoint with no new terrain. */
    function checkpoint() {
        let saved = 0;
        for (const [key, entry] of pending) {
            const disk = diskKey(entry.dimensionId, entry.layerY, entry.cx, entry.cz);
            try {
                const held = savedAt(entry, disk), text = textFor(entry, held);
                if (text !== undefined) { world.setDynamicProperty(disk, text); spend(text); counts.written++; } else counts.unchanged++;
                if (diskCount !== undefined && !held.existed) diskCount++;
                settle(entry, disk);
                pending.delete(key); saved++;
            } catch (error) { entry.base = undefined; savedKeys.forget(); diskCount = undefined; counts.failed++; warn('terrain checkpoint', error); }
        }
        regions.flush(regions.dirty());
        recolour.flush(Infinity);
        return saved;
    }
    /** Marks a chunk for a rescan after a block edit: the last known raster stays in memory (and on disk) until the rescan replaces it.
     * @param {string} dimensionId @param {number} layerY @param {number} cx @param {number} cz */
    function invalidate(dimensionId, layerY, cx, cz) {
        const key = chunkKey(dimensionId, layerY, cx, cz);
        remember(dirty, key, DISK_CAP + MEMORY_CAP);
        pending.delete(key);
        dropPreview(dimensionId, layerY, cx, cz);
        invalidationRevision++;
        invalidatedKeys[invalidationRevision % CHANGE_CAP] = key;
    }
    /** The chunk keys invalidated after invalidation revision `since`, or `overflow` when the ring no longer holds them all.
     *  @param {number} since @returns {{keys:string[], overflow:boolean}} */
    function invalidatedSince(since) {
        if (invalidationRevision - since > CHANGE_CAP) return { keys: [], overflow: true };
        const keys = [];
        for (let rev = since + 1; rev <= invalidationRevision; rev++) keys.push(invalidatedKeys[rev % CHANGE_CAP]);
        return { keys, overflow: false };
    }
    /** @param {string} dimensionId @param {number} layerY @param {number} cx @param {number} cz */
    function isDirty(dimensionId, layerY, cx, cz) { return dirty.has(chunkKey(dimensionId, layerY, cx, cz)); }
    /** isDirty by an already built chunkKey. @param {string} key */
    function isDirtyKey(key) { return dirty.has(key); }
    /** A pending write's raster, without touching the LRU or the world (the Atlas book's map reads what is not saved yet).
     *  @param {string} dimensionId @param {number} layerY @param {number} cx @param {number} cz */
    function peekPending(dimensionId, layerY, cx, cz) { return pending.get(chunkKey(dimensionId, layerY, cx, cz))?.raster; }
    /** The addresses held in memory, pending a write or as previews; nothing is read from the world. @returns {Address[]} */
    function addresses() { return [...new Set([...memory.keys(), ...pending.keys(), ...previews.keys()])].map(addressOf); }
    return { get, peek, peekPending, request, hydrate, put, has, flush, checkpoint, invalidate, isDirty,
        /** Whether a saved chunk is already in the colours of its biome (recolour-memory.js), and the scanner's word that it is (`current`:
         *  read whole with the biome tints, or of a biome without colours of its own) or is not. */
        recoloured: (/** @type {string} */ dimensionId, /** @type {number} */ layerY, /** @type {number} */ cx, /** @type {number} */ cz) => recolour.known(dimensionId, layerY, cx, cz),
        markRecoloured: (/** @type {string} */ dimensionId, /** @type {number} */ layerY, /** @type {number} */ cx, /** @type {number} */ cz, /** @type {boolean} */ current) =>
            recolour.mark(chunkKey(dimensionId, layerY, cx, cz), dimensionId, layerY, cx, cz, current),
        /** The region summary of a chunk (region-store.js peek): what a map at SUMMARY_FACTOR blocks a cell or more draws from, without a
         *  read of the chunk. A summary outlives its chunk's eviction, so far land stays on the map. */
        peekSummary: regions.peek,
        /** peekSummary, reading the region from the world when it is not in memory, for a caller with a read budget of its own. */
        summary: regions.summary,
        /** Whether the region of a chunk is in memory. */
        summaryLoaded: regions.loaded,
        /** Notes a chunk read from disk by another reader (the book, the live map) in its region. */
        noteSummary: regions.note,
        peekPreview, peekPreviewKey, peekWholeKey, isDirtyKey, putPreview, dropPreview, retainPreviews, previewSize: () => previews.size,
        revision: () => revision, previewAdvances: () => previewAdvances, changesSince, lateReads: () => lateReads, invalidationRevision: () => invalidationRevision, invalidatedSince,
        size: () => memory.size, pending: () => pending.size,
        /** What the store wrote to the world in the last minute (characters, chunks and regions) and the flushes that waited for the
         *  next minute (SAVE_BYTES_PER_MINUTE), the regions' migration and the chunks' conversion (convertStep). */
        saving: () => ({ lastMinute: recentBytes(), deferred, bursts, migration: regions.migration(), conversion: conversionStats() }),
        evicting: () => eviction !== undefined, addresses,
        /** `counts`, the flushes held by the budget, the pending chunks, the recolour memory's counts and the conversion's (diag.js). */
        diag: () => ({ ...counts, held: deferred, pending: pending.size, bursts, recolour: recolour.stats(), conversion: conversionStats() }),
        queued: () => requests.size, missing: () => missing.size };
}
