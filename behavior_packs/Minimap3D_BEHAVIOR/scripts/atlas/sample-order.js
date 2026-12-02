// Sampling contract shared by the scanner, cave inheritance and the terrain compositor.
import { CHUNK } from './raster.js';
export const OVERVIEW_SAMPLES = 4, COARSE_STEP = 4, COARSE_SAMPLES = 16, GRID_STEP = 2, GRID_SAMPLES = 64;
// Nested 4 -> 16 -> 64 -> 256 samples: rapid coverage, then coarse, grid and fine detail.
// Every measurement is retained as an exact column; no phase re-reads it.
/** @type {number[]} */
const ORDER = [];
{
    const taken = new Set();
    /** @param {number} cell */
    const take = cell => { if (!taken.has(cell)) { taken.add(cell); ORDER.push(cell); } };
    for (let z = 2; z < CHUNK; z += 8) for (let x = 2; x < CHUNK; x += 8) take(z * CHUNK + x);
    for (let z = 2; z < CHUNK; z += COARSE_STEP) for (let x = 2; x < CHUNK; x += COARSE_STEP) take(z * CHUNK + x);
    for (let z = 0; z < CHUNK; z += GRID_STEP) for (let x = 0; x < CHUNK; x += GRID_STEP) take(z * CHUNK + x);
    for (let i = 0; i < CHUNK * CHUNK; i++) take(i);
}
export const SAMPLE_ORDER = Object.freeze(ORDER);
// A chunk has 256 cells: every rank from 0 to 255 fits in a byte.
export const SAMPLE_RANK = new Uint8Array(CHUNK * CHUNK);
SAMPLE_ORDER.forEach((cell, rank) => { SAMPLE_RANK[cell] = rank; });
