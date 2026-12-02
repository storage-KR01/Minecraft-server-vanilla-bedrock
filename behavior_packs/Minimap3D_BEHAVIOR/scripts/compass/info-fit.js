// Fitting the info line into its strip. The strip is exactly as wide as the frame of the minimap (info-layout.js), so a long biome name has to give way: the script measures the line
// with the widths of the font the strip draws it in, at the font scale of its label, with a safety margin, and shortens the name, and only the name, with an ellipsis. The time is
// never cut. Nothing in the pack measures text at run time (the HUD document has a fixed width per look and place), so this model is the only judge until the game confirms it.
//  - Every look draws the game's default font at font_scale_factor 0.48 (the coordinates strip draws it at 0.6; the line is smaller so that it fits: "Cherry Grove · 14:30" is 110 units
//    at scale 1, and 110 x 0.48 x 1.05 = 55.4 is inside the 56 units of room of the narrowest strip, the ring, while 0.49 would be 56.6; 0.48 is the largest scale of two decimals that fits it, and one scale
//    serves every look). Its advance is the glyph and the one unit of spacing after it, at scale 1 one font pixel is one unit: the
//    table below is the one the menu tests use, which agreed with the capture of the first window in game ("Coordinates" at 0.7 measured 41.8 units, the model says 41.3).
//    A character the table does not list is 6 wide, as most letters and digits are; the middle dot (not in the ASCII page) counts 6 as well, wider than the 4 of its glyph, and the
//    ellipsis 8; a character beyond Latin-1 counts at least 8, in case a pack names a biome in another script.
//  - FIT_MARGIN makes the measured line 5% wider than the model says before it is compared with the room of the strip.
// Plain code only: no Node API, nothing built at import but the small table below.
/** What separates the biome and the time: a middle dot between two spaces. */
export const SEPARATOR = ' · ';
/** The ellipsis that ends a cut name. */
export const ELLIPSIS = '…';
/** What the measured width of a line is multiplied by before it is compared with the room of the strip. */
export const FIT_MARGIN = 1.05;
/** The font scale of the label of each look (atlas_info.json): the game's default font in all of them. */
export const FONT = Object.freeze({ vanilla: Object.freeze({ scale: 0.48 }), atlas: Object.freeze({ scale: 0.48 }) });

/** The advance of each character of the game's default font in units at font scale 1; every character not listed is 6 (see the header). @type {Readonly<Record<string, number>>} */
const DEFAULT_ADVANCE = Object.freeze({ ' ': 4, '!': 2, '"': 5, "'": 3, '(': 5, ')': 5, '*': 5, ',': 2, '.': 2, ':': 2, ';': 2, '<': 5, '>': 5, '@': 7, 'I': 4, '[': 4, ']': 4, '`': 3,
    'f': 5, 'i': 2, 'k': 5, 'l': 3, 't': 4, '{': 5, '|': 2, '}': 5, '~': 7, 'í': 3, '¡': 2, [ELLIPSIS]: 8 });
/** @param {string} character @returns {number} */
function defaultAdvance(character) {
    const listed = DEFAULT_ADVANCE[character];
    if (listed !== undefined) return listed;
    return (character.codePointAt(0) ?? 0) > 0xff ? 8 : 6;
}

/** The width of a text in units at the scale of the label of a look, without the safety margin. A text with a formatting code in it is measured as it is: callers measure the plain text.
 *  @param {string} text @param {import('../atlas/style.js').HudStyle} style @returns {number} */
export function textWidth(text, style) {
    let sum = 0;
    for (const character of text) sum += defaultAdvance(character);
    return sum * FONT[style === 'atlas' ? 'atlas' : 'vanilla'].scale;
}

/** Whether a biome name, the separator and the time fit whole in a strip with `room` units for the line, margin included.
 *  @param {string} name @param {string|undefined} time the clock text, or undefined when there is none @param {import('../atlas/style.js').HudStyle} style @param {number} room
 *  @returns {boolean} */
export function fits(name, time, style, room) {
    return textWidth(time === undefined ? name : `${name}${SEPARATOR}${time}`, style) * FIT_MARGIN <= room;
}

/** The biome name to show in a strip with `room` units for the line: the name whole when the line fits, otherwise the longest start of it that fits with an ellipsis (a space before the
 *  ellipsis is dropped), and nothing when not even one character and the ellipsis fit. The separator and the time are paid for; the time itself is the caller's and never cut.
 *  @param {string} name @param {string|undefined} time the clock text, or undefined when there is none @param {import('../atlas/style.js').HudStyle} style @param {number} room
 *  @returns {string|undefined} */
export function fitName(name, time, style, room) {
    if (fits(name, time, style, room)) return name;
    const characters = Array.from(name);
    for (let count = characters.length - 1; count >= 1; count--) {
        const candidate = `${characters.slice(0, count).join('').trimEnd()}${ELLIPSIS}`;
        if (fits(candidate, time, style, room)) return candidate;
    }
    return undefined;
}
