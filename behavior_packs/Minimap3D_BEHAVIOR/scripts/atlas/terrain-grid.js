// Decode screen-aligned source rows from chunk rasters, independent of lighting, projection and HUD style.
import { CHUNK, reduce } from './raster.js';
import { resolveChunk } from './terrain-source.js';
/** @typedef {import('./view.js').GridOptions} GridOptions */
/** The arrays collectRows fills for a view of `cols` x `rows` cells (angled-job.js builds them): a height code and a packed colour a
 *  cell (-1 for unknown), the face under each top and its one-block correction, and the unknown cells of each row; optionally the chunks
 *  already resolved for it (a job's grid keeps them from slice to slice).
 *  @typedef {{cols:number, rows:number, heights:Int16Array, packed:Int16Array, unknownRows:Uint16Array, walls:Uint16Array, fine:Uint8Array,
 *  sources?:Map<string, import('./raster.js').Raster|undefined>}} Grid */

/** @param {number} cols @param {number} rows */
export function createGrid(cols, rows) {
    const size = cols * rows;
    return { cols, rows, heights: new Int16Array(size), packed: new Int16Array(size), unknownRows: new Uint16Array(rows),
        walls: new Uint16Array(size), fine: new Uint8Array(size) };
}

/** One job, one coordinate plan. Each horizontal run belongs to one chunk; its raster stays
 * valid across slices of the same chunk row, including a missing raster (recorded in sources).
 * @param {GridOptions} options @param {Grid} state */
export function createRowCollector(options, state) {
    const { cols, scale, dimensionId, layerY, store } = options, fallbacks = options.fallbacks ?? [];
    const originX = Math.floor(options.centerX) - ((cols >> 1) * scale);
    const originZ = Math.floor(options.centerZ) - ((options.rows >> 1) * scale);
    const factor = Math.min(CHUNK, Math.max(1, scale)), side = CHUNK / factor;
    const sources = state.sources ?? new Map();
    const { heights, packed, unknownRows, walls, fine } = state;
    const fog = options.fog === true;
    const cells = new Int32Array(cols);
    /** @type {{cx:number, start:number, end:number, raster:import('./raster.js').Raster|undefined}[]} */
    const runs = [];
    for (let col = 0; col < cols; col++) {
        const bx = originX + col * scale, cx = Math.floor(bx / CHUNK);
        cells[col] = Math.floor((bx - cx * CHUNK) / factor);
        let run = runs[runs.length - 1];
        if (!run || run.cx !== cx) runs.push(run = { cx, start: col, end: col, raster: undefined });
        run.end = col + 1;
    }
    let lastCz = NaN;
    /** @param {number} first @param {number} last */
    return function collect(first, last) {
        for (let row = first; row <= last; row++) {
            const bz = originZ + row * scale, cz = Math.floor(bz / CHUNK);
            const rowCell = Math.floor((bz - cz * CHUNK) / factor) * side, base = row * cols;
            let unknown = 0;
            for (const run of runs) {
                if (cz !== lastCz) {
                    const key = run.cx + ',' + cz;
                    if (sources.has(key)) run.raster = sources.get(key);
                    else {
                        const chunk = options.resolved?.get(key)?.raster ?? resolveChunk(store, dimensionId, layerY, fallbacks,
                            run.cx, cz, true, options.wholeChunks === true, options.exactChunks === true);
                        run.raster = chunk === undefined || factor === 1 ? chunk : reduce(chunk, factor);
                        sources.set(key, run.raster);
                    }
                }
                const source = run.raster, end = run.end;
                if (source === undefined) {
                    heights.fill(-1, base + run.start, base + end);
                    packed.fill(-1, base + run.start, base + end);
                    unknown += end - run.start;
                    continue;
                }
                const { heights: h, colors: c, walls: w, fine: f } = source;
                for (let col = run.start, i = base + col; col < end; col++, i++) {
                    const cell = rowCell + cells[col], height = h[cell], color = c[cell];
                    if (height === 0 || (fog && color === 0)) { heights[i] = packed[i] = -1; unknown++; }
                    else { heights[i] = height; packed[i] = color; walls[i] = w?.[cell] ?? 0; fine[i] = f?.[cell] ?? 0; }
                }
            }
            unknownRows[row] = unknown;
            lastCz = cz;
        }
    };
}
/** One-shot collection. Incremental render jobs keep their own collector across all slices.
 * @param {GridOptions} options @param {Grid} state @param {number} first @param {number} last */
export function collectRows(options, state, first, last) {
    createRowCollector(options, state)(first, last);
}
