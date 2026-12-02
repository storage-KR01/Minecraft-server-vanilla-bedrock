// Top-of-column sampling. The map paints the ground, so the plants a player walks through are skipped; water is lit by depth over
// its floor (color-resolver.js waterLight), and every block resolves through color-resolver.js: Atlas's colour table, the biome tint
// of the chunk for grass, foliage and water, and the minecraft:map_color component for blocks the table does not know.
import { heightRangeOf, surfaceLayer } from './layers.js';
import { WATER, blockColor, stableScanColor, tableColor, waterPacked } from './color-resolver.js';
// (tableColor also gives the face of natural ground without a native read: see naturalFace.)
import { pack } from './glyph.js';
// The resolver owns the colour data; scan.js re-exports it for the tests that read the colours from here.
export { WATER, WATER_COLOR, componentColor, tableColor, waterPacked } from './color-resolver.js';
export const UNKNOWN_HEIGHT = 325;
export const LAVA = 'minecraft:lava';
/** Lava, and snow over grass, paint one colour each without a component read, whatever the biome tints: the averages of their vanilla
 *  textures in the block table (block-colors.js, tools/gen-block-colors.mjs --exact). Looked up on first use and kept, not when this
 *  module loads: the table is decoded on first use. */
let lavaFace = 0, snowFace = 0;
/** @param {string} typeId @returns {number} the table's colour as stored (never 0, which is unknown) */
function tableFace(typeId) {
    const color = tableColor(typeId);
    return (color && pack(color.red, color.green, color.blue)) || 1;
}
/** @returns {number} */
export function lavaPacked() {
    return lavaFace || (lavaFace = tableFace(LAVA));
}
/** @returns {number} */
export function snowPacked() {
    return snowFace || (snowFace = tableFace(SNOW_LAYER));
}
/** Rails keep a track colour (a mid brown-grey of iron over sleepers): in a mineshaft the track is what a player follows,
 *  and the table's "no map colour" drew it as a black line (in-game screenshot, 2026-10-16). */
export const RAIL_PACKED = pack(0.42, 0.36, 0.28);
const RAILS = new Set(['minecraft:rail', 'minecraft:golden_rail', 'minecraft:detector_rail', 'minecraft:activator_rail']);
/** Transparent blocks stepped over before the column paints what it reached. */
export const SEE_THROUGH_STEPS = 2;
/** A block the vanilla table lists without a map colour (its 0,0,0 group: glass, panes, torches, buttons, bars).
 *  @param {string} typeId */
function seeThrough(typeId) {
    const color = tableColor(typeId);
    return color !== undefined && color.red === 0 && color.green === 0 && color.blue === 0;
}
// The ray goes through the plants a player walks through, so the map shows the ground they grow on (the grasses, ferns, small
// flowers, bushes, petals and litter, saplings and the water plants of the vanilla game). It may never include `minecraft:air` or
// `minecraft:cave_air`: the engine cannot resolve them as BlockFilters and one unresolvable id makes every raycast throw `BlockFilter could not resolve` (native log,
// 18 September 2026), which painted the whole map as unknown; the safety net below (filterRejected) answers an id this engine lacks.
// Plant ids without the namespace, in alphabetical order: the one place the walk-through plants are listed. Leaf litter is not here: it is a
// ground cover (GROUND_COVERS), and the map paints it brown instead of the grass under it (2026-11-16).
const WALK_THROUGH_PLANTS = [
    'acacia_sapling', 'allium', 'azure_bluet', 'birch_sapling', 'blue_orchid', 'bush', 'cherry_sapling', 'cornflower',
    'dandelion', 'dark_oak_sapling', 'deadbush', 'fern', 'firefly_bush', 'glow_lichen', 'jungle_sapling', 'kelp', 'large_fern',
    'lily_of_the_valley', 'oak_sapling', 'orange_tulip', 'oxeye_daisy', 'pink_petals', 'pink_tulip', 'poppy', 'red_tulip',
    'seagrass', 'short_dry_grass', 'short_grass', 'spruce_sapling', 'tall_dry_grass', 'tall_grass', 'vine', 'white_tulip',
    'wildflowers',
];
export const EXCLUDE = new Set(WALK_THROUGH_PLANTS.map(name => `minecraft:${name}`));
/** The raycast form of EXCLUDE: getBlockFromRay wants a list. */
export const EXCLUDE_TYPES = [...EXCLUDE];
/** Leaves (the legacy `leaves` and `leaves2` included): a crown of a tree, drawn as a canopy. */
const LEAVES = /(?:_leaves|:leaves2?)$/;
/** The leaves and logs a cave tree or a canopy is made of. */
const TREE_BLOCK = /(?:_leaves|:leaves2?|_log|:log2?)$/;
/** The column ray: from the build limit straight down, stopping on liquids, skipping only the listed plants. `includePassableBlocks`
 *  must NOT be set to false: water is passable and the ray would fall through
 *  the ocean onto the floor, painting water as sand. */
export const RAY_ORIGIN_Y = 319;
/** A topmost block within this many blocks of the build limit is a roof (the Nether's bedrock ceiling), not a surface. */
const ROOF_BLOCKS = 6;
export const RAY_MAX_DISTANCE = 400;
const RAY_DIRECTION = { x: 0, y: -1, z: 0 };
const SNOW_LAYER = 'minecraft:snow_layer';
const GRASS = 'minecraft:grass_block';
/** Thin carpets that cover the ground and are the colour it shows: painted at the height of the block under them, like a snow layer. */
const GROUND_COVERS = new Set(['minecraft:leaf_litter']);
// Safety net: if this engine rejects the filter list, the rejected filter is
// remembered and the ray's last resort (groundHit after PLANT_HOPS plants) goes without it. A filter that the
// engine cannot resolve must never blank the whole map again.
let filterRejected = false;
/** The 16-block grid the cave layer used to sit on (the ray started at the next line at or above the feet). Cave bands are
 *  never a multiple of it, so a chunk cached under the old semantics (a rock slice) can never be read as a band's chunk. */
const LINE = 16;
/** Cave bands sit on a grid of this many blocks (y = 1 mod 4, which is never a multiple of 16 either, so a chunk cached by an older
 *  version under a 16-block line is never read as a band's chunk). Every band change is an empty cache key, so fewer changes means
 *  fewer blank refills: a fresh band is the grid line at or above the head, which a short climb or descent then keeps. Old band keys
 *  are not cleaned up; they age out of the cache like every other layer of a place the player left. */
export const BAND_STEP = 4;
/** A held cave band survives while it lies between one block below the feet (a jump) and this many blocks above the head band, and
 *  is still open air at the player: walking down a slope or a stair keeps the layer, climbing up to the held band moves it only when
 *  it becomes the floor. With the grid line at most this many blocks above the head, a fresh band is always inside the hold. */
export const BAND_HOLD = 3;
/** While a new band's chunks are still being scanned, the minimap draws the bands it left within this many blocks (nearest
 *  first) instead of clouds. A band farther away is a different place. */
export const BAND_FALLBACK_BLOCKS = 8;
/** What a wall column paints when its block has no colour at all: darker than deepslate and cold. */
export const WALL_PACKED = (3 << 8) | (3 << 4) | 4;
/** A wall is painted in its own block's colour times this factor, so the passage's floor stands out against its walls and the material
 *  stays recognisable. With the palette's nearest-level rounding (glyph.js level) 0.55 keeps stone (0.4375) and deepslate (0.36) on
 *  different levels, and netherrack, soul sand, stone and deepslate four different walls. */
export const WALL_DARKEN = 0.55;
/** Upward rays spent following a chain of leaves and logs over the head. */
const CANOPY_HOPS = 8;
/** A native read that failed only because the place is not loaded, or is outside the world: no fault, it is tried again later.
 *  @param {unknown} error the error, or its text */
export const isUnloadedError = error => /LocationInUnloadedChunkError|LocationOutOfWorldBoundariesError/.test(String(error));

/** The Y the column rays start from. Outside, the ray starts at the world top
 *  so the whole visible area samples its true surface. Underground (and in
 *  roofed dimensions like the Nether, whose bedrock ceiling is the topmost
 *  block) the layer is the player's head band, feet + 1 (caveBand): the Y of the air pocket the player stands in, which the
 *  sampler reads per column to tell open air from wall.
 *  getTopmostBlock *begins its search* at the given height and walks
 *  down, so the surface test must call it without a minHeight (its default is
 *  the build limit); passing the dimension floor read the bedrock as the top
 *  and kept every cave player in surface mode (native diag, 23:33, origin=318
 *  under an ocean).
 *  @param {import('@minecraft/server').Dimension} dimension @param {{location:import('@minecraft/server').Vector3}} player the player, or its
 *  per-tick snapshot (only the location is read) @param {number} [previousOrigin] @returns {number} */
export function scanOrigin(dimension, player, previousOrigin) {
    // A player outside the world's height range (a spectator under the bedrock floor, 2026-11-14: feet at -66, band -65) would read
    // every column outside the world: 574 failed rays and a minimap of clouds. The band is kept inside the world.
    const { min, max } = heightRangeOf(dimension);
    return Math.max(min + 1, Math.min(max - 2, originOf(dimension, player, previousOrigin)));
}
/** scanOrigin before it is kept inside the world. @param {import('@minecraft/server').Dimension} dimension
 *  @param {{location:import('@minecraft/server').Vector3}} player @param {number} [previousOrigin] @returns {number} */
function originOf(dimension, player, previousOrigin) {
    const { max } = heightRangeOf(dimension);
    const location = player.location;
    const x = Math.floor(location.x);
    const z = Math.floor(location.z);
    const feet = Math.floor(location.y);
    let top;
    try {
        top = dimension.getTopmostBlock({ x, z });
    } catch {
        top = undefined;
    }
    // One unloaded lookup must not abandon a valid surface/cave cache.
    if (top === undefined && previousOrigin !== undefined && Number.isFinite(previousOrigin)) return previousOrigin;
    // Leaves above the player are a canopy, not a cave roof. Still probe for an
    // actual solid roof beneath that canopy, so a tree above a cave is not enough.
    const canopy = top && LEAVES.test(top.typeId);
    let naturalHeadroom = false;
    if (canopy && top) {
        try {
            if (typeof dimension.getBlockFromRay === 'function') {
                // Solid blocks only: hanging vines and lichen are not a roof. The
                // first solid block over the head is the obstruction. When it is
                // leaves or a log, follow the chain upward (a few hops, each
                // starting just above the previous hit): the canopy is real only
                // when the chain reaches the topmost block or the open sky. A cave
                // tree under a stone roof ends in stone and stays a cave.
                let from = feet + 1;
                for (let hop = 0; hop < CANOPY_HOPS; hop++) {
                    const hit = dimension.getBlockFromRay({x: x + 0.5, y: from, z: z + 0.5},
                        {x: 0, y: 1, z: 0}, {maxDistance: Math.min(128, Math.max(1, top.location.y - from + 1)),
                            includePassableBlocks: false, includeLiquidBlocks: true});
                    if (!hit?.block) break;
                    const blockY = hit.block.location.y;
                    if (!TREE_BLOCK.test(hit.block.typeId)) {
                        // The real roof: leaves and logs below it are a cave tree.
                        naturalHeadroom = false;
                        break;
                    }
                    naturalHeadroom = true;
                    if (blockY >= top.location.y) break;
                    from = blockY + 1;
                }
            } else {
                for (let dy = 1; dy <= 16; dy++) {
                    const above = dimension.getBlock({x, y: feet + dy, z});
                    if (above === undefined) break;
                    if (isAirBlock(above)) continue;
                    naturalHeadroom = TREE_BLOCK.test(above.typeId);
                    break;
                }
            }
        } catch {
            if (previousOrigin !== undefined && Number.isFinite(previousOrigin)) return previousOrigin;
        }
    }
    // A topmost block at the build limit is a roof, not the surface: the
    // Nether's bedrock ceiling always uses the player's layer.
    const roofed = top !== undefined && top.location.y >= max - ROOF_BLOCKS;
    // Six blocks of headroom: walking under a tree is not a cave. The open-air
    // fallback applies only when the column was read and the player is
    // at/above its surface. An unreadable column keeps the player layer: a
    // transient failure must never paint (and cache) the ocean over a cave.
    if (!roofed && top !== undefined && (location.y >= top.location.y - 6 || naturalHeadroom)) return max - 2;
    // A cave, a canopy over a cave, or a roofed dimension (the Nether): the head band. The Nether takes the same rule: its
    // caverns are open pockets under a bedrock roof, and the old line clamped under that roof painted the roof's underside.
    return caveBand(dimension, x, z, feet, previousOrigin, max);
}
const AIR_TYPES = new Set(['minecraft:air', 'minecraft:cave_air', 'minecraft:void_air']);
/** @param {{typeId:string, isAir?:boolean}} block @returns {boolean} whether the block is air of any kind */
function isAirBlock(block) { return block.isAir === true || AIR_TYPES.has(block.typeId); }
/** @param {import('@minecraft/server').Block} block @returns {boolean} whether a ray can start inside it: air of any kind or a liquid */
function bandOpen(block) {
    return isAirBlock(block) || block.isLiquid === true || block.typeId === WATER || block.typeId === LAVA;
}
/** The layer of a player in a cave: the grid line (BAND_STEP) at or above the head, feet + 1, when the air there is open at the
 *  player's column; otherwise the head itself, or the feet block when the head would sit on the old 16-block grid (a low ceiling).
 *  Hysteresis: the band held from before is kept while it lies between one block below the feet and BAND_HOLD above the head and the block there,
 *  in the player's own column, is still open (an unreadable block keeps it too: a transient failure must never move the
 *  layer and repaint the cave). Stepping down keeps the band, a climb that ends with the band under the feet or a low ceiling moves it.
 *  @param {import('@minecraft/server').Dimension} dimension @param {number} x @param {number} z @param {number} feet
 *  @param {number|undefined} previous @param {number} max @returns {number} */
function caveBand(dimension, x, z, feet, previous, max) {
    const head = feet + 1;
    if (previous !== undefined && Number.isFinite(previous) && previous < max - 2 && previous >= feet - 1 && previous - head <= BAND_HOLD) {
        try {
            const block = dimension.getBlock({ x, y: previous, z });
            if (block === undefined || bandOpen(block)) return previous;
        } catch {
            return previous;
        }
    }
    const grid = head + ((((1 - head) % BAND_STEP) + BAND_STEP) % BAND_STEP);
    if (grid !== head && grid < max - 2) {
        try {
            // The grid line must be air at the player, or the whole view would be the wall of a low ceiling.
            const block = dimension.getBlock({ x, y: grid, z });
            if (block !== undefined && bandOpen(block)) return grid;
        } catch {
            // Unreadable: the head band below answers.
        }
    }
    return head % LINE === 0 ? feet : head;
}
/** The colour a wall paints: the solid block's own colour (the table first, then the map_color component, with the chunk's biome tint
 *  for a tinted type: the same resolver a floor uses), darkened by WALL_DARKEN and packed with the glyph headroom. No extra native
 *  read happens here beyond what the resolver does for an unknown type. A block with no colour at all paints the placeholder.
 *  @param {import('@minecraft/server').Block} block @param {import('./color-resolver.js').ChunkTints} [tints] @returns {number} */
export function wallPacked(block, tints) {
    let color;
    try {
        color = blockColor(block, tints);
    } catch {
        color = undefined;
    }
    if (!color) return WALL_PACKED;
    return pack(color.red * WALL_DARKEN, color.green * WALL_DARKEN, color.blue * WALL_DARKEN);
}
/** The budget is counted in "ticks of native work": the scanner starts a tick at 1 and sets `cost` to what one native read costs in
 *  a ray (1 / RAY_MODE_COLUMNS), so a tick holds 40 ray reads. A hand-made budget
 *  without a cost counts whole reads.
 *  @typedef {{remaining:number,cost?:number,unavailable?:boolean,exhausted?:boolean,error?:unknown}} RayBudget */
/** Floating point slack of the fractional budget: 40 reads of 1/40 must fit exactly. */
const EPSILON = 1e-9;
/** What the getBlock at a cave band costs against a ray, in the budget. Measured in game (Nether and caves, 2026-10-16): a band
 *  getBlock took 4-8 us and the ray under it 31-86 us, which is 0.1 to 0.2 of a ray; the budget used to charge the read a whole
 *  ray, so a cave tick sampled about 20 columns instead of 40-120. The top of the range is the safe side. */
export const BAND_READ_COST = 0.2;
/** @param {RayBudget|undefined} budget @param {number} [weight] the read's cost as a fraction of the budget's cost per read @returns {boolean} */
function takeRay(budget, weight = 1) {
    if (!budget) return true;
    const cost = (budget.cost ?? 1) * weight;
    if (budget.remaining < cost - EPSILON) { budget.exhausted = true; return false; }
    budget.remaining -= cost;
    return true;
}
/** How many plants on top of each other groundHit hops before the engine's own filter answers (a tall vine, a stack of grass). */
export const PLANT_HOPS = 4;
/** The plants that grow only in water: their block holds the water, which the ray takes (groundHit stops there). */
const WATER_PLANTS = new Set(['minecraft:kelp', 'minecraft:seagrass']);
/** The plants hopped (groundHit) and the rays cast again under one, for the minimap's line. */
let plantHops = 0;
export const plantHopCount = () => plantHops;
/** The column rays cast and the floors read under water (one getTopmostBlock each), for /atlas3d:diag (diag.js). */
let rays = 0, waterFloors = 0;
export const scanReadCounts = () => ({ rays, waterFloors });
/** One ray down from (x, y, z), with the engine's filter of the plants (EXCLUDE_TYPES) or without it.
 *  @param {any} dimension @param {number} x @param {number} y @param {number} z @param {RayBudget|undefined} budget
 *  @param {number} maxDistance @param {boolean} filtered @returns {any} */
function castRay(dimension, x, y, z, budget, maxDistance, filtered) {
    if (!takeRay(budget)) return undefined;
    rays++;
    const withFilter = filtered && !filterRejected;
    try {
        return dimension.getBlockFromRay({ x, y, z }, RAY_DIRECTION, withFilter
            ? { maxDistance, includeLiquidBlocks: true, excludeTypes: EXCLUDE_TYPES } : { maxDistance, includeLiquidBlocks: true });
    } catch (error) {
        // An id this engine lacks makes every filtered ray throw: remembered, and the ray goes without the filter from then on. A chunk
        // unload or an out-of-bounds read is not a filter failure.
        if (withFilter && /BlockFilter.*resolv/i.test(String(error))) {
            filterRejected = true;
            return castRay(dimension, x, y, z, budget, maxDistance, false);
        }
        if (budget) { budget.unavailable = true; budget.error = error; }
        return undefined;
    }
}
/**
 * The block the map shows in a column: the first one under `originY` the ray stops on, with the plants a player walks through (EXCLUDE)
 * seen through. The ray goes without a filter and a plant it stops on is hopped: the block under it is read, and under air the ray goes on
 * from there. The engine resolves a filter's ids on every call, and with the 34 plants it cost three to five times the ray itself (the lab,
 * 2026-11-19: 88 to 105 us a ray with it, 20 to 31 without, 7 a getBlock): the scan of a cave or of the land was mostly that. The blocks
 * that stop it are the filtered ray's, so its answer is the same; past PLANT_HOPS plants on top of each other the filtered ray answers.
 * @param {import('@minecraft/server').Dimension} dimension @param {number} x @param {number} z @param {number} [originY] @param {RayBudget} [budget]
 * @param {number} [maxDistance] how far down the ray reaches (the diagnostics' short ray measures whether cost follows it)
 * @returns {import('@minecraft/server').BlockRaycastHit|undefined}
 */
export function groundHit(dimension, x, z, originY = RAY_ORIGIN_Y, budget, maxDistance = RAY_MAX_DISTANCE) {
    return findGround(dimension, x, z, originY, budget, maxDistance)?.hit;
}
/** Keep the type already read to skip plants. The sampler needs it to colour the same block;
 * the diagnostic entry point above returns the original ray hit.
 * @param {import('@minecraft/server').Dimension} dimension @param {number} x @param {number} z @param {number} originY
 * @param {RayBudget|undefined} budget @param {number} [maxDistance] */
function findGround(dimension, x, z, originY, budget, maxDistance = RAY_MAX_DISTANCE) {
    let hit = castRay(dimension, x, originY, z, budget, maxDistance, false);
    for (let hops = 0; hit !== undefined; hops++) {
        const block = hit.block;
        const type = block?.typeId;
        // A plant in water (kelp, seagrass, anything waterlogged) is where the filtered ray stops too: it takes liquids, and the plant's
        // block holds the water (the lab, 2026-11-19: kelp at the sea's top, the filtered ray's answer the kelp).
        if (block === undefined || !EXCLUDE.has(type) || WATER_PLANTS.has(type) || block.isWaterlogged === true) return { hit, type, block };
        if (hops >= PLANT_HOPS) {
            hit = castRay(dimension, x, originY, z, budget, maxDistance, true);
            const picked = hit?.block;
            return hit && { hit, type: picked?.typeId, block: picked };
        }
        plantHops++;
        const { x: bx, y: by, z: bz } = block.location;
        if (originY - by + 1 > maxDistance) return undefined;
        if (!takeRay(budget, BLOCK_READ_COST)) return undefined;
        let below;
        try {
            below = dimension.getBlock({ x: bx, y: by - 1, z: bz });
        } catch (error) {
            if (budget) { budget.unavailable = true; budget.error = error; }
            return undefined;
        }
        if (below === undefined) {
            if (budget) { budget.unavailable = true; budget.error = 'LocationInUnloadedChunkError: no block under a plant'; }
            return undefined;
        }
        // Ground, water or another plant under it is the next stop; under air the ray goes on from the middle of that block.
        hit = isAirBlock(below) ? castRay(dimension, x, by - 0.5, z, budget, maxDistance - (originY - by + 0.5), false) : { block: below };
    }
    return undefined;
}
/** The ray starts from the top only on the surface: cave layers and roofed dimensions start inside the world. The surface layer is
 *  worked out once a dimension object (layers.js): this runs for every column the scanner reads.
 *  @param {any} dimension @param {number} originY */
export const surfaceOrigin = (dimension, originY) => originY >= surfaceLayer(dimension);
export { surfaceLayer };
// The surface is always sampled by the ray. getTopmostBlock is a solid-ground heightmap (it answers the sea floor under water, the
// log under leaves and the stone of a peak, and skips plants), so it cannot say which block a map pixel shows. It is used only where
// its answer is the one wanted: the surface/cave decision of scanOrigin and the floor under the water the ray already found (waterPacked).
/** @typedef {{height:number, packed:number, wall?:number, canopy?:boolean, water?:boolean}} Sample the map pixel: the height
 *  code source and the 12-bit packed colour this column paints; `wall` (Minimap 3D & Compass) is the packed colour of the block under the top, the
 *  face the 3D view shows under it, when it was read. */
/** What reading the block under a top (the wall of the 3D view) costs against a ray: a getBlock-like read, priced like the band read. */
export const WALL_READ_COST = BAND_READ_COST;
/** The face of natural ground is known without a read: grass, mycelium, podzol, paths and farmland stand on dirt, and the rest of
 *  the natural tops (stone, sand, gravel, ores, snow, ice, leaves, logs...) show their own block or a colour the view derives from it.
 *  Only a top that is none of these (a build: planks, bricks, stairs, slabs, wool, roofs) pays for reading the block under it, so the
 *  surface scan keeps its 40 columns a tick on natural land. Face type by top type; '' = no face to read (the view derives it). */
const NATURAL_FACES = new Map([
    ['minecraft:grass_block', 'minecraft:dirt'], ['minecraft:mycelium', 'minecraft:dirt'], ['minecraft:podzol', 'minecraft:dirt'],
    ['minecraft:grass_path', 'minecraft:dirt'], ['minecraft:dirt_path', 'minecraft:dirt'], ['minecraft:farmland', 'minecraft:dirt'],
    ['minecraft:snow', 'minecraft:stone'], ['minecraft:powder_snow', 'minecraft:stone'], ['minecraft:leaf_litter', 'minecraft:dirt'],
]);
/** The answers of naturalTop, by type: the scan asks it for every column, the regular expressions run once a type. @type {Map<string, boolean>} */
const NATURAL_CACHE = new Map();
/** @param {string} typeId @returns {boolean} whether a top of this type is natural ground (its face needs no read) */
export function naturalTop(typeId) {
    const cached = NATURAL_CACHE.get(typeId);
    if (cached !== undefined) return cached;
    const name = typeId.startsWith('minecraft:') ? typeId.slice(10) : '';
    const natural = NATURAL_FACES.has(typeId) || (name !== ''
        && /(^|_)(stone|dirt|sand|sandstone|gravel|clay|ore|deepslate|tuff|granite|diorite|andesite|calcite|basalt|blackstone|netherrack|nylium|soul_soil|soul_sand|end_stone|terracotta|ice|snow|leaves|log|wood|stem|hyphae|mud|moss_block|dripstone_block|obsidian|bedrock|magma|glowstone|amethyst_block|coal_block|mushroom_block|sculk|cactus|pumpkin|melon|hay_block|bamboo|kelp|coral|sponge|vine)$/.test(name)
        && !/(bricks?|planks|stairs|slab|wall|fence|polished|smooth|cut_|chiseled|tiles?)/.test(name));
    if (NATURAL_CACHE.size < 1024) NATURAL_CACHE.set(typeId, natural);
    return natural;
}
/** The colour of the face under a natural top, read from the table (no native read); 0 when the view derives it from the top.
 *  @param {string} typeId @returns {number} */
function naturalFace(typeId) {
    const face = NATURAL_FACES.get(typeId);
    if (!face) return 0;
    return packedFace(tableColor(face));
}
/** A colour as a palette cell that is never 0 (0 is "not read" for a face and "unknown" for a top): black packs as the darkest cell.
 *  @param {{red:number, green:number, blue:number}|undefined} color @returns {number} 0 for no colour */
function packedFace(color) {
    if (!color) return 0;
    // The resolver hands out one object a colour (the table's, a chunk's tint): its packing is worked out once, not three palette levels
    // for every column.
    let packed = PACKED.get(color);
    if (packed === undefined) { packed = pack(color.red, color.green, color.blue) || 1; PACKED.set(color, packed); }
    return packed;
}
/** Each colour object's packing (packedFace). @type {WeakMap<object, number>} */
const PACKED = new WeakMap();
/** The packed colour of the block under a surface top, the face the 3D view draws under it: dirt under grass, stone under snow, the
 *  bricks under a roof. Air, liquids and blocks the map sees through give 0 (the view then derives the face from the top), and so does a
 *  budget that cannot pay the read: a wall is never worth a column. One read, charged WALL_READ_COST.
 *  @param {import('@minecraft/server').Block} top @param {RayBudget|undefined} budget @param {import('./color-resolver.js').ChunkTints} [tints]
 *  @returns {number} */
export function wallUnder(top, budget, tints) {
    if (budget && budget.remaining < WALL_READ_COST * (budget.cost ?? 1) - EPSILON) return 0;
    takeRay(budget, WALL_READ_COST);
    let below;
    try { below = top.below(); } catch { return 0; }
    if (!below) return 0;
    // bandOpen and seeThrough, with the block's type read once.
    const type = below.typeId;
    if (below.isAir === true || AIR_TYPES.has(type) || below.isLiquid === true || type === WATER || type === LAVA || seeThrough(type)) return 0;
    let color;
    try { color = blockColor(below, tints, type); } catch { color = undefined; }
    return packedFace(color);
}
/** What a getTopmostBlock costs against a ray, and a getBlock: measured in the game's engine (the lab's native bench and the topmost
 *  probe, 2026-11-17), a ray 93-102 us a call, getTopmostBlock 6-12 and getBlock under 4. The ray was mostly its filter: without it a
 *  ray costs 11 to 31 us (the lab, 2026-11-19, groundHit), which made the surface's shortcuts through getTopmostBlock (fastTop, skyTop,
 *  the sea's surface) slower than the ray they saved, and they went. The same lab run measured getTopmostBlock at 3 to 6.5 us: against
 *  the surface ray (31 us) still 0.1 to 0.21, and against the 39.1 us a unit of the scanner's budget stands for (RAY_MODE_COLUMNS) 0.08
 *  to 0.17. The floor under water (waterPacked) is charged this. */
export const TOPMOST_COST = 0.12;
export const BLOCK_READ_COST = 0.04;
// These natural vanilla tops are opaque, are not overlays, and have no map-colour permutation.
// Everything else follows the full sampler (including mushrooms, snow layers, builds and liquids).
const OPAQUE_TERRAIN = new Set(['grass_block','dirt','stone','sand','gravel','clay','coarse_dirt','podzol',
    'mycelium','deepslate','andesite','diorite','granite','sandstone','red_sand','red_sandstone','snow',
    'powder_snow','netherrack','end_stone','mud','moss_block','tuff','calcite',
    'oak_leaves','birch_leaves','spruce_leaves','jungle_leaves','dark_oak_leaves','acacia_leaves',
    'mangrove_leaves','cherry_leaves','pale_oak_leaves','azalea_leaves','azalea_leaves_flowered'].map(id => 'minecraft:' + id));
/** @typedef {{packed:number,wall:number,canopy:boolean}} Material */
/** @param {import('@minecraft/server').Dimension} dimension @param {number} x @param {number} z @param {number} [originY] @param {RayBudget} [budget]
 *  @param {import('./color-resolver.js').ChunkTints} [tints] the chunk scan's tint cache, owned by the scanner: biome tints are read
 *  once per chunk and type. Without one the table paints and tinted blocks are not read at all.
 *  @param {boolean} [surface] same dimension and origin for a whole batch of columns
 *  @param {Map<string,Material>} [materials] private to this chunk scan, layer and tint setting
 *  @returns {Sample|undefined} */
export function sampleColumn(dimension, x, z, originY = RAY_ORIGIN_Y, budget, tints, surface = surfaceOrigin(dimension, originY), materials) {
    if (!surface && typeof dimension.getBlock === 'function') {
        // A cave layer: the block at the band decides between a wall and a column to cast down. The band read is charged
        // BAND_READ_COST of a ray and the ray a whole one, and an open column is taken or left whole (a wall costs only its read),
        // so a column the tick cannot finish costs nothing and is retried.
        if (budget && budget.remaining < (1 + BAND_READ_COST) * (budget.cost ?? 1) - EPSILON) { budget.exhausted = true; return undefined; }
        takeRay(budget, BAND_READ_COST);
        let band;
        try {
            band = dimension.getBlock({ x, y: originY, z });
        } catch (error) {
            if (budget) { budget.unavailable = true; budget.error = error; }
            return undefined;
        }
        // No block there: its chunk is not loaded after all. The column is retried (as for an unloaded chunk), not saved as unknown.
        if (band === undefined) {
            if (budget) { budget.unavailable = true; budget.error = 'LocationInUnloadedChunkError: no block at the band'; }
            return undefined;
        }
        if (!bandOpen(band)) return { height: originY, packed: wallPacked(band, tints) };
    }
    // The block the ray stops on, the plants seen through (groundHit).
    const ground = findGround(dimension, x, z, originY, budget);
    let block = ground?.block;
    if (!block) return undefined;
    // Each property of a block is a read across into the engine: its type is read once per block and kept (it was read up to six
    // times a column, 2026-11-16), and so are its air flag and its height.
    let typeId = ground.type;
    if (materials !== undefined) {
        let mat = materials.get(typeId);
        if (!mat && OPAQUE_TERRAIN.has(typeId) && !seeThrough(typeId) && naturalTop(typeId)) {
            mat = { packed: packedFace(blockColor(block, tints, typeId)) || 1,
                wall: surface ? naturalFace(typeId) : 0, canopy: surface && LEAVES.test(typeId) };
            if (stableScanColor(typeId, tints)) materials.set(typeId, mat);
        }
        if (mat) return { height: Math.floor(block.y ?? block.location.y), packed: mat.packed, wall: mat.wall, canopy: mat.canopy };
    }
    if (RAILS.has(typeId)) return { height: Math.floor(block.location.y), packed: RAIL_PACKED };
    // A block without a map colour (the table's 0,0,0 group: glass, panes, torches, buttons, bars) painted a near-black spot.
    // A vanilla map draws what is under it, so step down; each step is a native read charged like the snow layer's.
    let transparent = seeThrough(typeId);
    for (let steps = 0; steps < SEE_THROUGH_STEPS && transparent; steps++) {
        if (!takeRay(budget)) return undefined;
        let below;
        try { below = block.below(); } catch { below = undefined; }
        if (!below) break;
        block = below;
        typeId = block.typeId;
        transparent = seeThrough(typeId);
    }
    let air = block.isAir === true || AIR_TYPES.has(typeId);
    if (air || transparent) {
        // A glass roof over a room, or a stack of panes: the ground lies further down, where one more ray from here finds it (the
        // room's floor). Without it the column was saved as unknown and never scanned again.
        // From inside the air, or from inside the block under the last pane (a ray may report the block it starts in).
        const deeper = findGround(dimension, x, z, block.location.y + (air ? 0.5 : -0.5), budget);
        if (!deeper?.block) return undefined;
        block = deeper.block;
        typeId = deeper.type;
        air = block.isAir === true || AIR_TYPES.has(typeId);
    }
    let height = Math.floor(block.location.y);
    if (typeId === SNOW_LAYER) {
        height -= 1;
        // The block under the snow is a native read like the ray: it draws from the same budget. Without budget the
        // column is left unpainted (the scanner retries it next tick) instead of guessing the ground.
        if (!takeRay(budget)) return undefined;
        try {
            const below = block.below();
            const belowType = below?.typeId;
            if (belowType === GRASS) return { height, packed: snowPacked() };
            if (below) { block = below; typeId = /** @type {string} */ (belowType); air = below.isAir === true || AIR_TYPES.has(typeId); }
        } catch {
            // An unloaded column keeps the snow layer itself.
        }
    }
    if (air) return undefined;
    if (GROUND_COVERS.has(typeId)) height -= 1;
    // Water, lava and a missing colour are packed here, where the branch
    // knowledge lives; the scanner only stores the result.
    // The floor under the water is the second native read of a water column, one getTopmostBlock: charged TOPMOST_COST of a ray, what
    // it costs (a whole ray until 2026-11-22: a tick's budget over the sea read 20 columns, now 35).
    if (typeId === WATER) {
        if (!takeRay(budget, TOPMOST_COST)) return undefined;
        waterFloors++;
        // Marked as water (raster.js FINE_WATER): the 3D view draws one smooth surface over the colours mixed with the floor by depth.
        return { height, packed: waterPacked(dimension, x, z, height, block, tints), water: true };
    }
    if (typeId === LAVA) return { height, packed: lavaPacked() };
    // No colour at all paints the darkest cell (a grey patch read as a broken map, and 0 would read as unexplored land).
    /** @type {Sample} */
    const sample = { height, packed: packedFace(blockColor(block, tints, typeId)) || 1 };
    // The face under the top, for the 3D view, on the surface layer only (in a cave band the top is the floor and its face the rock
    // the band already shows): natural ground knows it from its type, a build reads the block under its top.
    if (surface) {
        const wall = naturalTop(typeId) ? naturalFace(typeId) : wallUnder(block, budget, tints);
        if (wall) sample.wall = wall;
        // A crown of leaves: the 3D view draws its canopy and the shade under it (raster.js FINE_CANOPY).
        if (LEAVES.test(typeId)) sample.canopy = true;
    }
    return sample;
}
