// The colours of the 3D view: a sun and a sky in linear RGB, then a grade, then the nearest colour of the map's palette (glyph.js), and
// the clouds over unexplored land. Pure: no game imports. Both are asked for once per cell of every frame (2304 a minimap frame, 82 944
// a book frame), and a frame repeats a few hundred distinct inputs: their results are cached (bounded), which is most of a frame's colour
// time.
import { valueNoise } from './noise.js';
import { nearestLinear, paletteGlyph, srgbToLinear } from './glyph.js';

/** The sun stands to the west-south-west of every column (two blocks west for one south: the step its shadows take in angled.js),
 *  SUN_ELEVATION degrees over the horizon. */
export const SUN_ELEVATION = 40;
const SUN_RADIANS = SUN_ELEVATION * Math.PI / 180;
/** The sun on a south face next to a lit top (Lambert): the face sees the sun's horizontal part, cos(elevation), along the angle from
 *  south to the sun's bearing (1 / √5 of it for the 2:1 step), where a top sees sin(elevation). */
export const SOUTH_SUN = Math.cos(SUN_RADIANS) / Math.sqrt(5) / Math.sin(SUN_RADIANS);
/** A cell next to a nearer surface (angled.js outlined) is darkened to OUTLINE_LIGHT of its graded colour. */
export const OUTLINE_LIGHT = 0.66;
/** The light of the scene: the sky fills every face (cool), the sun adds to the faces it reaches (warm); ground at sea level is
 *  BRIGHTNESS, higher ground up to HEIGHT_LIFT brighter and lower ground as much darker. */
const SKY = 0.36, SUN = 0.6, SATURATION = 1.18, EXPOSURE = 1.08, BRIGHTNESS = 1.2, HEIGHT_LIFT = 0.15;
const SKY_TINT = [0.78, 0.88, 1.12], SUN_TINT = [1.12, 1.0, 0.84];
/** The light that falls on a lit top, a lit south face and a face in the shadow, per channel. */
const LIT_TOP = SKY_TINT.map((s, c) => SKY * s + SUN * SUN_TINT[c]);
const LIT_SOUTH = SKY_TINT.map((s, c) => SKY * s + SUN * SUN_TINT[c] * SOUTH_SUN);
const SHADED = SKY_TINT.map(s => SKY * s);
/** The linear albedo of a stored level (0..15): the minimap's colours (the vanilla map table) are already bright and saturated, so they
 *  are lit as they are, a little lifted, and the grade stays mild (a stronger one turned grass neon). */
const ALBEDO = Array.from({ length: 16 }, (_, level) => 1.15 * srgbToLinear(level / 15));
const OUTLINE_LINEAR = Math.pow(OUTLINE_LIGHT, 2.2);

/** A colour cache holds at most this many inputs before it starts a new generation (a frame needs a few hundred). */
const CACHE_CAP = 1 << 14;
// Each cache is two generations: a full one becomes the previous and a new one starts, and an input found in the previous is carried
// into the current. A full cache so loses only what no frame asked for in a whole generation, where a wipe made the next frame work out
// every colour again. Plain Maps in module variables: a hit is one Map lookup, as cheap as a single cache.
/** The palette index of each colour key (colourKey). @type {Map<number, number>} */
let coloursNow = new Map();
/** @type {Map<number, number>} */
let coloursBefore = new Map();
/** The glyph of each colour key. @type {Map<number, string>} */
let glyphsNow = new Map();
/** @type {Map<number, string>} */
let glyphsBefore = new Map();
/** The glyph cache's hits and misses and the generations either cache started, for the health line and /atlas3d:diag (diag.js). */
let glyphHits = 0, glyphMisses = 0, rotations = 0;
export const colourCacheStats = () => ({ hits: glyphHits, misses: glyphMisses, rotations });
/** The chunks of clouds kept (512 bytes each): the minimap's view and the rows its 3D view reads round it are about 80 chunks. A cache of
 *  cells, at CACHE_CAP, overflowed within a frame and worked every cloud out again on the next (2026-11-15). */
const CLOUD_CHUNKS = 256;
/** The cloud of each block of a chunk, by chunk. @type {Map<number, Uint16Array>} */
const cloudChunks = new Map();
/** The chunk the last call read: the cells of a row ask the same chunk sixteen times. */
let lastCloudKey = NaN;
/** @type {Uint16Array|undefined} */
let lastCloud;

/** The palette index of a key, from the cache or worked out. @param {number} key @returns {number} */
function keyIndex(key) {
    let index = coloursNow.get(key);
    if (index !== undefined) return index;
    index = coloursBefore.get(key);
    if (index === undefined) index = colourOfKey(key);
    if (coloursNow.size >= CACHE_CAP) { coloursBefore = coloursNow; coloursNow = new Map(); rotations++; }
    coloursNow.set(key, index);
    return index;
}
/** The colour of a cell of the 3D view: a stored colour lit as a top or a south face, in the sun or in a shadow, as the palette entry
 *  that draws it. @param {number} packed the block's colour (RGB444) @param {boolean} south a south face (else a top)
 *  @param {boolean} shaded in a shadow @param {number} light occlusion and courses @param {number} blocks the height (higher ground is
 *  brighter) @param {boolean} [outline] @returns {number} the palette index (glyph.js paletteGlyph draws it, rgbOfGlyph tells its sRGB) */
export function angledColor(packed, south, shaded, light, blocks, outline = false) {
    return keyIndex(colourKey(packed, south, shaded, light, blocks, outline));
}
/** The sea level the height shade is centred on (world y), and its reach each way in RISE_STEPS steps of two blocks. */
const SEA_LEVEL = 63, RISE_STEPS = 32;
/** One number for everything a cell's colour depends on: the colour, the face, the shadow, the outline, the light in 1/64 steps and the
 *  height over the sea in steps of two blocks (`blocks` is the raster's height: world y + 64; unknown is sea level). 29 bits. Exported for
 *  the palette's tools (tools/gen-palette.mjs, tools/palette-quality.mjs), which work on the keys the renderer asks for.
 *  @param {number} packed @param {boolean} south @param {boolean} shaded @param {number} light @param {number} blocks @param {boolean} outline
 *  @returns {number} */
export function colourKey(packed, south, shaded, light, blocks, outline) {
    const tone = light >= 1.984375 ? 127 : light > 0 ? Math.round(light * 64) : 0;
    const step = Math.round((blocks - 64 - SEA_LEVEL) / 2) + RISE_STEPS;
    const rise = step >= 2 * RISE_STEPS ? 2 * RISE_STEPS : step > 0 ? step : step === step ? 0 : RISE_STEPS;
    return (packed & 0xfff) | (south ? 1 << 12 : 0) | (shaded ? 1 << 13 : 0) | (outline ? 1 << 14 : 0) | (tone << 15) | (rise << 22);
}
/** The graded linear colour of a key (colourKey), before any palette: each channel 0 and up, over 1 where the light passes white.
 *  @param {number} key @param {number[]|Float64Array} [out] @returns {number[]|Float64Array} [r, g, b] */
export function gradeKey(key, out = [0, 0, 0]) {
    const packed = key & 0xfff, south = (key & (1 << 12)) !== 0, shaded = (key & (1 << 13)) !== 0, outline = (key & (1 << 14)) !== 0;
    const tone = (key >> 15) & 127, rise = (key >> 22) & 127;
    const sun = shaded ? SHADED : south ? LIT_SOUTH : LIT_TOP;
    // Ground at sea level is BRIGHTNESS; higher ground lighter and lower ground darker, by up to HEIGHT_LIFT.
    const lift = (tone / 64) * (BRIGHTNESS + HEIGHT_LIFT * (rise - RISE_STEPS) / RISE_STEPS);
    const r = ALBEDO[(packed >> 8) & 15] * sun[0] * lift;
    const g = ALBEDO[(packed >> 4) & 15] * sun[1] * lift;
    const b = ALBEDO[packed & 15] * sun[2] * lift;
    const luma = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    // The outline darkens the graded picture (an sRGB factor, applied here by its linear equivalent).
    const grade = EXPOSURE * (outline ? OUTLINE_LINEAR : 1);
    out[0] = (luma + (r - luma) * SATURATION) * grade;
    out[1] = (luma + (g - luma) * SATURATION) * grade;
    out[2] = (luma + (b - luma) * SATURATION) * grade;
    return out;
}
/** A key's graded colour, reused. */
const GRADED = new Float64Array(3);
/** The lit colour of a key (colourKey) as its palette entry: the graded linear colour, clamped, to the nearest entry in OKLab. Worked out
 *  once a key (the caches above). @param {number} key @returns {number} the palette index */
export function colourOfKey(key) {
    gradeKey(key, GRADED);
    return nearestLinear(GRADED[0], GRADED[1], GRADED[2]);
}
/** angledColor as the glyph that draws it, cached under the same key: the 3D job's row builder asks for one a cell, and one lookup is
 *  cheaper in the game's interpreter than the colour, then the glyph. Same arguments as angledColor.
 *  @param {number} packed @param {boolean} south @param {boolean} shaded @param {number} light @param {number} blocks @param {boolean} outline
 *  @returns {string} */
export function angledGlyph(packed, south, shaded, light, blocks, outline) {
    const key = colourKey(packed, south, shaded, light, blocks, outline);
    let cell = glyphsNow.get(key);
    if (cell !== undefined) { glyphHits++; return cell; }
    glyphMisses++;
    cell = glyphsBefore.get(key) ?? paletteGlyph(keyIndex(key));
    if (glyphsNow.size >= CACHE_CAP) { glyphsBefore = glyphsNow; glyphsNow = new Map(); rotations++; }
    glyphsNow.set(key, cell);
    return cell;
}

// ---- Unexplored land: clouds as the game's own sky draws them, seen from above (2026-11-19, the user: "nubes como las de arriba"; "no
// parecen nubes ... sigue saliendo morado cuando te dije que debería ya salir blanco"). The clouds are squares of CLOUD_BLOCKS x
// CLOUD_BLOCKS blocks, each one cloud or sky (two octaves of value noise over the squares, anchored to the world), so their edges are
// straight and stepped like the game's: a white top, a grey side along its south edge (the map is seen from the south), and between
// them the pale blue sky with the clouds' shadow along its north and west edges. Snow is never these blues and greys,
// nor stepped in squares. Colours in 0..1 sRGB.
/** A cloud's square, in blocks. */
export const CLOUD_BLOCKS = 8;
/** The blocks of a square's edge drawn as its lit edge, its side or its shadow: two, one cell of the minimap at two blocks a cell. */
export const CLOUD_EDGE = 2;
export const CLOUD_TOP = Object.freeze([1.0, 1.0, 1.0]);
export const CLOUD_SIDE = Object.freeze([0.78, 0.81, 0.88]);
export const CLOUD_SKY = Object.freeze([0.62, 0.77, 0.96]);
export const CLOUD_SHADOW = Object.freeze([0.5, 0.64, 0.86]);
/** What a tile not drawn yet shows where nothing else does (minimap.js TILE_FILL): the sky under the clouds, a level bluer than the
 *  clouds' own sky, so a cell nothing covers is told from the clouds (the tests look for it). */
export const CLOUD_BACKGROUND = Object.freeze([0.62, 0.77, 1.0]);
/** The noise a square's cloud is drawn from: its size in squares, its seed and its weight; a square holds a cloud over CLOUD_COVER. */
const CLOUD_OCTAVES = Object.freeze([[4.5, 11, 0.78], [1.6, 12, 0.22]]);
export const CLOUD_COVER = 0.5;
/** Whether square (gx, gz) of the world holds a cloud. Pure: shared with tools/clouds-art.mjs, which draws the book's sheet with it.
 *  @param {number} gx @param {number} gz @param {number} [period] squares after which the noise wraps (a sheet that tiles) */
export function cloudAt(gx, gz, period) {
    let n = 0;
    for (const [size, seed, weight] of CLOUD_OCTAVES) {
        const cells = period === undefined ? undefined : Math.max(1, Math.round(period / size));
        n += weight * valueNoise(gx + 0.5, gz + 0.5, period === undefined ? size : period / /** @type {number} */ (cells), { seed, ...(cells === undefined ? {} : { period: cells }) });
    }
    return n > CLOUD_COVER;
}
/** The colour of a block of the clouds from whether its square and the squares round it hold one: the lit north edge, the top, the grey
 *  south side, the shadow in the sky on the north and west edges of a gap, the sky. @param {(dx:number, dz:number)=>boolean} cover
 *  the square at that offset holds a cloud @param {number} lx @param {number} lz the block in its square (0..CLOUD_BLOCKS - 1)
 *  @returns {readonly number[]} */
export function cloudShade(cover, lx, lz) {
    const south = lz >= CLOUD_BLOCKS - CLOUD_EDGE, north = lz < CLOUD_EDGE, west = lx < CLOUD_EDGE;
    if (cover(0, 0)) return south && !cover(0, 1) ? CLOUD_SIDE : CLOUD_TOP;
    if ((north && cover(0, -1)) || (west && cover(-1, 0)) || (north && west && cover(-1, -1))) return CLOUD_SHADOW;
    return CLOUD_SKY;
}
/** The colour of unexplored land at a world block: the clouds over it. @param {number} x @param {number} z
 *  @returns {number} packed 12-bit (sRGB levels, no grade) */
export function cloudPacked(x, z) {
    const bx = Math.floor(x), bz = Math.floor(z);
    const cx = Math.floor(bx / 16), cz = Math.floor(bz / 16);
    // A chunk's clouds never change: a 2 x 22-bit key of it (any world coordinate a map reaches).
    const key = ((cx & 0x3fffff) * 0x400000) + (cz & 0x3fffff);
    let chunk = key === lastCloudKey ? lastCloud : cloudChunks.get(key);
    if (chunk === undefined) {
        chunk = cloudChunk(cx, cz);
        if (cloudChunks.size >= CLOUD_CHUNKS) cloudChunks.clear();
        cloudChunks.set(key, chunk);
    }
    lastCloudKey = key; lastCloud = chunk;
    return chunk[(bz - cz * 16) * 16 + (bx - cx * 16)];
}
/** A colour drawn without light (the clouds, minimap.js TILE_FILL) as RGB444; the palette holds each such colour exactly
 *  (tools/gen-palette.mjs). @param {readonly number[]} rgb 0..1 sRGB @returns {number} packed 12-bit */
export const packRgb = rgb => (Math.round(rgb[0] * 15) << 8) | (Math.round(rgb[1] * 15) << 4) | Math.round(rgb[2] * 15);
/** The squares round a chunk (its own and a ring of one), whether each holds a cloud, for cloudChunk. */
const TOP_RGB = packRgb(CLOUD_TOP), SIDE_RGB = packRgb(CLOUD_SIDE), SKY_RGB = packRgb(CLOUD_SKY), SHADOW_RGB = packRgb(CLOUD_SHADOW);
const SIDE_SQUARES = 16 / CLOUD_BLOCKS + 2;
const SQUARES = new Uint8Array(SIDE_SQUARES * SIDE_SQUARES);
/** Adjacent chunks share their border samples. Only keys for a small neighbourhood are kept. */
const cloudSquares = new Map();
/** @param {number} x @param {number} z */
function sharedSquare(x, z) {
    const key = x + ',' + z;
    let v = cloudSquares.get(key);
    if (v === undefined) {
        v = cloudAt(x, z) ? 1 : 0;
        if (cloudSquares.size >= 1024) cloudSquares.clear();
        cloudSquares.set(key, v);
    }
    return v;
}
/** The clouds of the 16 x 16 blocks of a chunk: 36 squares looked at, each block shaded from its own and its neighbours'.
 *  @param {number} cx @param {number} cz @returns {Uint16Array} */
function cloudChunk(cx, cz) {
    const per = 16 / CLOUD_BLOCKS, g0 = cx * per - 1, h0 = cz * per - 1, n = SIDE_SQUARES;
    for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) SQUARES[j * n + i] = sharedSquare(g0 + i, h0 + j);
    const out = new Uint16Array(256);
    // Shade the four 8x8 squares by spans, rather than allocating a neighbour closure
    // and converting the same four palette entries separately for every block.
    for (let j = 0; j < per; j++) for (let i = 0; i < per; i++) {
        const at = (j + 1) * n + i + 1, here = SQUARES[at], north = SQUARES[at - n], west = SQUARES[at - 1], nw = SQUARES[at - n - 1];
        for (let z = 0; z < CLOUD_BLOCKS; z++) {
            const line = (j * CLOUD_BLOCKS + z) * 16 + i * CLOUD_BLOCKS;
            if (here) out.fill(z >= CLOUD_BLOCKS - CLOUD_EDGE && !SQUARES[at + n] ? SIDE_RGB : TOP_RGB, line, line + CLOUD_BLOCKS);
            else {
                const top = z < CLOUD_EDGE;
                out.fill(west || (top && (north || nw)) ? SHADOW_RGB : SKY_RGB, line, line + CLOUD_EDGE);
                out.fill(top && north ? SHADOW_RGB : SKY_RGB, line + CLOUD_EDGE, line + CLOUD_BLOCKS);
            }
        }
    }
    return out;
}
