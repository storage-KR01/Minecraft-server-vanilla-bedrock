// A read-only world overview of the same exploration recorded by the minimap.
// No block scans, forced chunks, property writes or cache hydration occur here.
import { CLEAR_CELL } from '../atlas/glyph.js';
import { savedChunkAt } from '../atlas/store.js';
import { CHUNK, createRaster, decode } from '../atlas/raster.js';
import { createTerrainJob, dressLines, flattened } from '../atlas/view.js';
import { RELIEF_FALLOFF, reliefTilt } from '../atlas/angled.js';
import { SUMMARY_FACTOR } from '../atlas/region-store.js';

// A 192-cell side preserves one-block samples across a larger area than 128.
// The minimap source itself has one sample per block; it cannot supply finer
// detail. Larger explored bounds are still aggregated into this finite overview.
// Keep the bound fixed: a square frame scales in both memory and wire size. The
// Atlas book asks for 288 cells (book-layout.js MAP_SIDE, 0.8.3.36).
export const OVERVIEW_SIDE = 192;
/** How the 3D relief falls off as the book zooms out (atlas/angled.js reliefTilt, shared with the live map). */
export { RELIEF_FALLOFF };
export const OVERVIEW_MAX_SIDE = 288;
export const READS_PER_TICK = 2;
export const CHUNKS_PER_TICK = 8;
export const ASSEMBLY_ROWS_PER_TICK = 8;
/** The widest focused scale (blocks per cell) a capture accepts; wider views are the fitted overview. */
export const MAX_FOCUS_SCALE = 64;

/** The square a focused view covers: `side` cells of `scale` blocks around the focus, aligned to the scale so a pan or a
 *  zoom keeps the same cell boundaries. Scale 1 is exactly the detail view of earlier versions. */
export function focusBounds(focus, side, scale = 1) {
  const span = side * scale;
  const origin = value => Math.floor((Math.floor(value) - Math.floor(span / 2)) / scale) * scale;
  return { originX: origin(focus.x), originZ: origin(focus.z), scale, side };
}

/** Compute a square scale and bounds that contain every known chunk and player. */
export function overviewBounds(addresses, player, side = OVERVIEW_SIDE) {
  if (!Number.isInteger(side) || side < 1 || side > OVERVIEW_MAX_SIDE) throw new Error('Invalid overview size');
  let minX = Infinity, minZ = Infinity, maxX = -Infinity, maxZ = -Infinity;
  for (const at of addresses) {
    const x = at.cx * CHUNK, z = at.cz * CHUNK;
    if (![x, z, x + CHUNK - 1, z + CHUNK - 1].every(Number.isSafeInteger)) throw new Error('Invalid chunk coordinates');
    minX = Math.min(minX, x); minZ = Math.min(minZ, z);
    maxX = Math.max(maxX, x + CHUNK - 1); maxZ = Math.max(maxZ, z + CHUNK - 1);
  }
  if (player && Number.isFinite(player.x) && Number.isFinite(player.z)) {
    const x = Math.floor(player.x), z = Math.floor(player.z);
    if (![x, z].every(Number.isSafeInteger)) throw new Error('Invalid player coordinates');
    minX = Math.min(minX, x); minZ = Math.min(minZ, z);
    maxX = Math.max(maxX, x); maxZ = Math.max(maxZ, z);
  }
  if (!Number.isFinite(minX)) minX = minZ = maxX = maxZ = 0;
  const width = maxX - minX + 1, height = maxZ - minZ + 1;
  const scale = Math.max(1, Math.ceil(Math.max(width, height) / side));
  const originX = minX - Math.floor((side * scale - width) / 2);
  const originZ = minZ - Math.floor((side * scale - height) / 2);
  if (![scale, originX, originZ, originX + side * scale, originZ + side * scale].every(Number.isSafeInteger)) throw new Error('Overview bounds exceed safe coordinates');
  return { originX, originZ, scale, side, minX, minZ, maxX, maxZ };
}

/** Atlas's transparent full-width spacer: a cell with nothing drawn (glyph.js CLEAR_CELL). */
export const CLEAR_GLYPH = CLEAR_CELL;
/**
 * Builds one bounded overview using only the minimap's own explored data.
 * The saved ids come from `savedKeys` (atlas/saved-keys.js: listed once a session and kept current by the stores), else from one
 * `world.getDynamicPropertyIds()`; cold persisted entries
 * are read at most `readsPerTick` per tick (twice by default), directly, to avoid
 * evicting the minimap's LRU. `budgetMs` also yields once that much wall time of
 * a tick went into reads; `coldCache` (get/set by property key) keeps decoded
 * cold rasters between captures, so a zoom or a pan re-reads nothing it read
 * before. `workBudgetMs` lets the painting and assembly bands run on in the same
 * tick until that much wall time went by, instead of one band a tick (a frame
 * then takes a few ticks, not about fifty). In-memory and pending data win over disk and over that cache; previews
 * are used as the minimap uses them if no exact raster is available. A `focus`
 * with a `scale` captures `side` cells of `scale` blocks around it (the Atlas
 * book's zoom levels); without a focus the view fits everything explored. The
 * output is a snapshot.
 */
/** The scale (blocks per cell) of a frame of `side` cells centred on `centre` that holds every explored chunk, at most `maxScale`
 *  (0.8.3.39, the Atlas book's map centred on the player: what lies farther is reached by moving the map).
 *  @param {ReadonlyArray<{ cx: number, cz: number }>} addresses @param {{ x: number, z: number }} centre @param {number} side @param {number} maxScale */
export function centredScale(addresses, centre, side, maxScale) {
  const x0 = Math.floor(centre.x), z0 = Math.floor(centre.z);
  let reach = 0;
  for (const at of addresses) {
    const x = at.cx * CHUNK, z = at.cz * CHUNK;
    reach = Math.max(reach, Math.abs(x - x0), Math.abs(x + CHUNK - 1 - x0), Math.abs(z - z0), Math.abs(z + CHUNK - 1 - z0));
  }
  return Math.max(1, Math.min(maxScale, Math.ceil((2 * reach + 2) / side)));
}

/**
 * `pace` (0.8.3.38), when given, is an object holding `readsPerTick`, `budgetMs` and `workBudgetMs`, read again on every tick in place
 * of those three options: the Atlas book speeds a capture up when a player starts to wait for it (book/frame-cache.js).
 * `centre` with `maxScale` (0.8.3.39): a frame centred on that point, at the scale that holds everything explored round it
 * (`centredScale`), at most `maxScale`; only the chunks inside it are read.
 * `shadows: false` (atlas/light-phase.js: the overworld's surface at night) draws no cast sun shadow; the frame says which light it was
 * drawn under (`shadows`), so the book captures it again under the other one (book/frame-cache.js).
 */
export async function captureExploredOverview({ world, store, dimensionId, layerY, player, nextTick,
  side = OVERVIEW_SIDE, focus, scale = 1, centre, maxScale = MAX_FOCUS_SCALE, current = () => true,
  readsPerTick = READS_PER_TICK, budgetMs, workBudgetMs, now = Date.now, coldCache, savedKeys, pace, shadows = true }) {
  if (centre !== undefined && (![centre?.x, centre?.z].every(Number.isFinite) || !Number.isInteger(maxScale) || maxScale < 1 || maxScale > MAX_FOCUS_SCALE))
    throw new Error('Invalid overview centre');
  if (pace !== undefined && (typeof pace !== 'object' || pace === null || !Number.isInteger(pace.readsPerTick) || pace.readsPerTick < 1))
    throw new Error('Invalid capture pace');
  if (!world || !store || typeof nextTick !== 'function' || typeof store.addresses !== 'function') throw new Error('Overview requires the shared store and scheduler');
  if (typeof dimensionId !== 'string' || !Number.isSafeInteger(layerY)) throw new Error('Invalid overview layer');
  if (!Number.isInteger(side) || side < 1 || side > OVERVIEW_MAX_SIDE) throw new Error('Invalid overview size');
  if (!Number.isInteger(scale) || scale < 1 || scale > MAX_FOCUS_SCALE) throw new Error('Invalid overview scale');
  if (!Number.isInteger(readsPerTick) || readsPerTick < 1) throw new Error('Invalid read budget');
  if (focus && (![focus.x, focus.z].every(Number.isFinite) ||
      ![Math.floor(focus.x), Math.floor(focus.z)].every(Number.isSafeInteger))) throw new Error('Invalid detail focus');
  if (!current()) throw new Error('Overview cancelled');
  // When this tick's script began: the longest stretch between two ticks goes to the log of a slow frame (timing.longest).
  let resumed = now();
  // Snapshot and filter the index, never scan terrain or load chunks.
  const persisted = new Map(), candidates = new Map();
  // With the shared index the world's property ids are never listed again: listing them is one native call over every saved chunk
  // the spikes of up to 262 ms of the 0.8.3.27 test.
  for (const key of savedKeys ? savedKeys.ids(world) : world.getDynamicPropertyIds()) {
    const chunk = savedChunkAt(key, dimensionId, layerY);
    if (chunk) {
      const id = `${chunk.cx},${chunk.cz}`; persisted.set(id, key); candidates.set(id, { dimensionId, layerY, ...chunk });
    }
  }
  for (const at of store.addresses()) {
    if (at && at.dimensionId === dimensionId && at.layerY === layerY && [at.cx, at.cz].every(Number.isSafeInteger))
      candidates.set(`${at.cx},${at.cz}`, at);
  }
  const allAddresses = [...candidates.values()];
  const bounds = focus ? focusBounds(focus, side, scale) : centre ? focusBounds(centre, side, centredScale(allAddresses, centre, side, maxScale))
    : overviewBounds(allAddresses, player, side);
  // A focused or centred frame is a window onto the world: what lies outside it is left out, not an error.
  const windowed = !!(focus || centre);
  const span = side * bounds.scale;
  if (![bounds.originX, bounds.originZ, bounds.originX + span - 1, bounds.originZ + span - 1].every(Number.isSafeInteger))
    throw new Error('Detail bounds exceed safe coordinates');
  // Detail reads only chunks intersecting the focused view; distant explored
  // regions remain saved and require no per-chunk reads for this frame.
  const addresses = windowed ? allAddresses.filter(at => at.cx * CHUNK < bounds.originX + span &&
    at.cx * CHUNK + CHUNK > bounds.originX && at.cz * CHUNK < bounds.originZ + span &&
    at.cz * CHUNK + CHUNK > bounds.originZ) : allAddresses;
  const countCells = side * side;
  // Whole sums: at most 16 x 16 blocks a cell of 4-bit channels and 8-bit heights, so 32-bit integers hold them (half the memory of
  // the float arrays of 0.8.3.39, made again for every capture).
  const counts = new Uint32Array(countCells), red = new Uint32Array(countCells), green = new Uint32Array(countCells), blue = new Uint32Array(countCells), heights = new Uint32Array(countCells);
  // At one block a cell the 3D view keeps each column's face and exact height (raster.js walls, fine); wider cells average the tops only.
  const oneBlock = bounds.scale === 1;
  const faceCells = new Uint16Array(oneBlock ? countCells : 0), fineCells = new Uint8Array(oneBlock ? countCells : 0);
  let knownChunks = 0, readFailures = 0, chunksThisTick = 0, readsThisTick = 0, tickStart = now();
  // The frame cell of each of a chunk's 16 columns and the first cell of each of its 16 rows (-1: outside the frame), worked out once a
  // chunk instead of twice a block (0.8.3.40: two divisions for every block of every chunk were most of a capture's time).
  const colOf = new Int32Array(CHUNK), rowOf = new Int32Array(CHUNK);
  // The budgets of this tick: the pace's, when there is one, else the options'.
  const reads = () => (pace ? pace.readsPerTick : readsPerTick);
  const readMs = () => (pace ? pace.budgetMs : budgetMs);
  const workMs = () => (pace ? pace.workBudgetMs : workBudgetMs);
  // Cached cold rasters are free; the chunk budget grows with the read budget so a fast capture is not held back by it.
  const chunksPerTick = () => Math.max(CHUNKS_PER_TICK, reads() * 4);
  // The script time of each section of the capture and the ticks it spanned (0.8.3.40), for the book's log of a slow frame: the time
  // waited between ticks is not in it.
  // The longest stretch of script in one tick, and the section it ended in (2026-11-18: Watchdog spikes of 122-186 ms at the start of
  // the user's captures, and nothing said which part of them it was).
  const timing = { chunks: 0, assembly: 0, terrain: 0, ticks: 0, longest: 0, longestPhase: 'chunks' };
  /** Books the stretch of script since the tick began. */
  const stretch = () => { const spent = now() - resumed; if (spent > timing.longest) { timing.longest = spent; timing.longestPhase = phase; } };
  /** @type {'chunks'|'assembly'|'terrain'} */
  let phase = 'chunks', phaseMark = now();
  /** Books the time since the last mark to the current section, then goes on in `next`. @param {typeof phase} next */
  const spend = next => { const t = now(); timing[phase] += t - phaseMark; phaseMark = t; phase = next; };
  const yieldTick = async () => {
    spend(phase);
    stretch();
    timing.ticks++;
    await nextTick();
    if (!current()) throw new Error('Overview cancelled');
    chunksThisTick = 0; readsThisTick = 0; tickStart = now(); phaseMark = tickStart; resumed = tickStart;
  };
  const readsSpent = () => readsThisTick >= reads() || (readMs() !== undefined && readsThisTick > 0 && now() - tickStart >= /** @type {number} */ (readMs()));
  // Without a work budget every band waits for the next tick, as it always did.
  const workSpent = () => workMs() === undefined || now() - tickStart >= /** @type {number} */ (workMs());
  for (let n = 0; n < addresses.length; n++) {
    if (!current()) throw new Error('Overview cancelled');
    const at = addresses[n], id = `${at.cx},${at.cz}`, key = persisted.get(id);
    const cached = store.peek(dimensionId, layerY, at.cx, at.cz);
    const preview = store.peekPreview?.(dimensionId, layerY, at.cx, at.cz);
    const pending = store.peekPending?.(dimensionId, layerY, at.cx, at.cz);
    let raster = pending ?? (cached !== preview ? cached : undefined);
    if (raster === undefined && key !== undefined) raster = coldCache?.get(key);
    // From four blocks a cell a frame averages colours and heights only: the region summary gives the same, without the chunk's read (a
    // region not in memory is one read for 256 chunks, counted against the budget).
    if (raster === undefined && bounds.scale >= SUMMARY_FACTOR && typeof store.summary === 'function') {
      if (!store.summaryLoaded(dimensionId, layerY, at.cx, at.cz)) {
        if (readsSpent()) await yieldTick();
        readsThisTick++;
      }
      raster = store.summary(dimensionId, layerY, at.cx, at.cz);
    }
    const needsRead = raster === undefined && key !== undefined;
    if ((chunksThisTick >= chunksPerTick() && workSpent()) || (needsRead && readsSpent())) await yieldTick();
    if (needsRead) {
      readsThisTick++;
      try {
        const text = world.getDynamicProperty(key);
        raster = typeof text === 'string' ? decode(text) : undefined;
        if (raster) { coldCache?.set(key, raster); store.noteSummary?.(dimensionId, layerY, at.cx, at.cz, raster); }
      } catch { readFailures++; }
    }
    // A chunk still being sampled is a coarse fill of 4 x 4 blocks, which the 3D view would stand up as towers: it is drawn as the
    // minimap draws it, smoothed between its samples or flat at its first one (view.js flattened), so land the player walked past shows.
    if (raster === undefined && preview) raster = flattened(preview, layerY);
    if (raster?.colors?.length === CHUNK * CHUNK && raster?.heights?.length === CHUNK * CHUNK) {
      let hasCell = false;
      // The cell of each block, inlined: this runs for every block of every chunk, so no object per block.
      const chunkX = at.cx * CHUNK - bounds.originX, chunkZ = at.cz * CHUNK - bounds.originZ, cellScale = bounds.scale;
      for (let k = 0; k < CHUNK; k++) {
        const col = Math.floor((chunkX + k) / cellScale), row = Math.floor((chunkZ + k) / cellScale);
        colOf[k] = col >= 0 && col < side ? col : -1;
        rowOf[k] = row >= 0 && row < side ? row * side : -1;
      }
      const blockHeights = raster.heights, blockColors = raster.colors, blockWalls = raster.walls, blockFine = raster.fine;
      for (let index = 0; index < CHUNK * CHUNK; index++) {
        const height = blockHeights[index], color = blockColors[index];
        if (!height || !color) continue; // Atlas treats these as unknown when fog is enabled.
        const rowStart = rowOf[index >> 4], col = colOf[index & 15];
        if (rowStart < 0 || col < 0) { if (windowed) continue; throw new Error('Explored chunk fell outside overview bounds'); }
        const i = rowStart + col;
        counts[i]++; red[i] += (color >> 8) & 15; green[i] += (color >> 4) & 15; blue[i] += color & 15; heights[i] += height;
        // One block a cell: its face under the top and its exact height go to the 3D view as they are.
        if (oneBlock) { faceCells[i] = blockWalls?.[index] ?? 0; fineCells[i] = blockFine?.[index] ?? 0; }
        hasCell = true;
      }
      if (hasCell) knownChunks++;
    }
    chunksThisTick++;
  }
  spend('assembly');
  // Convert the aggregate to the same raster representation that Atlas draws: one raster per 16 x 16 cells of the frame, in an array
  // by its place (a string key per cell was most of this band's time).
  const across = Math.ceil(side / CHUNK);
  /** @type {Array<ReturnType<typeof createRaster>|undefined>} */
  const chunks = new Array(across * across);
  for (let firstRow = 0; firstRow < side; firstRow += ASSEMBLY_ROWS_PER_TICK) {
    if (!current()) throw new Error('Overview cancelled');
    const endRow = Math.min(side, firstRow + ASSEMBLY_ROWS_PER_TICK);
    for (let row = firstRow; row < endRow; row++) for (let col = 0, i = row * side; col < side; col++, i++) {
      if (!counts[i]) continue;
      const slot = (row >> 4) * across + (col >> 4);
      let raster = chunks[slot];
      if (!raster) { raster = createRaster(); chunks[slot] = raster; }
      // A thinly known cell keeps the land's colour: the clouds stand round it.
      const packed = (Math.round(red[i] / counts[i]) << 8) | (Math.round(green[i] / counts[i]) << 4) | Math.round(blue[i] / counts[i]);
      // The aggregate stores Atlas's already encoded height code, not a Y value.
      const cellIndex = (row % CHUNK) * CHUNK + col % CHUNK;
      raster.colors[cellIndex] = packed;
      raster.heights[cellIndex] = Math.max(1, Math.min(255, Math.round(heights[i] / counts[i])));
      if (oneBlock) { raster.walls[cellIndex] = faceCells[i]; raster.fine[cellIndex] = fineCells[i]; }
    }
    if (endRow < side && workSpent()) await yieldTick();
  }
  const reducedStore = { peek: (_dimension, _layer, cx, cz) => (cx >= 0 && cz >= 0 && cx < across && cz < across ? chunks[cz * across + cx] : undefined),
    peekPreview: () => undefined, request: () => {}, revision: () => 0 };
  // The unknown cells are left clear by the terrain job: the book's map lies on a sheet of cloud
  // (RP textures/icedfox_atlas/book/vanilla/map_clouds), which shows through them, soft and seamless however the frames are stitched
  // while the map is dragged. A cell of the frame is `bounds.scale` blocks across: a block of height lifts a column
  // ANGLED_TILT / scale^RELIEF_FALLOFF cells, the relief stronger than the true scale so the land still stands up when the map zooms out.
  const options = { cols: side, rows: side, centerX: side >> 1, centerZ: side >> 1, scale: 1,
    dimensionId, layerY, store: reducedStore, fog: true, unknownGlyph: CLEAR_GLYPH, tilt: reliefTilt(bounds.scale), blockScale: bounds.scale,
    shadows: shadows !== false };
  spend('terrain');
  const job = createTerrainJob(options);
  while (!job.done) {
    if (!current()) throw new Error('Overview cancelled');
    job.step(8);
    if (!job.done && workSpent()) await yieldTick();
  }
  const rows = dressLines(options, job.lines, side, side);
  spend(phase);
  stretch();
  return { rows, text: rows.join('\n'), bounds, knownChunks, requestedChunks: addresses.length, readFailures, timing, shadows: shadows !== false };
}
