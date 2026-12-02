// Resolve one chunk from complete land, scan previews and fallback cave bands. No drawing or world writes.
import { CHUNK, PIXELS, createRaster, heightCode, sameCells } from './raster.js';
import { COARSE_SAMPLES as COARSE_STAGE, GRID_SAMPLES, SAMPLE_ORDER, SAMPLE_RANK as RANK } from './sample-order.js';
const COMPOSITE_CAP = 256;
/** @type {WeakMap<object, Map<string,{current:any, samples:number, layers:any[], raster:import('./raster.js').Raster}>>} */
const composites = new WeakMap();
/** Flat copies of coarse previews, by preview identity (a new preview is a new object). @type {WeakMap<object, any>} */
const FLAT = new WeakMap();
/** The coarse samples of a preview that has only its overview or its 16-sample stage sit on a grid: x and z = 2, 10 for four
 *  samples, 2, 6, 10, 14 for sixteen (SAMPLE_ORDER's first 4 and 16 cells).
 *  @param {number} samples @returns {number[]} */
function sampleGrid(samples) { return samples >= 16 ? [2, 6, 10, 14] : [2, 10]; }
/** The 4- or 16-sample preview painted by bilinear interpolation of its samples, colour (per 4-bit channel) and height, instead of the
 *  scanner's flat 8 x 8 / 4 x 4 blocks, which read as a checkerboard in fast flight. The samples keep their exact values, cells beyond
 *  the outermost ones hold the edge sample, and nothing is read from the world. Without all of its samples known it returns undefined
 *  (the caller keeps the block fill: nothing is invented).
 *
 *  Samples have a class, wall or open floor. In a cave or the Nether a wall column is painted at the band height and a floor is the block
 *  the ray from the band hit, always under it, so a sample is a wall when its height code is at least the band's (`layerY`); on the
 *  surface layer no column is that high and every sample is a floor. A cell blends only the corner samples of the class of its nearest
 *  corner: interpolating between a dark wall and a bright floor left the exact samples as bright dots on a blurred dark field. (On an
 *  even band the floor one block under it shares the wall's height code, which makes a crawl space paint as walls: accepted.)
 *  @param {import('./raster.js').Raster} preview @param {number} samples 4..16 @param {number} layerY @returns {import('./raster.js').Raster|undefined} */
function smoothed(preview, samples, layerY) {
    const grid = sampleGrid(samples);
    for (const z of grid) for (const x of grid) if (!known(preview, z * CHUNK + x)) return undefined;
    const taps = tapsOf(grid);
    const wallCode = heightCode(layerY);
    const out = createRaster();
    const { colors, heights } = preview;
    for (let cell = 0; cell < PIXELS; cell++) {
        const a = taps.a[cell], b = taps.b[cell], c = taps.c[cell], d = taps.d[cell];
        let w00 = taps.w00[cell], w10 = taps.w10[cell], w01 = taps.w01[cell], w11 = taps.w11[cell];
        const wall00 = heights[a] >= wallCode, wall10 = heights[b] >= wallCode, wall01 = heights[c] >= wallCode, wall11 = heights[d] >= wallCode;
        if (wall00 !== wall10 || wall00 !== wall01 || wall00 !== wall11) {
            // Mixed classes: the nearest corner (the largest weight) names the class, the other class's corners drop out.
            const top = Math.max(w00, w10, w01, w11);
            const wall = top === w00 ? wall00 : top === w10 ? wall10 : top === w01 ? wall01 : wall11;
            if (wall00 !== wall) w00 = 0;
            if (wall10 !== wall) w10 = 0;
            if (wall01 !== wall) w01 = 0;
            if (wall11 !== wall) w11 = 0;
            const total = w00 + w10 + w01 + w11;
            w00 /= total; w10 /= total; w01 /= total; w11 /= total;
        }
        const ca = colors[a], cb = colors[b], cc = colors[c], cd = colors[d];
        const red = ((ca >> 8) & 15) * w00 + ((cb >> 8) & 15) * w10 + ((cc >> 8) & 15) * w01 + ((cd >> 8) & 15) * w11;
        const green = ((ca >> 4) & 15) * w00 + ((cb >> 4) & 15) * w10 + ((cc >> 4) & 15) * w01 + ((cd >> 4) & 15) * w11;
        const blue = (ca & 15) * w00 + (cb & 15) * w10 + (cc & 15) * w01 + (cd & 15) * w11;
        out.colors[cell] = (Math.round(red) << 8) | (Math.round(green) << 4) | Math.round(blue);
        out.heights[cell] = Math.max(1, Math.round(heights[a] * w00 + heights[b] * w10 + heights[c] * w01 + heights[d] * w11));
    }
    return out;
}
/** The four corner samples and bilinear weights of every cell for a sample grid, built once per grid (the 2 x 2 and the 4 x 4 stage).
 *  @type {Map<number, {a:Uint8Array,b:Uint8Array,c:Uint8Array,d:Uint8Array,w00:Float64Array,w10:Float64Array,w01:Float64Array,w11:Float64Array}>} */
const TAPS = new Map();
/** @param {number[]} grid @returns {{a:Uint8Array,b:Uint8Array,c:Uint8Array,d:Uint8Array,w00:Float64Array,w10:Float64Array,w01:Float64Array,w11:Float64Array}} */
function tapsOf(grid) {
    const n = grid.length;
    let taps = TAPS.get(n);
    if (taps) return taps;
    const step = grid[1] - grid[0];
    taps = { a: new Uint8Array(PIXELS), b: new Uint8Array(PIXELS), c: new Uint8Array(PIXELS), d: new Uint8Array(PIXELS),
        w00: new Float64Array(PIXELS), w10: new Float64Array(PIXELS), w01: new Float64Array(PIXELS), w11: new Float64Array(PIXELS) };
    for (let z = 0; z < CHUNK; z++) {
        const v = Math.max(0, Math.min(n - 1, (z - grid[0]) / step)), j = Math.min(n - 2, Math.floor(v)), tz = v - j;
        for (let x = 0; x < CHUNK; x++) {
            const u = Math.max(0, Math.min(n - 1, (x - grid[0]) / step)), i = Math.min(n - 2, Math.floor(u)), tx = u - i;
            const cell = z * CHUNK + x, a = (grid[j] * CHUNK) + grid[i];
            taps.a[cell] = a; taps.b[cell] = a + step; taps.c[cell] = a + step * CHUNK; taps.d[cell] = a + step * CHUNK + step;
            taps.w00[cell] = (1 - tx) * (1 - tz); taps.w10[cell] = tx * (1 - tz); taps.w01[cell] = (1 - tx) * tz; taps.w11[cell] = tx * tz;
        }
    }
    TAPS.set(n, taps);
    return taps;
}
/** A coarse preview as it is painted while its chunk is still being sampled, its sample count kept. With only the 4 or 16 coarse
 *  samples it is their bilinear interpolation (`smoothed`: a blurry but readable picture). With measured columns beyond them it keeps
 *  its colours and gets one height for every known cell (its first sample's), so it paints without relief inside the chunk: the
 *  coarse blocks next to exact columns of other heights drew as a grid of shade lines in a cave (images/12.png).
 *  @param {import('./raster.js').Raster} preview @param {number} layerY the layer the preview belongs to @returns {import('./raster.js').Raster} */
export function flattened(preview, layerY) {
    const count = /** @type {any} */ (preview).samples ?? PIXELS;
    // Minimap 3D & Compass: from the 2-block grid on (scanner.js GRID_SAMPLES) every 2 x 2 blocks hold their own measured column, its height, its face
    // and its canopy mark: the preview is drawn as it is, relief included (at 2 blocks a cell, the minimap's, it is exact).
    if (count >= GRID_SAMPLES) return preview;
    // The store advances a preview's sample count in place when no cell changed: a picture built for one stage (the 2 x 2 grid, the
    // 4 x 4 grid, or the flat one) is valid for that stage only.
    const stage = count > COARSE_STAGE ? 0 : sampleGrid(count).length;
    let flat = FLAT.get(preview);
    if (flat && /** @type {any} */ (flat).stage === stage) {
        flat.samples = count;
        return flat;
    }
    if (stage > 0) {
        const picture = smoothed(preview, count, layerY);
        if (picture) {
            /** @type {any} */ (picture).samples = count; /** @type {any} */ (picture).stage = stage;
            FLAT.set(preview, picture);
            return picture;
        }
    }
    flat = createRaster();
    let level = preview.heights[SAMPLE_ORDER[0]];
    for (let cell = 0; level === 0 && cell < PIXELS; cell++) level = preview.heights[cell];
    for (let cell = 0; cell < PIXELS; cell++) {
        flat.colors[cell] = preview.colors[cell];
        flat.heights[cell] = preview.heights[cell] === 0 ? 0 : level;
    }
    /** @type {any} */ (flat).samples = /** @type {any} */ (preview).samples;
    /** @type {any} */ (flat).stage = stage;
    FLAT.set(preview, flat);
    return flat;
}
/** @param {import('./raster.js').Raster} raster @param {number} cell */
function known(raster, cell) { return raster.heights[cell] !== 0 && raster.colors[cell] !== 0; }
/** The terrain of one chunk for a layer being drawn, cell by cell. A cell comes
 *  from the layer's own raster when it measured it; otherwise from the first
 *  fallback layer (the one just left first) that holds a measured colour there;
 *  only then from the coarse block fill of a preview, the layer's own before a
 *  fallback's. A finished chunk is returned as is. The composite is cached
 *  while its inputs keep their identity, so repaints stay stable and cheap.
 *  @param {ReturnType<typeof import('./store.js').createStore>} store @param {string} dimensionId
 *  @param {number} layerY @param {number[]} fallbacks @param {number} cx @param {number} cz
 *  @param {boolean} [request] queue a disk read when the layer has nothing in memory
 *  @param {boolean} [whole] while the layer's chunk is incomplete, return the first complete fallback chunk itself instead of a cell mix
 *  of the layer's preview and the fallbacks (a mix reads as little squares in the minimap)
 *  @param {boolean} [exact] only exact land: a chunk read to fewer columns than its 2-block grid, and land known by its region summary
 *  alone, are not drawn yet (unknown) but the complete fallback chunk is. The minimap (2026-11-19, the user: "sigue pintando zonas mal y
 *  luego las vuelve a pintar bien ... estamos haciendo como doble trabajo"): a picture drawn from 4 or 16 samples, or from the summary's
 *  four blocks a cell, was drawn again when the chunk was read; each chunk is drawn once, when it is right.
 *  @returns {import('./raster.js').Raster|undefined} */
export function resolveChunk(store, dimensionId, layerY, fallbacks, cx, cz, request = false, whole = false, exact = false) {
    const peeked = store.peek(dimensionId, layerY, cx, cz);
    if (peeked === undefined && request) store.request(dimensionId, layerY, cx, cz);
    const coarse = peeked !== undefined && peeked === store.peekPreview?.(dimensionId, layerY, cx, cz);
    if (peeked !== undefined && !coarse) return peeked;
    if (exact && (peeked === undefined || (/** @type {any} */ (peeked).samples ?? PIXELS) < GRID_SAMPLES)) {
        // A band just left stands in, read whole or to its 2-block grid (the store keeps those, store.js retainPreviews): what the
        // minimap would draw of it as its own layer.
        for (const fallback of fallbacks) {
            if (typeof fallback !== 'number' || fallback === layerY) continue;
            const raster = store.peek(dimensionId, fallback, cx, cz);
            if (raster === undefined) continue;
            const preview = store.peekPreview?.(dimensionId, fallback, cx, cz);
            if (raster !== preview) return raster;
            if ((/** @type {any} */ (preview).samples ?? PIXELS) >= GRID_SAMPLES) return flattened(raster, fallback);
        }
        return undefined;
    }
    if (whole) {
        for (const fallback of fallbacks) {
            if (typeof fallback !== 'number' || fallback === layerY) continue;
            const raster = store.peek(dimensionId, fallback, cx, cz);
            if (raster !== undefined && raster !== store.peekPreview?.(dimensionId, fallback, cx, cz)) return raster;
        }
    }
    // A chunk still being sampled paints flat: the coarse blocks copy the height of their sample, so the relief between
    // them drew as a grid of shade lines (in a cave, images/12.png).
    const current = coarse ? flattened(/** @type {import('./raster.js').Raster} */ (peeked), layerY) : peeked;
    /** @type {Array<{raster:import('./raster.js').Raster, limit:number}>} */
    const layers = [];
    for (const fallback of fallbacks) {
        if (typeof fallback !== 'number' || fallback === layerY) continue;
        const raster = store.peek(dimensionId, fallback, cx, cz);
        if (raster === undefined) continue;
        const preview = store.peekPreview?.(dimensionId, fallback, cx, cz);
        layers.push({ raster, limit: raster === preview ? (preview.samples ?? PIXELS) : PIXELS });
    }
    // Nothing of the chunk in memory yet (a join, a teleport, land explored in an earlier session): its region summary (region-store.js,
    // four blocks a cell) is drawn at once while the disk read queued above lands, instead of clouds over land that is explored; blended
    // (the views that read chunks here draw closer than its four blocks a cell: the minimap, the book's closer zooms).
    if (!layers.length) return current ?? store.peekSummary?.(dimensionId, layerY, cx, cz, true);
    const samples = coarse ? (/** @type {any} */ (current).samples ?? PIXELS) : 0;
    const key = `${dimensionId}|${layerY}|${cx},${cz}`;
    let cache = composites.get(store);
    if (!cache) composites.set(store, cache = new Map());
    const cached = cache.get(key);
    if (cached && cached.current === current && cached.samples === samples && cached.layers.length === layers.length
        && cached.layers.every((entry, index) => entry.raster === layers[index].raster && entry.limit === layers[index].limit)) return cached.raster;
    const out = createRaster();
    // Fewer than a full coarse stage of samples (4 of them) over a fallback band: the band is the picture and the layer's own few exact
    // samples, which would sit on it as isolated dots, wait for the 16-sample stage. A cell the bands do not know still gets the preview.
    const ownYields = coarse && samples < COARSE_STAGE;
    for (let cell = 0; cell < PIXELS; cell++) {
        let from;
        if (coarse && RANK[cell] < samples && !ownYields) from = current;
        else {
            for (const layer of layers) if (RANK[cell] < layer.limit && known(layer.raster, cell)) { from = layer.raster; break; }
            if (from === undefined && coarse && /** @type {any} */ (current).heights[cell] !== 0) from = current;
            if (from === undefined) for (const layer of layers) if (known(layer.raster, cell)) { from = layer.raster; break; }
        }
        if (from === undefined) continue;
        out.colors[cell] = from.colors[cell];
        out.heights[cell] = from.heights[cell];
        out.walls[cell] = from.walls?.[cell] ?? 0;
        out.fine[cell] = from.fine?.[cell] ?? 0;
    }
    // A new preview of the layer often changes nothing this view shows (the first samples of a layer chunk hide behind the band just
    // left): the composite keeps the identity of the one it replaces, so the minimap sees no changed source and repaints nothing.
    const result = cached && sameCells(cached.raster, out) ? cached.raster : out;
    if (cache.size >= COMPOSITE_CAP) cache.clear();
    cache.set(key, { current, samples, layers, raster: result });
    return result;
}
