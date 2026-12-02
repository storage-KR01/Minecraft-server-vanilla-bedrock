import { pack } from './glyph.js';
// Block colour resolution for the map. Most blocks resolve through the generated colour table (the hand written extras answer
// before it for the few ids they list); the minecraft:map_color component answers for what the table does not know and, above all,
// for the biome tint.
// The table wins for plain blocks because the engine exposes the component with a zeroed colour for many of
// them, which painted the terrain black. Biome-tinted blocks (grass, every foliage kind, vines, water: any
// type whose component reports a tintMethod other than None) lead with the component's tintedColor, the base
// colour multiplied by the biome tint at the block's position, and fall back to the table entry. A tint is painted only
// when it looks like one (plausibleTint): never the untinted base colour, never near grey, never bluer than green for
// foliage and grass; in game some chunks answered grey for leaves and painted forests grey (2026-10-15).
//
// Native reads are the budget, so each question is asked as rarely as it can be answered:
//  - which types are tinted is learnt from the component once per type (first sight) and kept for the session;
//    a type that reports None, no method or no component is never read again;
//  - the tint of a tinted type is read once per chunk scan (the first column of the type) and applied to the
//    chunk's other columns of that type, in a Map the scanner owns and drops with the chunk;
//  - a read that throws caches nothing: the table colour answers and the next column tries again.
// Without a chunk cache (the world switch icedfox_atlas:tint is off) the component is never asked about a block
// the table knows.
import { blockColors } from './block-colors.js';
import { extraBlockColors } from './block-colors-extra.js';
import { BIOME_LOOKS, PLAINS_TINTS } from './biome-colors.generated.js';

export const WATER = 'minecraft:water';
/** The water's own colour where the chunk tells none: the game's default water surface colour, #44AFF5 (the water_surface_color of the
 *  vanilla biomes_client.json). */
export const WATER_COLOR = [0x44 / 255, 0xaf / 255, 0xf5 / 255];
// The water: light goes down through the water and back up from the floor, fading as e^(-depth / WATER_CLEAR_BLOCKS), so a shore shows its
// sand or gravel and deeper water its own colour; the water itself darkens with depth towards WATER_DEEPEST of its colour, fading as
// e^(-depth / WATER_DARK_BLOCKS), so the open sea is a smooth ramp of blues and its deepest parts the darkest.
// Darker and sooner since 2026-11-16 (WATER_DEEPEST 0.45 -> 0.3, WATER_DARK_BLOCKS 24 -> 12): from 10 to 30 blocks deep the water went
// from 0.81 to 0.61 of its colour, two or three of the 16 levels a channel, and a sea read as one flat blue.
export const WATER_CLEAR_BLOCKS = 3.5;
export const WATER_DARK_BLOCKS = 12;
export const WATER_DEEPEST = 0.3;
/** How much of the floor's colour shows through `depth` blocks of water, and how bright the water itself is there.
 *  @param {number} depth @returns {{floor:number, water:number}} */
export function waterLight(depth) {
    const through = Math.exp(-depth / WATER_CLEAR_BLOCKS);
    return { floor: through, water: (1 - through) * (WATER_DEEPEST + (1 - WATER_DEEPEST) * Math.exp(-depth / WATER_DARK_BLOCKS)) };
}

/** @typedef {{red:number,green:number,blue:number}} Color */
/** The tints a chunk scan has read so far, by block type: a colour, or null when the component had no usable
 *  colour. One per chunk scan, owned by the scanner, never shared and never global.
 *  @typedef {Map<string,Color|null>} ChunkTints */

/** @param {number[]} rgb @returns {Color} */
function triple(rgb) {
    return { red: rgb[0], green: rgb[1], blue: rgb[2] };
}
/** @param {{red?:number,green?:number,blue?:number,alpha?:number}|undefined} rgba @returns {Color|undefined} */
function usable(rgba) {
    if (!rgba || typeof rgba.red !== 'number' || typeof rgba.green !== 'number' || typeof rgba.blue !== 'number') return undefined;
    if (typeof rgba.alpha === 'number' && rgba.alpha <= 0) return undefined;
    if (rgba.red + rgba.green + rgba.blue <= 0) return undefined;
    return { red: rgba.red, green: rgba.green, blue: rgba.blue };
}

/** The table is static, so each type's colour object is built once and frozen.
 *  @type {Map<string,Readonly<Color>>} */
const TABLE_CACHE = new Map();
/** @param {string} typeId @returns {Color|undefined} */
export function tableColor(typeId) {
    const cached = TABLE_CACHE.get(typeId);
    if (cached) return cached;
    const entry = extraBlockColors().get(typeId) ?? blockColors().get(typeId);
    if (!entry) return undefined;
    const color = Object.freeze(triple(entry));
    TABLE_CACHE.set(typeId, color);
    return color;
}

/** One uncached read of the component's colour: the tinted colour when it has one, the base colour otherwise.
 *  @param {import('@minecraft/server').Block|undefined} block @returns {Color|undefined} */
export function componentColor(block) {
    if (!block) return undefined;
    try {
        const component = block.getComponent('minecraft:map_color');
        return usable(component?.tintedColor ?? component?.color);
    } catch {
        return undefined;
    }
}

/** Below this saturation ((max - min) / max) a colour is grey: the untinted leaf and grass textures, never a biome tint.
 *  The palest real tint, the pale garden's grass (0.47, 0.51, 0.45), is 0.12. */
const MIN_TINT_SATURATION = 0.1;
/** Whether a biome tint the component reported can be painted for this type. In game some chunks answered with a grey for
 *  leaves (images/13.webp, 2026-10-15): a missing tint, a near-grey one or, for foliage and grass, one bluer than it is
 *  green, is not a tint; water is never browner than blue. The table colour answers instead.
 *  @param {string} typeId @param {Color|undefined} color @returns {boolean} */
export function plausibleTint(typeId, color) {
    if (!color) return false;
    const max = Math.max(color.red, color.green, color.blue), min = Math.min(color.red, color.green, color.blue);
    if (max <= 0.02 || (max - min) / max < MIN_TINT_SATURATION) return false;
    if (typeId === WATER) return color.blue >= 0.6 * Math.max(color.red, color.green);
    return color.green >= color.blue;
}

/** The colour a tinted block is drawn in where its biome gives a colour of its own for the block's tint method (the game's vanilla
 *  client biomes, biome-colors.generated.js): its table colour, made with the plains tint, scaled to the biome's colour (grass, white
 *  under its tint, is the biome's colour itself). The game hands a script the map tint, which a biome without minecraft:map_tints leaves
 *  at the default green: the dappled forest draws its grass #df6827 and the map read green (2026-11-19, the user: "La tierra se sigue
 *  viendo verde en este bioma"). One biome read, only for a method some biome recolours; undefined otherwise or when it cannot be read.
 *  @param {import('@minecraft/server').Block} block @param {string} method @returns {Color|undefined} */
function seenColor(block, method) {
    const plains = /** @type {Record<string, number[]>} */ (PLAINS_TINTS)[method];
    if (!plains) return undefined;
    const table = tableColor(block.typeId);
    if (!table) return undefined;
    let biome;
    try { biome = block.dimension.getBiome(block.location)?.id; } catch { return undefined; }
    return biome === undefined ? undefined : biomeLookColor(table, biome, method);
}
/** A table colour made with the plains tint of `method`, scaled to a biome's colour for that method (seenColor without the reads; also
 *  what tools/gen-palette.mjs draws the palette's samples of the biomes from). @param {Color} table @param {string} biome
 *  @param {string} method @returns {Color|undefined} undefined where the biome gives no colour of its own */
export function biomeLookColor(table, biome, method) {
    const plains = /** @type {Record<string, number[]>} */ (PLAINS_TINTS)[method];
    const look = /** @type {Record<string, Record<string, number[]>|undefined>} */ (BIOME_LOOKS)[biome]?.[method];
    if (!plains || !look) return undefined;
    return { red: Math.min(1, table.red * look[0] / plains[0]), green: Math.min(1, table.green * look[1] / plains[1]), blue: Math.min(1, table.blue * look[2] / plains[2]) };
}

/** What one read of the component tells: whether the type is tinted and the colour at this position.
 *  @typedef {{tinted:boolean,color:Color|undefined}} Reading */
/** @type {Reading} */
const NO_COMPONENT = Object.freeze({ tinted: false, color: undefined });
/** One native read of the component, the only place the map calls it for classification and tint. Undefined when
 *  the read threw (unloaded column, no accessor): nothing may be learnt or cached from that.
 *  @param {import('@minecraft/server').Block} block @returns {Reading|undefined} */
function read(block) {
    try {
        const component = block.getComponent('minecraft:map_color');
        if (!component) return NO_COMPONENT;
        const method = component.tintMethod;
        const tinted = typeof method === 'string' && method !== 'None';
        if (!tinted) return { tinted, color: usable(component.tintedColor ?? component.color) };
        // The colour the biome is drawn in, where it gives one of its own: the game's tint here is its map tint.
        const seen = seenColor(block, method);
        if (seen) return { tinted, color: seen };
        // A tinted type the table knows is painted with its biome tint or the table colour: its base colour is the untinted
        // (grey) texture. A custom block has no table colour, so whatever the component says is better than none.
        const tint = usable(component.tintedColor);
        if (plausibleTint(block.typeId, tint)) return { tinted, color: tint };
        return { tinted, color: tableColor(block.typeId) ? undefined : usable(component.tintedColor ?? component.color) };
    } catch {
        return undefined;
    }
}

/** Per type: whether the component says its colour depends on the biome. Learnt on first sight, kept for the
 *  session. The registry bounds the size.
 *  @type {Map<string,boolean>} */
const TINTED = new Map();
/** Per type: the position-independent colour of an untinted block the table does not know (null: the component
 *  has none). Blocks the table knows never need it.
 *  @type {Map<string,Color|null>} */
const FIXED = new Map();

/** Records what a first read taught about a type. @param {string} typeId @param {Reading} reading */
function learn(typeId, reading) {
    TINTED.set(typeId, reading.tinted);
    if (!reading.tinted && !tableColor(typeId)) FIXED.set(typeId, reading.color ?? null);
}

/** Whether a type's map colour depends on the biome (its component reports a tintMethod other than None). The
 *  answer comes from the type cache; a type nobody has seen is learnt from `block` with one read when given,
 *  and counts as not tinted while it is unknown.
 *  @param {string} typeId @param {import('@minecraft/server').Block} [block] @returns {boolean} */
export function isTinted(typeId, block) {
    const known = TINTED.get(typeId);
    if (known !== undefined) return known;
    if (!block) return false;
    const reading = read(block);
    if (!reading) return false;
    learn(typeId, reading);
    return reading.tinted;
}

/** The biome tint of a block, read from the component once per chunk and type: the first column of the type
 *  reads it, the chunk's other columns of that type reuse it. A read that throws is not remembered; a read with
 *  no usable colour is, so the chunk does not ask again.
 *  @param {ChunkTints} tints @param {import('@minecraft/server').Block} block @returns {Color|undefined} */
export function chunkTint(tints, block, typeId = block.typeId) {
    const cached = tints.get(typeId);
    if (cached !== undefined) return cached ?? undefined;
    const reading = read(block);
    if (!reading) return undefined;
    tints.set(typeId, reading.color ?? null);
    return reading.color;
}

/** The colour of a block the table does not know when no tint is wanted: the component's, once per type.
 *  @param {import('@minecraft/server').Block} block @returns {Color|undefined} */
function untintedFallback(block) {
    const typeId = block.typeId, cached = FIXED.get(typeId);
    if (cached !== undefined) return cached ?? undefined;
    const reading = read(block);
    if (!reading) return undefined;
    FIXED.set(typeId, reading.color ?? null);
    return reading.color;
}

/** The caps of the giant mushrooms, seen from above (the textures' red with its white spots, and the brown). The table gives the two
 *  blocks one colour, their pores' (2026-11-20, the user's video: the red caps of a dark forest drawn flesh-coloured on the minimap,
 *  "setas rojas gigantes ... se ven amarillas"). @type {ReadonlyMap<string, Color>} */
export const MUSHROOM_CAPS = new Map(/** @type {[string, Color][]} */ ([
    ['minecraft:red_mushroom_block', Object.freeze({ red: 0.76, green: 0.2, blue: 0.19 })],
    ['minecraft:brown_mushroom_block', Object.freeze({ red: 0.584, green: 0.435, blue: 0.318 })],
]));
/** What the top of a giant mushroom's block shows, by its `huge_mushroom_bits`: 0 the pores all round, 1 to 9 the cap on top, 10 the
 *  stem's sides with the pores over and under, 14 the cap all round, 15 the stem all round. A state that cannot be read: the cap, what
 *  a mushroom shows from above. One read of the state, for these two types only.
 *  @param {import('@minecraft/server').Block} block @param {Color} cap @param {string} typeId @returns {Color|undefined} */
function mushroomTop(block, cap, typeId) {
    let bits;
    try { bits = /** @type {any} */ (block).permutation?.getState?.('huge_mushroom_bits'); } catch { bits = undefined; }
    if (bits === 15) return tableColor('minecraft:mushroom_stem') ?? cap;
    if (bits === 0 || bits === 10) return tableColor(typeId) ?? cap;
    return cap;
}

/** The colour a block paints on the map. With a chunk cache, biome-tinted types lead with the tint of the chunk
 *  and fall back to the table, and every other type leads with the table; a type is classified on first sight
 *  with one read that, for a tinted type, also serves this chunk. Without a cache nothing is classified: the
 *  table answers, and a block it does not know is resolved from the component once per type.
 *  @param {import('@minecraft/server').Block} block @param {ChunkTints} [tints] @returns {Color|undefined} */
export function blockColor(block, tints, typeId = block.typeId) {
    const cap = MUSHROOM_CAPS.get(typeId);
    if (cap !== undefined) return mushroomTop(block, cap, typeId);
    if (!tints) return tableColor(typeId) ?? untintedFallback(block);
    let tinted = TINTED.get(typeId);
    if (tinted === undefined) {
        const reading = read(block);
        if (!reading) return tableColor(typeId);
        learn(typeId, reading);
        tinted = reading.tinted;
        if (tinted) tints.set(typeId, reading.color ?? null);
    }
    if (tinted) return chunkTint(tints, block, typeId) ?? tableColor(typeId);
    return tableColor(typeId) ?? FIXED.get(typeId) ?? undefined;
}

/** Whether the resolver has a stable colour for an ordinary (not permutation-dependent) vanilla
 * type during this chunk scan. A failed native read must still be retried on the next column.
 * @param {string} type @param {ChunkTints|undefined} tints */
export function stableScanColor(type, tints) {
    return tints === undefined ? tableColor(type) !== undefined : TINTED.get(type) === false || tints.has(type);
}
/** Forgets every learnt type. The session never needs it; tests that switch a type's component do.
 *  @returns {void} */
export function resetColorCache() {
    TINTED.clear();
    FIXED.clear();
}

/** The colour of a water column (see waterLight): the water's colour (the chunk's biome tint of the surface block when it reads one,
 *  the table's water, else the game's default water) over the colour of its floor, by depth. A floor that cannot be read (or is more
 *  water) is taken as deep water.
 *  @param {import('@minecraft/server').Dimension} dimension @param {number} x @param {number} z @param {number} topY
 *  @param {import('@minecraft/server').Block} [surface] the water block itself @param {ChunkTints} [tints] the chunk's tint cache
 *  @returns {number} packed 12-bit colour */
export function waterPacked(dimension, x, z, topY, surface, tints) {
    const water = (surface ? blockColor(surface, tints) : undefined) ?? tableColor(WATER) ?? triple(WATER_COLOR);
    let bottom;
    try {
        bottom = dimension.getTopmostBlock({ x, z }, topY - 1);
    } catch {
        bottom = undefined;
    }
    const floorType = bottom?.typeId;
    const floor = bottom && floorType !== WATER && floorType !== 'minecraft:air'
        ? blockColor(bottom, tints, floorType)
        : undefined;
    return waterOver(water, floor, floor && bottom ? Math.max(1, topY - bottom.location.y) : WATER_DARK_BLOCKS);
}
/** The stored colour of water over a floor (waterPacked without the reads; also what tools/gen-palette.mjs samples the sea from): the
 *  floor through `depth` blocks of water, or the water alone where there is no floor. @param {Color} water @param {Color|undefined} floor
 *  @param {number} depth @returns {number} packed 12-bit colour */
export function waterOver(water, floor, depth) {
    const light = waterLight(depth);
    const floorWeight = floor ? light.floor : 0, waterWeight = floor ? light.water : light.water + light.floor;
    return pack((floor?.red ?? 0) * floorWeight + water.red * waterWeight,
        (floor?.green ?? 0) * floorWeight + water.green * waterWeight, (floor?.blue ?? 0) * floorWeight + water.blue * waterWeight);
}
