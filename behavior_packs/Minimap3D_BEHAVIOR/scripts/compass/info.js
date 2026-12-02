// The info line under the minimap: `<Biome> · HH:MM`. It is built here as a list of RawMessage parts and travels as a title of its own (compass/info-wire.js,
// sent by compass/controller.js) that atlas_info.json draws under the frame of the minimap, so the client that draws the HUD resolves the biome name
// from the lang files in the player's own language: the script cannot know it. Since 0.8.3.40 es_ES.lang names the biomes in Spanish (the book and the
// biome notices share these keys); both files keep every key, because it is not proven that the game falls back to en_US for a missing one. What each part is:
//  - the biome: the id the game reports for the player's position (`Dimension.getBiome`, stable in @minecraft/server 2.9.0). A vanilla biome is the lang key
//    `icedfox_atlas.biome.<id without namespace>` (every biome of the game has a line in en_US.lang and es_ES.lang, a test compares the lists with the biome
//    ids of @minecraft/vanilla-data); a custom biome, or a vanilla id a later game adds, is its own id made readable (`mypack:crystal_forest` is
//    `Crystal Forest`), as literal text;
//  - the time: `World.getTimeOfDay()`, a 24 hour clock where tick 0 is 06:00 (sunrise), 6000 is 12:00, 12000 is 18:00 and 18000 is 00:00; 1000 ticks are an hour,
//    the minutes are floored, and both fields are zero padded.
// The biome is the only costly read (a native call at the player's position), so it is read at most once a second for a player who stays in one 4 x 4 block cell of one
// dimension (the game stores its biomes in cells of 4 blocks, so a finer key would only ask the same question again), and at once when the player steps into another cell
// or another dimension: a player who flies at 10 blocks a second crosses 2.5 cells a second and triggers about as many reads. The time is read once a tick
// however many players ask.
// The strip the line is drawn in is as wide as the minimap (info-layout.js), so the controller hands `infoParts` the room the text has and the biome name is fitted to it
// (info-fit.js); the time is never cut. The client draws a vanilla biome's name in the player's language, which the script cannot know, so the line is fitted with the widest
// of the names the pack ships (biome-names.generated.js, from every lang file): when it fits, the line keeps the name's lang key; when it does not, the line sends the biome's
// short key (`icedfox_atlas.biome_short.<id>`), whose every language fits the narrowest strip (tools/book/biome-names.mjs). A custom biome is literal text, the
// same in every language, cut with an ellipsis where it does not fit.
// Nothing here throws: a part that cannot be read is left out of the line, and a line with nothing to say is no line.

import { SEPARATOR, fitName, fits } from './info-fit.js';
import { BIOME_SHORT_WIDEST, BIOME_WIDEST } from './biome-names.generated.js';

/** @typedef {import('@minecraft/server').RawMessage} RawMessage */
/** @typedef {import('@minecraft/server').Player} Player */
/** @typedef {import('@minecraft/server').Vector3} Vector3 */
/** @typedef {import('../atlas/style.js').HudStyle} HudStyle */
/** What the world says right now: the biome id at the player (undefined when it cannot be read) and the time of day in ticks.
 *  @typedef {{biome?:string, time?:number}} InfoReading */

/** The lang keys of the biome names are `icedfox_atlas.biome.<name>`, the name being the id without its `minecraft:`. */
export const BIOME_KEY = 'icedfox_atlas.biome.';
/** The lang keys of the short names, for the biomes whose name in some language does not fit the narrowest strip. */
export const BIOME_SHORT_KEY = 'icedfox_atlas.biome_short.';
export { SEPARATOR };
/** Ticks a biome read is reused while the player stays in one 4 x 4 block cell of one dimension: one second. */
export const BIOME_TTL = 20;
/** The side of the cells the game stores its biomes in, in blocks: the biome read is keyed by the cell the player is in. */
export const BIOME_CELL = 4;
/** The longest name of a custom biome the strip takes, in characters: a longer one is cut. */
const NAME_LIMIT = 40;
const NAMESPACE = 'minecraft:';
const DAY_TICKS = 24000;
const HOUR_TICKS = 1000;
/** The hour of tick 0 of the time of day: the game's day starts at sunrise, 06:00. */
const FIRST_HOUR = 6;

/** Every biome of the vanilla game, the ids of `MinecraftBiomeTypes` in @minecraft/vanilla-data 1.26.52 (the game of this build) without the namespace, with its name in en_US.lang
 *  (a test keeps the two equal). The client draws the name from the lang file; the script needs the English text only to count the biomes a player found by it
 *  (notice/discoveries.js): the line is fitted with BIOME_WIDEST.
 *  @type {Readonly<Record<string, string>>} */
export const BIOME_NAMES = Object.freeze({
    bamboo_jungle: 'Bamboo Jungle', bamboo_jungle_hills: 'Bamboo Jungle Hills', basalt_deltas: 'Basalt Deltas', beach: 'Beach',
    birch_forest: 'Birch Forest', birch_forest_hills: 'Birch Forest Hills', birch_forest_hills_mutated: 'Tall Birch Hills',
    birch_forest_mutated: 'Old Growth Birch Forest', cherry_grove: 'Cherry Grove', cold_beach: 'Snowy Beach', cold_ocean: 'Cold Ocean',
    cold_taiga: 'Snowy Taiga', cold_taiga_hills: 'Snowy Taiga Hills', cold_taiga_mutated: 'Snowy Taiga Mountains', crimson_forest: 'Crimson Forest',
    dappled_forest: 'Dappled Forest', deep_cold_ocean: 'Deep Cold Ocean', deep_dark: 'Deep Dark', deep_frozen_ocean: 'Deep Frozen Ocean',
    deep_lukewarm_ocean: 'Deep Lukewarm Ocean', deep_ocean: 'Deep Ocean', deep_warm_ocean: 'Deep Warm Ocean', desert: 'Desert',
    desert_hills: 'Desert Hills', desert_mutated: 'Desert Lakes', dripstone_caves: 'Dripstone Caves', extreme_hills: 'Windswept Hills',
    extreme_hills_edge: 'Windswept Hills Edge', extreme_hills_mutated: 'Windswept Gravelly Hills', extreme_hills_plus_trees: 'Windswept Forest',
    extreme_hills_plus_trees_mutated: 'Windswept Gravelly Forest', flower_forest: 'Flower Forest', forest: 'Forest', forest_hills: 'Forest Hills',
    frozen_ocean: 'Frozen Ocean', frozen_peaks: 'Frozen Peaks', frozen_river: 'Frozen River', grove: 'Grove', hell: 'Nether Wastes',
    ice_mountains: 'Snowy Mountains', ice_plains: 'Snowy Plains', ice_plains_spikes: 'Ice Spikes', jagged_peaks: 'Jagged Peaks', jungle: 'Jungle',
    jungle_edge: 'Sparse Jungle', jungle_edge_mutated: 'Sparse Jungle (Mutated)', jungle_hills: 'Jungle Hills', jungle_mutated: 'Modified Jungle',
    legacy_frozen_ocean: 'Legacy Frozen Ocean', lukewarm_ocean: 'Lukewarm Ocean', lush_caves: 'Lush Caves', mangrove_swamp: 'Mangrove Swamp',
    meadow: 'Meadow', mega_taiga: 'Old Growth Pine Taiga', mega_taiga_hills: 'Old Growth Pine Taiga Hills', mesa: 'Badlands',
    mesa_bryce: 'Eroded Badlands', mesa_plateau: 'Badlands Plateau', mesa_plateau_mutated: 'Modified Badlands Plateau',
    mesa_plateau_stone: 'Wooded Badlands Plateau', mesa_plateau_stone_mutated: 'Modified Wooded Badlands Plateau', mushroom_island: 'Mushroom Fields',
    mushroom_island_shore: 'Mushroom Fields Shore', ocean: 'Ocean', pale_garden: 'Pale Garden', plains: 'Plains',
    redwood_taiga_hills_mutated: 'Giant Spruce Taiga Hills', redwood_taiga_mutated: 'Giant Spruce Taiga', river: 'River', roofed_forest: 'Dark Forest',
    roofed_forest_mutated: 'Dark Forest Hills', savanna: 'Savanna', savanna_mutated: 'Windswept Savanna', savanna_plateau: 'Savanna Plateau',
    savanna_plateau_mutated: 'Windswept Savanna Plateau', snowy_slopes: 'Snowy Slopes', soulsand_valley: 'Soul Sand Valley', stone_beach: 'Stony Shore',
    stony_peaks: 'Stony Peaks', sulfur_caves: 'Sulfur Caves', sunflower_plains: 'Sunflower Plains', swampland: 'Swamp', swampland_mutated: 'Swamp Hills',
    taiga: 'Taiga', taiga_hills: 'Taiga Hills', taiga_mutated: 'Taiga Mountains', the_end: 'The End', warm_ocean: 'Warm Ocean',
    warped_forest: 'Warped Forest',
});
/** The ids of the vanilla biomes with their namespace. @type {readonly string[]} */
export const BIOME_IDS = Object.freeze(Object.keys(BIOME_NAMES).map(name => `${NAMESPACE}${name}`));
const VANILLA = new Set(BIOME_IDS);

/** The name of a biome that has no lang line: its id without the namespace (everything up to the last colon), the words split at underscores, dots, hyphens and
 *  blanks, each with a capital first letter, cut to NAME_LIMIT characters. A formatting code (a section sign and the character after it, or a section sign that ends
 *  the id) and any control character is dropped, so an id of a pack can never restyle the line. An id with no word in it has no name.
 *  @param {unknown} id @returns {string|undefined} */
export function readableBiome(id) {
    if (typeof id !== 'string') return undefined;
    const words = id.slice(id.lastIndexOf(':') + 1).replace(/§[\s\S]?/g, '').split(/[\u0000- \u007f_.-]+/).filter(word => word !== '');
    const name = Array.from(words.map(word => word[0].toUpperCase() + word.slice(1)).join(' ')).slice(0, NAME_LIMIT).join('').trim();
    return name === '' ? undefined : name;
}

/** The part of the line that names a biome: the lang key of a vanilla biome, the readable id of any other, nothing for an id with no word in it.
 *  @param {string} id @returns {RawMessage|undefined} */
export function biomeName(id) {
    if (VANILLA.has(id)) return { translate: `${BIOME_KEY}${id.slice(NAMESPACE.length)}` };
    const name = readableBiome(id);
    return name === undefined ? undefined : { text: name };
}
/** The English text of the name of a biome: the name of the lang file for a vanilla biome, the readable id of any other. The book counts the biomes a player
 *  found by it (notice/discoveries.js): the old and the new id of a biome share it.
 *  @param {string} id @returns {string|undefined} */
export function biomeText(id) {
    return VANILLA.has(id) ? BIOME_NAMES[id.slice(NAMESPACE.length)] : readableBiome(id);
}
/** How many biomes the game has, each name once. */
export const BIOME_TOTAL = new Set(Object.values(BIOME_NAMES)).size;

/** The time of day as the clock `HH:MM` the game shows nowhere: tick 0 is 06:00, an hour is 1000 ticks, the minutes are floored. A time outside one day wraps
 *  (24000 is 06:00 again, -1 is 05:59) and a fraction of a tick is dropped; a value that is not a finite number has no clock.
 *  @param {unknown} ticks @returns {string|undefined} */
export function clockText(ticks) {
    if (typeof ticks !== 'number' || !Number.isFinite(ticks)) return undefined;
    const time = ((Math.floor(ticks) % DAY_TICKS) + DAY_TICKS) % DAY_TICKS;
    const hours = (Math.floor(time / HOUR_TICKS) + FIRST_HOUR) % 24, minutes = Math.floor((time % HOUR_TICKS) * 3 / 50);
    return `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}`;
}

/** The part that names a biome in a strip with `room` units for the line, or undefined when not even its shortest form fits: a vanilla biome keeps its lang key
 *  where its widest name of every language fits, else its short key where the widest short name fits; a custom biome is cut with an ellipsis.
 *  @param {string} id @param {RawMessage} part biomeName(id) @param {string|undefined} clock @param {HudStyle} style @param {number} room @returns {RawMessage|undefined} */
function fittedBiome(id, part, clock, style, room) {
    if (!VANILLA.has(id)) {
        const fitted = fitName(part.text ?? '', clock, style, room);
        return fitted === undefined ? undefined : { text: fitted };
    }
    const name = id.slice(NAMESPACE.length);
    if (fits(BIOME_WIDEST[name] ?? BIOME_NAMES[name], clock, style, room)) return part;
    const short = BIOME_SHORT_WIDEST[name];
    return short !== undefined && fits(short, clock, style, room) ? { translate: `${BIOME_SHORT_KEY}${name}` } : undefined;
}

/** The parts of the info line for a reading, to join into one message: the biome and the time, each only when it is known, with the separator between.
 *  The minimap look colours it the way it colours the coordinates (white values, the label colour for the words and the dots, a formatting code and a reset around
 *  each value); the vanilla looks draw plain text on their light panel, where a white value would vanish. With nothing to say there is no line.
 *  With `room` (the units the strip has for the text, info-layout.js textRoom) the line is fitted (fittedBiome): in every language the client may draw it in, the name
 *  is whole or its short form; the time is never cut, and with no room for even the short form of the name the line is the time alone.
 *  @param {InfoReading|undefined} reading @param {HudStyle} [style] @param {number} [room] @returns {RawMessage[]|undefined} */
export function infoParts(reading, style = 'atlas', room = Infinity) {
    if (!reading) return undefined;
    const white = style === 'atlas' ? '§f' : '', back = style === 'atlas' ? '§r' : '';
    /** @type {RawMessage[][]} */
    const segments = [];
    const clock = clockText(reading.time);
    let biome = typeof reading.biome === 'string' ? biomeName(reading.biome) : undefined;
    if (biome && room !== Infinity) biome = fittedBiome(/** @type {string} */ (reading.biome), biome, clock, style, room);
    if (biome) segments.push(white === '' ? [biome] : [{ text: white }, biome, { text: back }]);
    if (clock !== undefined) segments.push([{ text: `${white}${clock}` }]);
    if (segments.length === 0) return undefined;
    return segments.flatMap((segment, index) => index === 0 ? segment : [{ text: SEPARATOR }, ...segment]);
}

/** The reader of the world for the info line. It keeps one small cache per player, so a player who leaves must be forgotten.
 *  @param {object} deps
 *  @param {Pick<typeof import('@minecraft/server').world, 'getTimeOfDay'>} deps.world
 *  @param {Pick<typeof import('@minecraft/server').system, 'currentTick'>} deps.system */
export function createInfoReader({ world, system }) {
    /** The last biome read of each player: when, in which dimension and 4 x 4 block cell, and what it said. @type {Map<string,{tick:number,dimension:string,column:string,biome:string|undefined}>} */
    const biomes = new Map();
    /** The time of the tick it was read in. */
    let clock = { tick: -1, time: /** @type {number|undefined} */ (undefined) };
    /** The clock of this tick: the world is read once a tick however many players ask. */
    function clockNow() {
        const tick = system.currentTick;
        if (clock.tick === tick) return clock;
        let time;
        try { time = world.getTimeOfDay(); } catch { /* A world not ready for a tick: no clock. */ }
        clock = { tick, time: typeof time === 'number' ? time : undefined };
        return clock;
    }
    /** @param {Player} player @param {Vector3} location @param {import('@minecraft/server').Dimension} dimension @returns {string|undefined} */
    function biomeAt(player, location, dimension) {
        const tick = system.currentTick, column = `${Math.floor(location.x / BIOME_CELL)},${Math.floor(location.z / BIOME_CELL)}`, where = dimension.id;
        const cached = biomes.get(player.id);
        if (cached && cached.dimension === where && cached.column === column && tick - cached.tick < BIOME_TTL) return cached.biome;
        /** @type {string|undefined} */
        let biome;
        try {
            const id = dimension.getBiome(location)?.id;
            biome = typeof id === 'string' && id !== '' ? id : undefined;
        } catch {
            // An unloaded chunk or a world edge: no biome until the next second or the next cell. Not a fault, so not reported.
            biome = undefined;
        }
        biomes.set(player.id, { tick, dimension: where, column, biome });
        return biome;
    }
    return {
        /** What the world says for a player at a position: the biome (read once a second for a player who stays in one 4 x 4 block cell, at once in another cell or
         *  dimension) and the time. Never throws; a part that cannot be read is undefined.
         *  @param {Player} player @param {Vector3} location @param {import('@minecraft/server').Dimension} dimension @returns {InfoReading} */
        read(player, location, dimension) {
            const { time } = clockNow();
            /** @type {string|undefined} */
            let biome;
            try {
                biome = biomeAt(player, location, dimension);
            } catch {
                biome = undefined;
            }
            return { biome, time };
        },
        /** Drops the cached biome of a player who left. @param {string} playerId */
        forget(playerId) {
            biomes.delete(playerId);
        },
    };
}
