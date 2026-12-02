// Which saved chunks are already drawn in the colours of their biome (scanner.js lookAt), remembered across sessions: without it every
// session looked at the biome of each saved chunk again and read the chunks of a biome with colours of its own (savanna, swamp, mesa,
// dark forest, pale garden...) again, 256 rays each. One world property a region of REGION_CHUNKS x REGION_CHUNKS chunks and a layer: a
// bit a chunk, stamped with a version of the biome colour data (biome-colors.generated.js), so a change of that data reads them all once
// again. Additive: the chunks ('D') and the region summaries ('S') are left as they are, and a chunk saved before is looked at once. A bit
// is written only once its chunk's text on disk is the one it stands for (`settled`). Pure of game imports: the world is passed in.
import { BIOME_LOOKS, PLAINS_TINTS } from './biome-colors.generated.js';
import { REGION_CHUNKS, REGION_PREFIX, regionKey } from './region-store.js';
import { debugEvent } from './diag.js';

/** The prefix of a region's bits (the chunks are `ifa:c...`, the region summaries `ifa:r...`, the retired keys `ifa:t...`). */
export const RECOLOUR_PREFIX = 'ifa:h';
/** The first character of a value: this schema, then the version, a '.', and the bits. */
export const RECOLOUR_SCHEMA = 'H';
/** The regions kept in memory; past it the least recently used one with nothing to write is dropped. */
export const RECOLOUR_CACHE_CAP = 256;
const SLOTS = REGION_CHUNKS * REGION_CHUNKS;
/** Six bits a character. */
const DIGITS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const CHARS = Math.ceil(SLOTS / 6);

/** @type {string|undefined} */
let version;
/** The version of the biome colour data: an FNV-1a hash of its tables, base 36, worked out on first use.
 *  @param {unknown} [data] the tables (tests); the shipped ones by default @returns {string} */
export function biomeColorsVersion(data) {
    if (data === undefined && version !== undefined) return version;
    const text = JSON.stringify(data ?? [PLAINS_TINTS, BIOME_LOOKS]);
    let hash = 0x811c9dc5;
    for (let i = 0; i < text.length; i++) hash = Math.imul(hash ^ text.charCodeAt(i), 0x01000193);
    const out = (hash >>> 0).toString(36);
    if (data === undefined) version = out;
    return out;
}
/** The world property of a region's bits. @param {string} dimensionId @param {number} layerY @param {number} rx @param {number} rz */
export const recolourKey = (dimensionId, layerY, rx, rz) => RECOLOUR_PREFIX + regionKey(dimensionId, layerY, rx, rz).slice(REGION_PREFIX.length);
/** @param {Uint8Array} bits @param {string} stamp @returns {string} */
export function encodeRecolour(bits, stamp = biomeColorsVersion()) {
    let out = `${RECOLOUR_SCHEMA}${stamp}.`;
    for (let c = 0; c < CHARS; c++) {
        let value = 0;
        for (let b = 0; b < 6; b++) { const slot = c * 6 + b; if (slot < SLOTS && bits[slot >> 3] & (1 << (slot & 7))) value |= 1 << b; }
        out += DIGITS[value];
    }
    return out;
}
/** The bits of a value, or undefined when it is not this schema and version (nothing known: every chunk is looked at again).
 *  @param {unknown} text @returns {Uint8Array|undefined} */
export function decodeRecolour(text) {
    const head = `${RECOLOUR_SCHEMA}${biomeColorsVersion()}.`;
    if (typeof text !== 'string' || !text.startsWith(head) || text.length !== head.length + CHARS) return undefined;
    const bits = new Uint8Array(SLOTS / 8);
    for (let c = 0; c < CHARS; c++) {
        const value = DIGITS.indexOf(text[head.length + c]);
        if (value < 0) return undefined;
        for (let b = 0; b < 6; b++) { const slot = c * 6 + b; if (slot < SLOTS && value & (1 << b)) bits[slot >> 3] |= 1 << (slot & 7); }
    }
    return bits;
}

/** @typedef {{key:string, bits:Uint8Array, dirty:boolean, held:Map<number, string>}} RecolourRegion `held`: bits set for chunks whose
 *  write is not settled yet (slot -> the chunk's key) */

/**
 * @param {{getDynamicProperty:(key:string)=>unknown, setDynamicProperty:(key:string, value?:string)=>void}} world the store's counted world
 * @param {{savedKeys:import('./saved-keys.js').SavedKeys, settled:(chunkKey:string)=>boolean, onWarn?:(scope:string, error:unknown)=>void}} deps
 *  `settled`: the chunk's text on disk is the one the scanner read or wrote (nothing pending or marked for a rescan)
 */
export function createRecolourMemory(world, { savedKeys, settled, onWarn }) {
    /** @type {Map<string, RecolourRegion>} */
    const regions = new Map();
    /** For diag.js: regions read, chunks found known (a read of 256 columns saved each), marked, bits written, values of other data. */
    const counts = { regions: 0, known: 0, marked: 0, bits: 0, mismatches: 0 };
    /** The region of a chunk, read from the world on first use. @param {string} dimensionId @param {number} layerY @param {number} cx @param {number} cz */
    function regionOf(dimensionId, layerY, cx, cz) {
        const key = recolourKey(dimensionId, layerY, Math.floor(cx / REGION_CHUNKS), Math.floor(cz / REGION_CHUNKS));
        let region = regions.get(key);
        if (region !== undefined) { regions.delete(key); regions.set(key, region); return region; }
        let bits;
        if (savedKeys.has(key) !== false) {
            try {
                const text = world.getDynamicProperty(key);
                bits = decodeRecolour(text);
                counts.regions++;
                if (bits === undefined && text !== undefined) counts.mismatches++;
                const read = bits;
                if (read) debugEvent('recolour', () => `region ${key} loaded, ${read.reduce((n, byte) => n + [...byte.toString(2)].filter(b => b === '1').length, 0)} chunks known`);
            } catch (error) { onWarn?.('recolour read', error); }
        }
        region = { key, bits: bits ?? new Uint8Array(SLOTS / 8), dirty: false, held: new Map() };
        regions.set(key, region);
        for (const [old, kept] of regions) {
            if (regions.size <= RECOLOUR_CACHE_CAP) break;
            if (!kept.dirty && kept.held.size === 0) regions.delete(old);
        }
        return region;
    }
    /** @param {number} cx @param {number} cz */
    const slotOf = (cx, cz) => (((cz % REGION_CHUNKS) + REGION_CHUNKS) % REGION_CHUNKS) * REGION_CHUNKS + (((cx % REGION_CHUNKS) + REGION_CHUNKS) % REGION_CHUNKS);
    return {
        /** Whether a saved chunk is known to be in the colours of its biome. @param {string} dimensionId @param {number} layerY @param {number} cx @param {number} cz */
        known(dimensionId, layerY, cx, cz) {
            const region = regionOf(dimensionId, layerY, cx, cz), slot = slotOf(cx, cz);
            const known = (region.bits[slot >> 3] & (1 << (slot & 7))) !== 0 || region.held.has(slot);
            if (known) counts.known++;
            return known;
        },
        /** A chunk was read whole (`current`: with the biome tints, so in the colours of its biome) or found in a biome without colours of
         *  its own; not current clears its bit. @param {string} chunkKey @param {string} dimensionId @param {number} layerY @param {number} cx
         *  @param {number} cz @param {boolean} current */
        mark(chunkKey, dimensionId, layerY, cx, cz, current) {
            const region = regionOf(dimensionId, layerY, cx, cz), slot = slotOf(cx, cz), mask = 1 << (slot & 7);
            if (current) { if ((region.bits[slot >> 3] & mask) === 0) { region.held.set(slot, chunkKey); counts.marked++; } return; }
            region.held.delete(slot);
            if (region.bits[slot >> 3] & mask) { region.bits[slot >> 3] &= ~mask; region.dirty = true; }
        },
        /** See `counts` (cumulative). */
        stats: () => counts,
        /** The regions with something to write or to wait for. */
        dirty: () => { let n = 0; for (const region of regions.values()) if (region.dirty || region.held.size > 0) n++; return n; },
        /** Sets the bits of the chunks whose write settled, then writes up to `limit` changed regions, each once a burst (`sent`, the
         *  store's: the keys written in this burst). @param {number} limit @param {Set<string>} [sent] @returns {number} written */
        flush(limit, sent) {
            let written = 0;
            for (const region of regions.values()) {
                if (written >= limit) break;
                if (sent?.has(region.key)) continue;
                for (const [slot, chunkKey] of region.held) {
                    if (!settled(chunkKey)) continue;
                    region.held.delete(slot);
                    region.bits[slot >> 3] |= 1 << (slot & 7);
                    region.dirty = true;
                    counts.bits++;
                }
                if (!region.dirty) continue;
                try {
                    world.setDynamicProperty(region.key, encodeRecolour(region.bits));
                    sent?.add(region.key);
                    savedKeys.saved(region.key);
                    region.dirty = false;
                    written++;
                } catch (error) {
                    // The write may have applied: the ids are listed again when next needed, and the region is written again.
                    savedKeys.forget();
                    onWarn?.('recolour write', error);
                    break;
                }
            }
            return written;
        },
    };
}
