// The terrain a live map session's tiles read (live-map.js): the minimap's chunks first (its memory, its previews and its unsaved
// writes), then the saved ones already read from the disk; a saved chunk not read yet is queued (`wanted`) and its region's summary drawn
// meanwhile, a region not in memory queued too (`regionsWanted`). Each chunk's answer is kept until the store changes it or the disk brings
// it (`forgetChunk`). The part of a store's interface view.js resolveChunk uses. Pure of game imports: the world is passed in.
import { savedKeyOf } from './store.js';
import { REGION_CHUNKS } from './region-store.js';

/** The most chunks and regions a session waits to read. */
export const WANT_CAP = 2048;
/** The chunk answers a session keeps (terrain.peek), cleared whole when full. */
const PEEK_CAP = 20000;
/** chunkSlot's offset and span: every chunk of a 30-million-block world gets its own number. */
const CHUNK_OFFSET = 1 << 21, CHUNK_SPAN = 1 << 22;

/**
 * @param {object} deps
 * @param {ReturnType<typeof import('./store.js').createStore>} deps.store the minimap's store
 * @param {{get:(key:string)=>any}} deps.coldCache the decoded saved chunks (book/raster-cache.js)
 * @param {import('./saved-keys.js').SavedKeys} deps.savedKeys
 * @param {import('./saved-keys.js').IdWorld} deps.world
 * @param {string} deps.dimensionId @param {number} deps.layerY
 */
export function createLiveTerrain({ store, coldCache, savedKeys, world, dimensionId, layerY }) {
    /** The saved key of a chunk, looked up in the world's saved ids (kept current by the store as it writes, so a chunk saved after
     *  the map opened is found too: a list made at the opening left them under the clouds). @param {number} cx @param {number} cz */
    const savedKey = (cx, cz) => savedKeyOf(savedKeys.ids(world), dimensionId, layerY, cx, cz);
    /** The saved chunks to read: property key -> the chunk. @type {Map<string,{cx:number, cz:number}>} */
    const wanted = new Map();
    /** The region summaries to read: "rx,rz" -> the region. @type {Map<string,{rx:number, rz:number}>} */
    const regionsWanted = new Map();
    /** @param {number} cx @param {number} cz */
    const cold = (cx, cz) => { const key = savedKey(cx, cz); return key === undefined ? undefined : coldCache.get(key); };
    /** Each chunk's answer, kept until the store changes it or the disk brings it (`forgetChunk`): at 16 blocks a cell every cell
     *  is a chunk of its own, and each look-up built three keys and walked three maps (171 ms for a job of 15 tiles in the user's
     *  game, 2026-11-14). @type {Map<number, any>} */
    const peeked = new Map();
    /** The same for a zoomed-out job, whose chunks may come from the region summaries (store.peekSummary). @type {Map<number, any>} */
    const peekedCoarse = new Map();
    /** A number per chunk for any chunk of the world (±1.9 million chunks each way). @param {number} cx @param {number} cz */
    const chunkSlot = (cx, cz) => (cx + CHUNK_OFFSET) * CHUNK_SPAN + (cz + CHUNK_OFFSET);
    const terrain = {
        /** Set by the job in progress: at COARSE_SCALE blocks a cell or more, a chunk not in memory is drawn from its region's
         *  summary, without a disk read. */
        coarse: false,
        /** @param {string} d @param {number} l @param {number} cx @param {number} cz */
        peek(d, l, cx, cz) {
            const answers = this.coarse ? peekedCoarse : peeked;
            const slot = chunkSlot(cx, cz);
            if (answers.has(slot)) return answers.get(slot);
            let raster = store.peek(d, l, cx, cz) ?? store.peekPending?.(d, l, cx, cz) ?? cold(cx, cz);
            if (raster === undefined && store.summaryLoaded?.(d, l, cx, cz) === false) {
                // Its region is read with the session's disk reads (readCold), and the tiles over it are drawn again then.
                const rx = Math.floor(cx / REGION_CHUNKS), rz = Math.floor(cz / REGION_CHUNKS);
                if (regionsWanted.size < WANT_CAP) regionsWanted.set(`${rx},${rz}`, { rx, rz });
            } else if (raster === undefined) {
                // The region summary is drawn at once. Zoomed out it is all the view needs; closer in the chunk itself is read too,
                // and its tiles are drawn again with it when it lands.
                // Blended closer in, plain zoomed out (a plain summary reduces at a read a cell, region-store.js chunkOf).
                raster = store.peekSummary?.(d, l, cx, cz, !this.coarse);
                if (raster !== undefined && !this.coarse) this.request(d, l, cx, cz);
            }
            if (answers.size >= PEEK_CAP) answers.clear();
            answers.set(slot, raster);
            return raster;
        },
        /** @param {number} cx @param {number} cz */
        forgetChunk: (cx, cz) => { const slot = chunkSlot(cx, cz); peeked.delete(slot); peekedCoarse.delete(slot); },
        forgetAll: () => { peeked.clear(); peekedCoarse.clear(); },
        /** @param {string} d @param {number} l @param {number} cx @param {number} cz */
        peekPreview: (d, l, cx, cz) => store.peekPreview?.(d, l, cx, cz),
        /** @param {string} _d @param {number} _l @param {number} cx @param {number} cz */
        request: (_d, _l, cx, cz) => {
            const key = savedKey(cx, cz);
            if (key !== undefined && wanted.size < WANT_CAP) wanted.set(key, { cx, cz });
        },
        revision: () => store.revision(),
    };
    return { terrain, wanted, regionsWanted };
}
