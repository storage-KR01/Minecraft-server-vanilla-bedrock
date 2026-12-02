// The border colours a player can choose (color.js keeps the choice) and the colour `auto` takes where the player is. Pure: no
// game imports, so the book's layout and the tests read the same list.

/** @typedef {import('./color.js').HudColor} HudColor */
/** The names a player types, the words of the `/atlas3d:color` enum, in the order the README lists them. `auto` (0.8.3.27: a colour
 *  for each place, made of the existing tints) follows where the player is: see effectiveHudColor.
 *  @type {readonly HudColor[]} */
export const HUD_COLORS = Object.freeze(['default', 'auto', 'white', 'red', 'orange', 'yellow', 'lime', 'green', 'aqua', 'blue', 'purple', 'pink']);
/** The colours a border wears on the HUD: every choice but `auto`, which is one of them by the time it reaches the HUD. */
export const WORN_COLORS = Object.freeze(HUD_COLORS.filter(color => color !== 'auto'));

/** The colour the borders take now: `auto` is red in the Nether, purple in the End and aqua under water, the style's own colours
 *  elsewhere; any other choice is itself.
 *  @param {HudColor} color @param {{ dimensionId?: string, underwater?: boolean }} where @returns {HudColor} */
export function effectiveHudColor(color, { dimensionId, underwater }) {
    if (color !== 'auto') return color;
    if (dimensionId === 'minecraft:nether') return 'red';
    if (dimensionId === 'minecraft:the_end') return 'purple';
    return underwater === true ? 'aqua' : 'default';
}
