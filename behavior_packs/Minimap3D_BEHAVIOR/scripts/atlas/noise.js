// Value noise for the 3D map's clouds, shared by the game (angled-light.js) and the art tool that draws the book's cloud sheet
// (tools/clouds-art.mjs), so both draw the same kind of cloud. Pure: no game imports.

/** A value in 0..1 for a lattice point, the same every time (an integer hash). @param {number} x @param {number} z @param {number} [seed] */
export function lattice(x, z, seed = 0) {
    let h = Math.imul(x | 0, 0x27d4eb2d) ^ Math.imul(z | 0, 0x165667b1) ^ Math.imul(seed | 0, 0x2c1b3c6d);
    h = Math.imul(h ^ (h >>> 15), 0x2c1b3c6d);
    h ^= h >>> 12;
    return (h >>> 0) / 4294967295;
}
/** Quintic easing: the lattice's squares do not show through as they do with a cubic one. @param {number} t */
const ease = t => t * t * t * (t * (t * 6 - 15) + 10);
/** Smooth value noise at (x, z) with `size` units between lattice points; with `period` lattice points the noise wraps (tiles).
 *  @param {number} x @param {number} z @param {number} size @param {{seed?:number, period?:number}} [options] @returns {number} 0..1 */
export function valueNoise(x, z, size, options) {
    const seed = options?.seed ?? 0, period = options?.period;
    const fx = x / size, fz = z / size, x0 = Math.floor(fx), z0 = Math.floor(fz);
    const sx = ease(fx - x0), sz = ease(fz - z0);
    // No closures a call: the clouds of a view are tens of thousands of calls in the game's interpreter.
    const xa = period ? ((x0 % period) + period) % period : x0, xb = period ? (((x0 + 1) % period) + period) % period : x0 + 1;
    const za = period ? ((z0 % period) + period) % period : z0, zb = period ? (((z0 + 1) % period) + period) % period : z0 + 1;
    const top = lattice(xa, za, seed) * (1 - sx) + lattice(xb, za, seed) * sx;
    const bottom = lattice(xa, zb, seed) * (1 - sx) + lattice(xb, zb, seed) * sx;
    return top * (1 - sz) + bottom * sz;
}
/** valueNoise(x, z, size) over a grid of cols x rows whole units from (x0, z0), row by row into `out`: the same values, cell for cell,
 *  with each lattice point hashed once for the grid instead of four times a cell (a cloud cell was 16 hashes, 2026-11-16).
 *  @param {number} x0 @param {number} z0 @param {number} cols @param {number} rows @param {number} size @param {Float64Array} out */
export function valueNoiseGrid(x0, z0, cols, rows, size, out) {
    const lx0 = Math.floor(x0 / size), lz0 = Math.floor(z0 / size);
    const lw = Math.floor((x0 + cols - 1) / size) - lx0 + 2, lh = Math.floor((z0 + rows - 1) / size) - lz0 + 2;
    const points = new Float64Array(lw * lh);
    for (let j = 0; j < lh; j++) for (let i = 0; i < lw; i++) points[j * lw + i] = lattice(lx0 + i, lz0 + j);
    // The columns' lattice cells and weights are the same on every row.
    const cell = new Int32Array(cols), weight = new Float64Array(cols);
    for (let col = 0; col < cols; col++) { const fx = (x0 + col) / size, xi = Math.floor(fx); cell[col] = xi - lx0; weight[col] = ease(fx - xi); }
    for (let row = 0; row < rows; row++) {
        const fz = (z0 + row) / size, zi = Math.floor(fz), sz = ease(fz - zi), at = (zi - lz0) * lw;
        for (let col = 0; col < cols; col++) {
            const sx = weight[col], i = at + cell[col];
            const top = points[i] * (1 - sx) + points[i + 1] * sx;
            const bottom = points[i + lw] * (1 - sx) + points[i + lw + 1] * sx;
            out[row * cols + col] = top * (1 - sz) + bottom * sz;
        }
    }
}
