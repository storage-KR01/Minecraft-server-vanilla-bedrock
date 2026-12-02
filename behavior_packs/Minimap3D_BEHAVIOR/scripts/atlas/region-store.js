// Region summaries: the explored land at SUMMARY_FACTOR blocks a cell, REGION_CHUNKS x REGION_CHUNKS chunks a world property, so a map
// zoomed out reads one property for 256 chunks. The live map at 16 blocks a cell covers 128 x 72 chunks: read one by one from disk, a
// dozen a tick, that was more than half a minute of clouds (2026-11-14); from the summaries it is about 40 reads. The store keeps them:
// every chunk it saves or reads from disk is noted here, and the dirty regions are written back a few at a time. Pure of game imports:
// the world is passed in.
import { CHUNK, PIXELS, FINE_CANOPY, FINE_WATER, reduce } from './raster.js';

/** Chunks a side of a region. */
export const REGION_CHUNKS = 16;
/** Blocks a side of a summary cell: a chunk is 4 x 4 cells. */
export const SUMMARY_FACTOR = 4;
/** The columns a chunk being read needs for its summary: one a cell (the scanner's coarse stage, every 4 blocks). */
export const SUMMARY_SAMPLES = (16 / SUMMARY_FACTOR) ** 2;
/** The prefix of a region's world property (the chunks are `ifa:c...`). */
export const REGION_PREFIX = 'ifa:r';
/** The schema of the regions written until 2026-11-20: every chunk's CELLS cells, known or not (20,481 characters a region). Still read. */
export const REGION_SCHEMA = 'R';
/** The schema written since 2026-11-20: a chunk with nothing known is one EMPTY_SLOT character, the others their cells as in 'R'. A
 *  region a flight crossed holds a few dozen chunks of its 256: about 2 to 4 KB instead of 20 (the user's saved data was 9.8 MB,
 *  loaded whole by the game when the pack first reads it, a spike of 1.1 s at the join). */
export const REGION_COMPACT_SCHEMA = 'S';
/** At most this many regions waiting for their write when one of the earlier schema read is marked to be written again compact. */
export const MIGRATE_DIRTY_CAP = 16;
/** The world property that says every saved region has been looked at for the earlier schema (migrate): later sessions skip it. */
export const MIGRATED_KEY = 'ifa:regions_compact';
/** A chunk of a compact region with nothing known. Never the first character of a chunk's cells (a hex digit, or the z of an unknown
 *  cell). */
const EMPTY_SLOT = '~';
/** Regions kept in memory; the least recently used one that is saved is dropped past this. */
export const REGION_CACHE_CAP = 48;
const SIDE = CHUNK / SUMMARY_FACTOR;
const CELLS = SIDE * SIDE;
const SLOTS = REGION_CHUNKS * REGION_CHUNKS;
/** A cell is three hex digits of colour, one character of height code and one digit of the canopy and water bits. */
const CELL_CHARS = 5;
const REGION_LENGTH = 1 + SLOTS * CELLS * CELL_CHARS;
const UNKNOWN_CELL = 'zzzA0';
const EMPTY_LEGACY_SLOT = UNKNOWN_CELL.repeat(CELLS);
const BITS = FINE_CANOPY | FINE_WATER;

/** @typedef {{colors:Uint16Array, heights:Uint8Array, bits:Uint8Array, known:Uint8Array, dirty:boolean, rasters:Map<number, import('./raster.js').Raster>,
 *  smooth:Map<number, import('./raster.js').Raster>, texts?:Array<string|undefined>, partial?:Uint8Array, persisted?:string}} Region `rasters` and `smooth`: the
 *  chunks' summaries built so far (chunkOf); `texts`: each chunk's part of the saved text, kept until the chunk changes (encodeRegion);
 *  `partial`: 1 where the summary came from a chunk still being read (a preview) in this session, which a later preview may refine */

/** Regions waiting to be read, at most. */
const REGION_QUEUE_CAP = 64;
/** @param {number} value */
const coordinate = value => (value < 0 ? 'n' : 'p') + Math.abs(value).toString(36);
/** Each block's four summary cells (their index within a chunk's cells, clamped to the chunk) and its weights between them, worked out
 *  once: the blend of a chunk runs in the game's interpreter, where an array made for each block of each chunk cost more than the blend
 *  (a tile of the live map at 8 blocks a cell reads 500 chunks: 131 ms in the user's game, 2026-11-15). */
const BLEND_CELLS = new Uint8Array(PIXELS * 4), BLEND_WEIGHTS = new Float32Array(PIXELS * 4);
for (let index = 0; index < PIXELS; index++) {
    const bx = index & 15, bz = index >> 4;
    const u = Math.max(0, Math.min(SIDE - 1, (bx + 0.5) / SUMMARY_FACTOR - 0.5)), v = Math.max(0, Math.min(SIDE - 1, (bz + 0.5) / SUMMARY_FACTOR - 0.5));
    const u0 = Math.floor(u), v0 = Math.floor(v), u1 = Math.min(SIDE - 1, u0 + 1), v1 = Math.min(SIDE - 1, v0 + 1), fu = u - u0, fv = v - v0;
    const at = index * 4;
    BLEND_CELLS[at] = v0 * SIDE + u0; BLEND_WEIGHTS[at] = (1 - fu) * (1 - fv);
    BLEND_CELLS[at + 1] = v0 * SIDE + u1; BLEND_WEIGHTS[at + 1] = fu * (1 - fv);
    BLEND_CELLS[at + 2] = v1 * SIDE + u0; BLEND_WEIGHTS[at + 2] = (1 - fu) * fv;
    BLEND_CELLS[at + 3] = v1 * SIDE + u1; BLEND_WEIGHTS[at + 3] = fu * fv;
}
/** The summary of the chunk in `slot` of a region as a 16 x 16 raster, built once and kept with the region until the chunk is noted
 *  again; undefined when the region holds nothing of it.
 *  - Plain: each block has its cell's colour, height and bits, and the raster says so (`blocks`: raster.js reduce then reads one block of
 *    each cell). What a view at SUMMARY_FACTOR blocks a cell or more draws.
 *  - `smooth`: each block blends the four summary cells round it (their colours and heights, the known ones); its bits are its own
 *    cell's. A closer view draws it while the chunk itself is read: plain it showed as squares of 4 x 4 blocks, the land "pixelated"
 *    until the read landed (the user's video, 2026-11-15).
 *  @param {Region} region @param {number} slot @param {boolean} [smooth] @returns {import('./raster.js').Raster|undefined} */
function chunkOf(region, slot, smooth = false) {
    if (region.known[slot] === 0) return undefined;
    const kept = smooth ? region.smooth : region.rasters;
    let raster = kept.get(slot);
    if (raster !== undefined) return raster;
    const colors = new Uint16Array(PIXELS), heights = new Uint8Array(PIXELS), fine = new Uint8Array(PIXELS);
    const base = slot * CELLS, cellColors = region.colors, cellHeights = region.heights;
    for (let index = 0; index < PIXELS; index++) {
        const own = base + ((index >> 4) >> 2) * SIDE + ((index & 15) >> 2);
        if (cellHeights[own] === 0) continue;
        fine[index] = region.bits[own];
        if (!smooth) { colors[index] = cellColors[own]; heights[index] = cellHeights[own]; continue; }
        let red = 0, green = 0, blue = 0, height = 0, weight = 0;
        for (let k = index * 4, end = k + 4; k < end; k++) {
            const w = BLEND_WEIGHTS[k], i = base + BLEND_CELLS[k];
            if (w === 0 || cellHeights[i] === 0) continue;
            const packed = cellColors[i];
            red += ((packed >> 8) & 15) * w; green += ((packed >> 4) & 15) * w; blue += (packed & 15) * w;
            height += cellHeights[i] * w; weight += w;
        }
        colors[index] = (Math.round(red / weight) << 8) | (Math.round(green / weight) << 4) | Math.round(blue / weight);
        heights[index] = Math.round(height / weight);
    }
    raster = smooth ? { colors, heights, walls: new Uint16Array(PIXELS), fine } : { colors, heights, walls: new Uint16Array(PIXELS), fine, blocks: SUMMARY_FACTOR };
    kept.set(slot, raster);
    return raster;
}
/** The world property of a region. @param {string} dimensionId @param {number} layerY @param {number} rx @param {number} rz */
export function regionKey(dimensionId, layerY, rx, rz) {
    return `${REGION_PREFIX}${dimensionId.slice(10, 11) || '?'}${(layerY + 64).toString(36).padStart(2, '0')}${coordinate(rx)}_${coordinate(rz)}`;
}
/** @returns {Region} */
function emptyRegion() {
    const size = SLOTS * CELLS;
    return { colors: new Uint16Array(size), heights: new Uint8Array(size), bits: new Uint8Array(size), known: new Uint8Array(SLOTS),
        dirty: false, rasters: new Map(), smooth: new Map(), texts: new Array(SLOTS), partial: new Uint8Array(SLOTS) };
}
/** Reads the CELLS cells of a chunk from `at` into the region. @param {Region} region @param {number} slot @param {string} text @param {number} at */
function decodeSlot(region, slot, text, at) {
    for (let cell = 0, i = slot * CELLS; cell < CELLS; cell++, i++, at += CELL_CHARS) {
        const color = parseInt(text.slice(at, at + 3), 16), height = text.charCodeAt(at + 3), bits = text.charCodeAt(at + 4) - 48;
        if (!(color >= 0) || height === 0) continue;
        region.colors[i] = color;
        region.heights[i] = height;
        region.bits[i] = bits >= 0 && bits <= 7 ? bits & BITS : 0;
        region.known[slot] = 1;
    }
}
/** A region's text read back, in either schema; an empty region for anything else (a value of another schema, or a compact text that
 *  does not add up, is rewritten when the region next changes). @param {unknown} text @returns {Region} */
export function decodeRegion(text) {
    const region = emptyRegion();
    if (typeof text !== 'string') return region;
    if (text.length === REGION_LENGTH && text[0] === REGION_SCHEMA) {
        for (let slot = 0, at = 1; slot < SLOTS; slot++, at += CELLS * CELL_CHARS) {
            if (!text.startsWith(EMPTY_LEGACY_SLOT, at)) decodeSlot(region, slot, text, at);
        }
        return region;
    }
    if (text[0] !== REGION_COMPACT_SCHEMA) return region;
    let at = 1;
    for (let slot = 0; slot < SLOTS; slot++) {
        if (at >= text.length) return emptyRegion();
        if (text[at] === EMPTY_SLOT) { at++; continue; }
        if (at + CELLS * CELL_CHARS > text.length) return emptyRegion();
        decodeSlot(region, slot, text, at);
        at += CELLS * CELL_CHARS;
    }
    return at === text.length ? region : emptyRegion();
}
/** Three hex digits of each 12-bit colour, worked out the first time a region is written. @type {string[]|undefined} */
let hex3;
/** The text of one chunk of a region: CELL_CHARS a cell. @param {Region} region @param {number} slot @returns {string} */
function encodeSlot(region, slot) {
    hex3 ??= Array.from({ length: 4096 }, (_, color) => color.toString(16).padStart(3, '0'));
    let text = '';
    for (let cell = 0, i = slot * CELLS; cell < CELLS; cell++, i++) {
        const height = region.heights[i], color = region.colors[i];
        // An unknown cell is `zzz` (not hex, read back as unknown): no NUL character in the property.
        text += height === 0 ? UNKNOWN_CELL : (color < 4096 ? hex3[color] : color.toString(16).padStart(3, '0')) + String.fromCharCode(height) + String(region.bits[i] & BITS);
    }
    return text;
}
/** A region's text: each chunk's part as it was last written unless the chunk changed since (`note` forgets it). Every cell was worked
 *  out again for each write, 4,096 of them, a spike of 14 to 25 ms of the store in a flight (2026-11-16).
 *  @param {Region} region @returns {string} */
export function encodeRegion(region) {
    const parts = [REGION_COMPACT_SCHEMA];
    const texts = region.texts;
    for (let slot = 0; slot < SLOTS; slot++) {
        // Nothing known: one character (REGION_COMPACT_SCHEMA).
        if (region.known[slot] === 0) { parts.push(EMPTY_SLOT); continue; }
        let text = texts?.[slot];
        if (text === undefined) {
            text = encodeSlot(region, slot);
            if (texts !== undefined) texts[slot] = text;
        }
        parts.push(text);
    }
    return parts.join('');
}

/**
 * @param {{getDynamicProperty:(id:string)=>unknown, setDynamicProperty:(id:string, value?:string)=>void}} world
 * @param {{savedKeys?: import('./saved-keys.js').SavedKeys, onWarn?:(scope:string, error:unknown)=>void}} [options]
 */
export function createRegionStore(world, { savedKeys, onWarn } = {}) {
    /** @type {Map<string, Region>} */
    const regions = new Map();
    /** Regions a view asked for and that are not in memory yet, loaded a few at a time (loadQueued): a view never reads the world.
     *  @type {Set<string>} */
    const queued = new Set();
    /** The regions in memory waiting for their write. */
    function dirtyCount() { let count = 0; for (const region of regions.values()) if (region.dirty) count++; return count + compact.size; }
    /** The saved regions this session looks at for the earlier schema (migrate), how far it got, and whether it is done.
     *  @type {string[]|undefined} */
    let migrateKeys;
    let migrateAt = 0, migrated = false;
    // Cold upgrades never enter the raster cache. A non-empty slot is copied verbatim, including
    // its 16 colours, heights and flags. A map opening this key consumes the queued value first.
    /** @type {Map<string,string>} */
    const compact = new Map();
    /** Every region was looked at and written: MIGRATED_KEY is written with the next flush (a burst, in the game: the game saves the pack's
     *  properties whole after any write). */
    let flagDue = false;
    /** @param {string} key @returns {Region|undefined} */
    function load(key) {
        queued.delete(key);
        let region = regions.get(key);
        if (region !== undefined) { regions.delete(key); regions.set(key, region); return region; }
        let text;
        try {
            const staged = compact.get(key);
            text = staged ?? world.getDynamicProperty(key);
            region = decodeRegion(text);
            if (staged !== undefined) { compact.delete(key); region.dirty = true; }
            else if (typeof text === 'string') region.persisted = text;
        }
        catch (error) { onWarn?.('region read', error); return undefined; }
        // A region of the earlier schema is written again compact at the next flushes (REGION_COMPACT_SCHEMA): a region the player's maps
        // read shrinks from 20 KB to a few, within the store's saving budget. A few at a time (MIGRATE_DIRTY_CAP): a dirty region is never
        // dropped from memory, and a zoomed-out map over an old world read hundreds (the review, 2026-11-20); the rest go when read again.
        if (typeof text === 'string' && text[0] === REGION_SCHEMA && region.known.some(Boolean) && dirtyCount() < MIGRATE_DIRTY_CAP) region.dirty = true;
        regions.set(key, region);
        // Past the cap, the least recently used saved region goes (a dirty one waits for its write).
        if (regions.size > REGION_CACHE_CAP) {
            for (const [old, kept] of regions) { if (!kept.dirty) { regions.delete(old); break; } }
        }
        return region;
    }
    /** @param {number} cx @param {number} cz */
    const place = (cx, cz) => {
        const rx = Math.floor(cx / REGION_CHUNKS), rz = Math.floor(cz / REGION_CHUNKS);
        return { rx, rz, slot: (cz - rz * REGION_CHUNKS) * REGION_CHUNKS + (cx - rx * REGION_CHUNKS) };
    };
    return {
        /** Notes a chunk the store saved or read: its summary replaces the one the region had. A `partial` chunk (a preview of at least
         *  SUMMARY_SAMPLES columns, one a cell of the summary) only fills a slot the region has nothing of, or refines one a preview
         *  filled: flying fast, the chunks were never read whole and nothing of the way behind was kept (the live map showed clouds
         *  there, 2026-11-16).
         *  @param {string} dimensionId @param {number} layerY @param {number} cx @param {number} cz @param {import('./raster.js').Raster} raster
         *  @param {boolean} [partial] */
        note(dimensionId, layerY, cx, cz, raster, partial = false) {
            const { rx, rz, slot } = place(cx, cz);
            const region = load(regionKey(dimensionId, layerY, rx, rz));
            if (region === undefined) return;
            region.partial ??= new Uint8Array(SLOTS);
            if (partial && region.known[slot] === 1 && region.partial[slot] === 0) return;
            region.partial[slot] = partial ? 1 : 0;
            const small = reduce(raster, SUMMARY_FACTOR);
            let changed = false, known = 0;
            for (let cell = 0, i = slot * CELLS; cell < CELLS; cell++, i++) {
                const color = small.colors[cell], height = small.heights[cell], bits = (small.fine?.[cell] ?? 0) & BITS;
                if (height !== 0) known = 1;
                if (region.colors[i] !== color || region.heights[i] !== height || region.bits[i] !== bits) {
                    region.colors[i] = color; region.heights[i] = height; region.bits[i] = bits;
                    changed = true;
                }
            }
            if (region.known[slot] !== known) { region.known[slot] = known; changed = true; }
            if (changed) { region.dirty = true; region.rasters.delete(slot); region.smooth.delete(slot); if (region.texts) region.texts[slot] = undefined; }
        },
        /** The summary of a chunk as a 16 x 16 raster (each block of a cell has the cell's colour, height and bits; no faces): what a view
         *  at SUMMARY_FACTOR blocks a cell or more draws from it is what the chunk itself would give. Memory only: a region not in memory
         *  is queued (loadQueued, or a caller with a read budget of its own: summary) and this answers undefined meanwhile, as it does for
         *  a chunk the region does not hold. `smooth`: blended for a view closer than SUMMARY_FACTOR blocks a cell (chunkOf).
         *  @param {string} dimensionId @param {number} layerY @param {number} cx @param {number} cz @param {boolean} [smooth] */
        peek(dimensionId, layerY, cx, cz, smooth = false) {
            const { rx, rz, slot } = place(cx, cz);
            const key = regionKey(dimensionId, layerY, rx, rz);
            const region = regions.get(key);
            if (region === undefined) {
                if (queued.size < REGION_QUEUE_CAP) queued.add(key);
                return undefined;
            }
            return chunkOf(region, slot, smooth);
        },
        /** peek, reading the region from the world when it is not in memory: for a caller that counts it against a read budget of its own
         *  (the book's capture, the live map's disk reads). @param {string} dimensionId @param {number} layerY @param {number} cx @param {number} cz
         *  @param {boolean} [smooth] */
        summary(dimensionId, layerY, cx, cz, smooth = false) {
            const { rx, rz, slot } = place(cx, cz);
            const region = load(regionKey(dimensionId, layerY, rx, rz));
            return region === undefined ? undefined : chunkOf(region, slot, smooth);
        },
        /** Whether the region of a chunk is in memory (peek then answers for it). @param {string} dimensionId @param {number} layerY
         *  @param {number} cx @param {number} cz */
        loaded(dimensionId, layerY, cx, cz) {
            const { rx, rz } = place(cx, cz);
            return regions.has(regionKey(dimensionId, layerY, rx, rz));
        },
        /** Reads at most `budget` queued regions. @param {number} budget @returns {number} read */
        loadQueued(budget) {
            let read = 0;
            for (const key of queued) {
                if (read >= budget) break;
                if (!regions.has(key)) { load(key); read++; } else queued.delete(key);
            }
            return read;
        },
        /** Writes back at most `budget` changed regions. @param {number} budget @returns {number} written */
        /**
         * Looks at one more saved region for the earlier schema, which load() then marks to be written compact. A region no map reads
         * again (a cave band left, land far away) kept its 20 KB: the user's saved data grew to 10.2 MB (2026-11-20), most of it the
         * regions of every cave band, and the game reads all of it at the join. One property read a call, and none while MIGRATE_DIRTY_CAP
         * regions wait for their write; once every saved region was looked at and written, MIGRATED_KEY says so for the sessions after.
         * @returns {boolean} whether a region was read
         */
        migrate() {
            if (migrated || savedKeys === undefined || dirtyCount() >= MIGRATE_DIRTY_CAP) return false;
            try {
                if (migrateKeys === undefined) {
                    if (world.getDynamicProperty(MIGRATED_KEY) === REGION_COMPACT_SCHEMA) { migrated = true; return false; }
                    migrateKeys = [...savedKeys.ids(world)].filter(id => id.startsWith(REGION_PREFIX));
                }
                while (migrateAt < migrateKeys.length) {
                    const key = migrateKeys[migrateAt];
                    const hot = regions.get(key);
                    if (hot !== undefined) {
                        if (hot.persisted?.length === REGION_LENGTH && hot.persisted[0] === REGION_SCHEMA) hot.dirty = true;
                        migrateAt++; continue;
                    }
                    const raw = world.getDynamicProperty(key);
                    if (typeof raw === 'string' && raw.length === REGION_LENGTH && raw[0] === REGION_SCHEMA) {
                        const width = CELLS * CELL_CHARS, parts = [REGION_COMPACT_SCHEMA];
                        for (let at = 1; at < raw.length; at += width) {
                            // Unknown/noncanonical leading markers are not safe to transcode. Leave the original untouched.
                            if (raw[at] === EMPTY_SLOT) { parts.length = 0; break; }
                            parts.push(raw.startsWith(EMPTY_LEGACY_SLOT, at) ? EMPTY_SLOT : raw.slice(at, at + width));
                        }
                        if (parts.length) compact.set(key, parts.join(''));
                    }
                    migrateAt++;
                    return true;
                }
                // Every region looked at: done once the last of them are written, and the flag goes with the next flush.
                if (dirtyCount() === 0) { migrated = true; flagDue = true; }
            } catch (error) {
                onWarn?.('region migration', error);
                // Keep the cursor on a failed read; a later call retries it.
            }
            return false;
        },
        /** Where the migration is: the regions looked at, of how many, and whether it is done. */
        migration: () => ({ at: migrateAt, of: migrateKeys?.length ?? 0, done: migrated }),
        /** @param {number} budget @param {Set<string>} [sent] region keys already persisted in this burst */
        flush(budget, sent) {
            let written = 0;
            if (flagDue && budget > 0) {
                try {
                    world.setDynamicProperty(MIGRATED_KEY, REGION_COMPACT_SCHEMA);
                    savedKeys?.saved(MIGRATED_KEY);
                    flagDue = false;
                    written++;
                } catch (error) {
                    onWarn?.('region migration', error);
                }
            }
            for (const [key, region] of regions) {
                if (written >= budget) break;
                if (!region.dirty || sent?.has(key)) continue;
                try {
                    const text = encodeRegion(region);
                    if (text !== region.persisted) world.setDynamicProperty(key, text);
                    region.persisted = text;
                    sent?.add(key);
                    savedKeys?.saved(key);
                    region.dirty = false;
                    written++;
                } catch (error) {
                    savedKeys?.forget();
                    onWarn?.('region write', error);
                    break;
                }
            }
            for (const [key, text] of compact) {
                if (written >= budget) break;
                if (sent?.has(key)) continue;
                try { world.setDynamicProperty(key, text); savedKeys?.saved(key); sent?.add(key); compact.delete(key); written++; }
                catch (error) { savedKeys?.forget(); onWarn?.('region write', error); break; }
            }
            return written;
        },
        /** Changed regions not written yet. */
        dirty: () => dirtyCount() + (flagDue ? 1 : 0),
    };
}
