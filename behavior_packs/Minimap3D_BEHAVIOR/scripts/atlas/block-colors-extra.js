// Hand written map colours, 0..1 RGB, the same convention as the generated table (block-colors.js): the autumn poplar tree, pale
// oak logs, the sulfur and cinnabar stones, wool slabs, fire and a few leftovers. They are Atlas's own tuning and answer before the
// generated table (color-resolver.js tableColor): the generated table is an estimate from textures and now covers every vanilla-data
// id, these are the ids where a person's choice reads better on the map (2026-10-17; before, they only filled ids the generated table
// lacked). Lava has no entry here: it is drawn in its texture's average, from the generated table (2026-11-22).
// Built on the first call, not at import (the load spike in game, 2026-10-15).
import { blockColors } from './block-colors.js';
/** @typedef {[number, number, number]} Rgb */
/** @type {Map<string, Rgb>|undefined} */
let extra;

/** The extra colours, built on the first call and kept. @returns {Map<string, Rgb>} */
export function extraBlockColors() {
    if (extra) return extra;
    const BLOCK_COLORS = blockColors(), EXTRA_BLOCK_COLORS = extra = new Map();
    /** @param {string} id @param {Rgb} color */
    const add = (id, color) => { EXTRA_BLOCK_COLORS.set(id, color); };

    // Poplar: red, orange and yellow autumn leaves over pale wood (the red/orange forests drew as flat dark patches).
    add('minecraft:red_poplar_leaves', [0.7, 0.16, 0.12]);
    add('minecraft:orange_poplar_leaves', [0.82, 0.4, 0.09]);
    add('minecraft:yellow_poplar_leaves', [0.88, 0.74, 0.16]);
    const POPLAR_WOOD = /** @type {Rgb} */ ([0.72, 0.56, 0.38]);
    for (const part of ['planks', 'log', 'wood', 'stairs', 'slab', 'double_slab', 'fence', 'fence_gate', 'door', 'trapdoor', 'button', 'pressure_plate',
        'standing_sign', 'wall_sign', 'hanging_sign', 'shelf']) add(`minecraft:poplar_${part}`, POPLAR_WOOD);
    add('minecraft:stripped_poplar_log', POPLAR_WOOD);
    add('minecraft:stripped_poplar_wood', POPLAR_WOOD);
    add('minecraft:poplar_sapling', [0.55, 0.42, 0.14]);
    // Other wood and plants missing from the table.
    add('minecraft:pale_oak_log', [0.9961, 0.9844, 0.957]);
    add('minecraft:pale_oak_shelf', [0.9961, 0.9844, 0.957]);
    add('minecraft:stripped_oak_wood', [0.5586, 0.4648, 0.2813]);
    add('minecraft:stripped_spruce_log', [0.5039, 0.3359, 0.1914]);
    add('minecraft:acacia_button', [0.8438, 0.4961, 0.1992]);
    for (const plant of ['golden_dandelion', 'pink_petals', 'oxeye_daisy', 'red_shrub', 'shelf_mushroom']) add(`minecraft:${plant}`, [0, 0.4844, 0]);
    // Wool slabs and stairs share their wool's colour; black wool and a few coloured blocks are missing from the table.
    add('minecraft:black_wool', [0.0977, 0.0977, 0.0977]);
    add('minecraft:gray_carpet', [0.2969, 0.2969, 0.2969]);
    add('minecraft:gray_shulker_box', [0.2969, 0.2969, 0.2969]);
    add('minecraft:lime_concrete', [0.4961, 0.7969, 0.0977]);
    add('minecraft:lime_candle', [0.4961, 0.7969, 0.0977]);
    add('minecraft:purple_terracotta', [0.5977, 0.3516, 0.8008]);
    add('minecraft:black_glazed_terracotta', [0.0977, 0.0977, 0.0977]);
    add('minecraft:emerald_block', [0, 0.6523, 0.2891]);
    for (const color of ['white', 'orange', 'magenta', 'light_blue', 'yellow', 'lime', 'pink', 'gray', 'light_gray', 'cyan', 'purple', 'blue', 'brown', 'green', 'red', 'black']) {
        const wool = EXTRA_BLOCK_COLORS.get(`minecraft:${color}_wool`) ?? BLOCK_COLORS.get(`minecraft:${color}_wool`);
        if (wool) for (const part of ['slab', 'stairs', 'double_slab']) add(`minecraft:${color}_wool_${part}`, wool);
    }
    // Sulfur (yellow) and cinnabar (deep red) stones.
    const SULFUR = /** @type {Rgb} */ ([0.8945, 0.8, 0.2]), CINNABAR = /** @type {Rgb} */ ([0.62, 0.12, 0.1]);
    for (const [stone, color] of /** @type {[string, Rgb][]} */ ([['sulfur', SULFUR], ['cinnabar', CINNABAR]]))
        for (const part of ['', 'chiseled_', 'polished_', 'brick_', 'bricks'])
            for (const form of ['', '_slab', '_stairs', '_wall', '_double_slab']) {
                if (part === 'bricks') add(`minecraft:${stone}_bricks${form}`, color);
                else if (part === 'brick_') add(`minecraft:${stone}_brick${form}`, color);
                else add(`minecraft:${part}${stone}${form}`, color);
            }
    add('minecraft:sulfur_spike', SULFUR);
    add('minecraft:potent_sulfur', SULFUR);
    // Stone and metal leftovers.
    for (const id of ['cracked_deepslate_tiles', 'polished_blackstone_brick_stairs', 'polished_blackstone_button']) add(`minecraft:${id}`, [0.0977, 0.0977, 0.0977]);
    add('minecraft:cracked_nether_bricks', [0.4375, 0.0078, 0]);
    add('minecraft:crying_obsidian', [0.0977, 0.0977, 0.0977]);
    add('minecraft:infested_mossy_stone_bricks', [0.4375, 0.4375, 0.4375]);
    add('minecraft:mud_brick_double_slab', [0.5977, 0.2969, 0.2969]);
    for (const id of ['polished_tuff_slab', 'polished_tuff_stairs']) add(`minecraft:${id}`, [0.4375, 0.4375, 0.4375]);
    add('minecraft:copper_bars', [0.8438, 0.4961, 0.1992]);
    add('minecraft:oxidized_copper_chain', [0.0859, 0.4922, 0.5234]);
    add('minecraft:waxed_exposed_double_cut_copper_slab', [0.6016, 0.7, 0.55]);
    add('minecraft:waxed_oxidized_double_cut_copper_slab', [0.0859, 0.4922, 0.5234]);
    add('minecraft:waxed_oxidized_lightning_rod', [0.0859, 0.4922, 0.5234]);
    add('minecraft:lit_furnace', [0.4375, 0.4375, 0.4375]);
    add('minecraft:noteblock', [0.5586, 0.4648, 0.2813]);
    add('minecraft:straw_bed', [0.8945, 0.8, 0.3]);
    add('minecraft:respawn_anchor', [0.0977, 0.0977, 0.0977]);
    add('minecraft:lab_table', [0.4375, 0.4375, 0.4375]);
    // Light things the ray can end on.
    add('minecraft:fire', [0.95, 0.5, 0.1]);
    add('minecraft:soul_fire', [0.3, 0.75, 0.85]);
    add('minecraft:frosted_ice', [0.625, 0.625, 0.9961]);
    return EXTRA_BLOCK_COLORS;
}
