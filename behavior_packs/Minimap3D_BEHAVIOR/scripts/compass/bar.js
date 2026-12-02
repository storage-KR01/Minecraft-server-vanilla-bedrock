// The HUD compass as text. One glyph cell is one character of a glyph page (U+F7xx and the others of compass-glyphs.generated.js): the bar is COLS cells wide and ROWS
// lines high, laid out here and drawn by the engine like the minimap, so no JSON UI arithmetic is involved. Rows, top to bottom:
//   0-2   the bar: the direction box (columns 0-9: N, NE, E, SE, S, SW, W or NW in gold (Spanish: SO, O, NO)), the tape (columns 10-49) and the heading
//         box (columns 50-59: the whole degrees and a degree sign, no zero padding)
//         on the tape, the cardinal letters N E S W (O in Spanish) take the three rows, the one the heading points
//         at in gold; the ticks stand in the middle row: a dot every MINOR_STEP degrees, a bar every MAJOR_STEP
//   3-7   clear space for the plate's lower edge and the coordinates strip
//   8-11  marker icons (MARKER_TILE x MARKER_TILE tiles of the glyph alone, one for each icon a waypoint can carry and one for the death)
//   12-14 the distance under each icon, in whole metres or kilometres, in the pixel digits of the heading (LABEL_ROWS rows)
// The tape is straight and centred on the bar: a target at relative bearing r is at x = COLS / 2 + r * TAPE_RATE cells. Ten degrees
// are two cells, so every tick and letter of a whole heading falls on a fifth of a cell: the art has a tile for each fifth
// (PHASES), and nothing on the tape is rounded.
import { COMPASS_GLYPHS as G } from './compass-glyphs.generated.js';
import { BAR_PREFIX, COLS, ROWS, BAR_ROWS, NAME_ROW, RULER_ROW, HEADING_ROW, BOX_COLUMNS, TAPE_FIRST, TAPE_END, ICON_ROW, LABEL_ROW, MARKER_TILE, TAPE_RATE, TAPE_REACH, MINOR_STEP, MAJOR_STEP } from './wire.js';

/** @typedef {'death'|'home'|'chest'|'star'|'diamond'|'heart'|'mark'} MarkerKind the death, or the icon of a saved place */
/** @typedef {{kind:MarkerKind,relative:number,distance:number,priority:number,pinned?:boolean}} Target a place at a bearing, degrees clockwise from the heading, and its distance in blocks */
/** @typedef {{target:Target,icon:number,label:number,text:string,from:number,to:number,key:number,moved?:boolean}} Placement first columns of the icon and of the label, the span both cover, the column the bearing
 *  falls on (it orders the markers) and whether the marker was moved off it */
/** @typedef {{x:number,z:number,dimension:string,kind:MarkerKind}} Marker a saved place or the last death */

const MIDDLE = COLS / 2;
/** Positions on the tape a cell is divided into: a whole degree moves the tape TAPE_RATE cells, a fifth of a cell. */
export const PHASES = Math.round(1 / TAPE_RATE);
/** The most markers drawn at once; the rest lose to higher priorities. */
export const MAX_MARKERS = 5;
/** Places closer than this (blocks) have no meaningful bearing and are left out; a death marker is always kept. */
export const MIN_DISTANCE = 2;
/** Death outranks everything, then the home, then every other saved place, whatever its icon. */
export const PRIORITY = Object.freeze(Object.fromEntries(Object.keys(G.markers).map(kind => [kind, kind === 'death' ? 100 : kind === 'home' ? 80 : 50])));
/** The kinds the bar has a marker tile for: the death and the six place icons of the compass art. */
export const MARKER_KINDS = Object.freeze(Object.keys(G.markers));
const NAMES = ['N', 'E', 'S', 'W'];
/** The eight directions of the box, from north clockwise. The glyph bar travels as opaque cells; localize the west glyph for its viewer. */
export const DIRECTIONS = Object.freeze(['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW']);
/** West uses O on the Spanish tape and in the direction box. */
const SPANISH_DIRECTIONS = Object.freeze(['N', 'NE', 'E', 'SE', 'S', 'SO', 'O', 'NO']);
const chr = (/** @type {number} */ codepoint) => String.fromCharCode(codepoint);
const BLANK = chr(G.blank);
/** @type {Record<string,string[]>} */
const MARKER_TILES = Object.fromEntries(Object.entries(G.markers).map(([kind, cells]) => [kind, cells.map(chr)]));
/** @type {Record<string,string[][]>} Label characters as columns of LABEL_ROWS cells, top to bottom: a digit, the m and the k take two columns, the point
 *  and the degree sign one. */
const LABEL_CHARS = { m: G.distance.m.map(column => column.map(chr)), k: G.distance.k.map(column => column.map(chr)), '.': G.distance.dot.map(column => column.map(chr)),
    '°': G.degree.map(column => column.map(chr)) };
G.digits.forEach((columns, digit) => { LABEL_CHARS[String(digit)] = columns.map(column => column.map(chr)); });
/** Columns a label takes: two for a digit, the m and the k, one for the point and the degree sign. @param {string} text */
export function labelWidth(text) {
    let width = 0;
    for (const character of text) width += LABEL_CHARS[character].length;
    return width;
}
/** @param {number} angle degrees */
const wrap = angle => ((angle + 180) % 360 + 360) % 360 - 180;
/** First column of a run of `width` cells centred on cell coordinate `x` (a tie goes left). @param {number} x @param {number} width */
const startOf = (x, width) => Math.ceil(x - width / 2 - 0.5) + 0; // + 0: a ceil of -0.5 is -0, which is not the column 0 of a comparison

/** Cells from the middle of the tape to a bearing `relative` degrees clockwise from the heading (negative: left): a straight scale.
 *  @param {number} relative degrees @returns {number} */
export function projectBearing(relative) {
    return relative * TAPE_RATE;
}

/** Compass heading in whole degrees (0 north, 90 east) from a Bedrock yaw (180 faces north). @param {number} yaw @returns {number} 0..359 */
export function headingOf(yaw) {
    return Math.round(((yaw + 180) % 360 + 360) % 360) % 360;
}

/** Degrees clockwise from the heading to a target at offset (dx, dz) east and south of the viewer. A target on the right is positive.
 *  @param {number} heading @param {number} dx @param {number} dz @returns {number} (-180, 180] */
export function relativeBearing(heading, dx, dz) {
    return wrap(Math.atan2(dx, -dz) * 180 / Math.PI - heading);
}

/** A distance in blocks as the label under a marker: whole metres up to 9999, then kilometres with
 *  one decimal ("12.3k") and none from 100 km. At most five characters.
 *  @param {number} meters @returns {string} */
export function formatDistance(meters) {
    const whole = Math.round(meters);
    if (whole < 10000) return `${whole}m`;
    const km = Math.round(meters / 100) / 10;
    return km < 100 ? `${km.toFixed(1).replace(/\.0$/, '')}k` : `${Math.round(meters / 1000)}k`;
}

/** Index in NAMES of the nearest cardinal: halfway headings choose the next clockwise cardinal.
 *  @param {number} heading whole degrees 0..359 @returns {number} */
function activeIndex(heading) {
    return Math.round(heading / 90) % NAMES.length;
}

/** The direction the box names for a heading: the nearest of the eight, a halfway heading going clockwise.
 *  @param {number} heading whole degrees 0..359 @returns {string} */
export function directionOf(heading, spanish = false) {
    return (spanish === true ? SPANISH_DIRECTIONS : DIRECTIONS)[Math.round(heading / 45) % DIRECTIONS.length];
}

/** Where a bearing `relative` degrees from a whole heading falls on the tape, exactly: its cell and the fifth of the cell.
 *  @param {number} relative whole degrees @returns {{cell:number, phase:number}} */
function tapePlace(relative) {
    const fifths = MIDDLE * PHASES + Math.round(relative * TAPE_RATE * PHASES);
    const cell = Math.floor(fifths / PHASES);
    return { cell, phase: fifths - cell * PHASES };
}

/** The ruler row: a dot every MINOR_STEP degrees and a bar every MAJOR_STEP, inside the tape's ends (a tick on an end would show
 *  half); the cardinals carry their letter instead (see buildLayer). A tick on a cell edge spills into its left neighbour.
 *  @param {number} heading whole degrees @returns {string} */
export function rulerRow(heading) {
    const cells = new Array(COLS).fill(chr(G.ruler.none));
    for (let angle = Math.floor((heading - TAPE_REACH) / MINOR_STEP + 1) * MINOR_STEP; angle < heading + TAPE_REACH; angle += MINOR_STEP) {
        const bearing = ((angle % 360) + 360) % 360;
        if (bearing % 90 === 0) continue;
        const kind = bearing % MAJOR_STEP === 0 ? 'major' : 'minor';
        const { cell, phase } = tapePlace(angle - heading);
        if (cell < TAPE_FIRST || cell >= TAPE_END) continue;
        cells[cell] = chr(G.ruler[kind][phase]);
        const spill = G.rulerSpill[kind][phase];
        if (spill && cell + spill[0] >= TAPE_FIRST && cell + spill[0] < TAPE_END) cells[cell + spill[0]] = chr(spill[1]);
    }
    return cells.join('');
}

/** Everything that depends on the heading alone, with an empty marker area. @type {(string[]|undefined)[]} */
const layers = new Array(720);

/** Writes the columns of a label (digits, degree sign) from `start` on rows `top`..: blank cells are written too. @param {string[][]} rows
 *  @param {string} text @param {number} start @param {number} top */
function writeLabel(rows, text, start, top) {
    let column = start;
    for (const character of text)
        for (const cells of LABEL_CHARS[character]) {
            if (column >= 0 && column < COLS) cells.forEach((cell, row) => { rows[top + row][column] = cell; });
            column++;
        }
}

/** @param {number} heading @returns {string[]} ROWS rows */
function buildLayer(heading, spanish = false) {
    const rows = Array.from({ length: BAR_ROWS }, () => new Array(COLS).fill(BLANK));
    rows[RULER_ROW] = [...rulerRow(heading)];
    // The cardinals on the tape: a tile of four cells whose letter is centred on the third cell's left edge plus `phase` fifths,
    // drawn only whole and only where it lies inside the tape. Only the letter's cells are written, so the ticks beside it stay.
    const active = activeIndex(heading);
    NAMES.forEach((name, index) => {
        const { cell, phase } = tapePlace(wrap(index * 90 - heading));
        const start = cell - 2, tile = (index === active ? G.namesActive : G.names)[name === 'W' && spanish ? 'O' : name][phase];
        if (start + 1 < TAPE_FIRST || start + (phase === 0 ? 3 : 4) > TAPE_END) return;
        tile.forEach((row, y) => row.forEach((codepoint, x) => {
            if (codepoint !== G.blank) rows[NAME_ROW + y][start + x] = chr(codepoint);
        }));
    });
    // The direction box: the gold letters at their whole place (the two middle cells of the tile), centred in the box.
    const direction = directionOf(heading, spanish), width = direction.length * 2;
    [...direction].forEach((letter, i) => {
        const tile = G.namesActive[letter][0];
        for (let y = 0; y < 3; y++) for (let x = 0; x < 2; x++)
            rows[NAME_ROW + y][Math.floor((BOX_COLUMNS - width) / 2) + i * 2 + x] = chr(tile[y][1 + x]);
    });
    // The heading box: the degrees and the sign, centred in the box (an odd margin goes left, away from the plate's cut corner).
    const degrees = `${heading}°`;
    writeLabel(rows, degrees, TAPE_END + Math.ceil((BOX_COLUMNS - labelWidth(degrees)) / 2), HEADING_ROW);
    const empty = BLANK.repeat(COLS);
    return [...rows.map(row => row.join('')), ...Array(ROWS - BAR_ROWS).fill(empty)];
}

/** Blank columns a marker keeps after its span, so two neighbouring distances never run together. */
export const MARKER_GAP = 1;

/** Where a target's icon and label go, or undefined when its bearing lies off the tape: a marker shows only for the bearings the
 *  tape shows. A pinned target (the death) stays whole at the tape's end. The span [from, to) covers the icon, the label and
 *  MARKER_GAP columns after them; `key` is the column its bearing falls on, which orders the markers.
 *  @param {Target} target @returns {Placement|undefined} */
function place(target) {
    const text = formatDistance(target.distance), width = labelWidth(text);
    const inside = Math.abs(target.relative) <= TAPE_REACH;
    if (!inside && !target.pinned) return undefined;
    const x = MIDDLE + projectBearing(Math.max(-TAPE_REACH, Math.min(TAPE_REACH, target.relative)));
    let icon = startOf(x, MARKER_TILE), label = startOf(x, width);
    icon = Math.max(TAPE_FIRST, Math.min(TAPE_END - MARKER_TILE, icon));
    label = Math.max(0, Math.min(COLS - width - MARKER_GAP, label));
    const from = Math.min(icon, label), to = Math.max(icon + MARKER_TILE, label + width) + MARKER_GAP;
    return { target, icon, label, text, from, to, key: x };
}

/** What one column of move costs a marker, by the order the markers were chosen in: a column an earlier marker moves costs more than every move of all the later ones
 *  put together (the bar is narrower than this), so when the order of the bearings leaves a choice, the markers chosen first are the ones that stay put. */
const MOVE_WEIGHT = 64;

/** The most steps the layout of one bar takes, whatever the targets: a marker is added with at most two arrangements (the markers that do not hold their place move, then,
 *  if that leaves no room, all of them), each of at most MAX_MARKERS markers by COLS + 1 columns, with a step for a cell and a step of the sweep that finds its cheapest
 *  predecessor. */
export const LAYOUT_STEP_BOUND = 2 * MAX_MARKERS * MAX_MARKERS * (COLS + 1) * 2;

/** The columns each marker starts at when the markers are laid out left to right in the order of their keys, none sharing a column with another, the
 *  fixed ones where they are and the others whole on the bar, at the least cost (the cost of a move weighs by the order of choice). The columns come back
 *  in the order of `items`, or undefined when the keys' order leaves no room. The cheapest way to lay out the markers before one is found by a sweep over its
 *  starts, so a layout takes a number of steps in proportion to the markers and the columns.
 *  @param {{from:number,width:number,key:number,fixed:boolean,weight:number}[]} items @param {{steps:number}} work counts the steps @returns {number[]|undefined} */
function arrange(items, work) {
    const order = items.map((_, index) => index).sort((a, b) => items[a].key - items[b].key || a - b);
    const options = order.map(index => items[index].fixed ? [items[index].from] : Array.from({ length: COLS - items[index].width + 1 }, (_, start) => start));
    /** @type {number[][]} */ const cost = [];
    /** @type {number[][]} */ const back = [];
    order.forEach((index, rank) => {
        const item = items[index];
        cost.push([]);
        back.push([]);
        // The earlier marker's starts go up, so as `start` goes up the ones that end by it only grow in number: one pass keeps the cheapest of them (the first, at a tie).
        let reach = 0, best = rank === 0 ? 0 : Infinity, via = -1;
        for (const start of options[rank]) {
            work.steps++;
            if (rank > 0) {
                const before = items[order[rank - 1]], starts = options[rank - 1];
                while (reach < starts.length && starts[reach] + before.width <= start) {
                    work.steps++;
                    if (cost[rank - 1][reach] < best) { best = cost[rank - 1][reach]; via = reach; }
                    reach++;
                }
            }
            cost[rank].push(best + (item.fixed ? 0 : item.weight * Math.abs(start - item.from)));
            back[rank].push(via);
        }
    });
    const last = cost[cost.length - 1];
    let pick = last.indexOf(Math.min(...last));
    if (!Number.isFinite(last[pick])) return undefined;
    /** @type {number[]} */ const starts = new Array(items.length);
    for (let rank = order.length - 1; rank >= 0; rank--) {
        starts[order[rank]] = options[rank][pick];
        pick = back[rank][pick];
    }
    return starts;
}

/** Picks what is drawn and where: highest priority first, the nearest first within a priority, at most MAX_MARKERS. A marker whose bearing puts it where no marker that holds
 *  its place is keeps that place; one that would share a column with such a marker moves, and the markers that move are laid out around the ones that hold their place,
 *  left to right in the order of their bearings, at the least move. When that order leaves no room around the markers that hold their place, every marker is laid out the
 *  same way, the death included, which then moves a few columns at most. Five markers of the longest label (ten columns and the gap) are 55 of the 60, so that always works: a marker
 *  whose bearing lies on the tape is dropped only when five are already shown, and left and right are always true, the markers running in the order of their bearings.
 *  @param {Target[]} targets @param {{steps:number}} [work] counts the steps of the layout (the tests pin LAYOUT_STEP_BOUND) @returns {Placement[]} in the order they were chosen */
export function layoutMarkers(targets, work = { steps: 0 }) {
    /** @type {{spot:Placement, from:number, width:number, key:number, fixed:boolean}[]} */
    let chosen = [];
    /** @type {number[]} */
    let starts = [];
    for (const target of [...targets].sort((a, b) => b.priority - a.priority || a.distance - b.distance)) {
        if (chosen.length >= MAX_MARKERS) break;
        const spot = place(target);
        if (!spot) continue;
        const width = spot.to - spot.from;
        const fixed = !chosen.some((other, i) => other.fixed && starts[i] < spot.to && spot.from < starts[i] + other.width);
        const trial = [...chosen, { spot, from: spot.from, width, key: spot.key, fixed }];
        const items = trial.map((item, rank) => ({ from: item.from, width: item.width, key: item.key, fixed: item.fixed, weight: MOVE_WEIGHT ** (MAX_MARKERS - 1 - rank) }));
        const arranged = items.every(item => item.fixed) ? items.map(item => item.from) : arrange(items, work);
        if (arranged) {
            chosen = trial;
            starts = arranged;
            continue;
        }
        // The order of the bearings leaves no room around the markers that hold their place (the one at the edge whose bearing lies beyond its neighbour, a crowd
        // round the death): let every marker move. At most five markers of at most eleven columns always fit in order, so this cannot fail.
        const loose = arrange(items.map(item => ({ ...item, fixed: false })), work);
        if (loose === undefined) continue;
        chosen = trial.map(item => ({ ...item, fixed: false }));
        starts = loose;
    }
    return chosen.map((item, i) => {
        const shift = starts[i] - item.spot.from;
        return { ...item.spot, icon: item.spot.icon + shift, label: item.spot.label + shift, from: starts[i], to: starts[i] + item.width, moved: shift !== 0 };
    });
}

/** The bar for a heading and its targets, ROWS rows of COLS glyphs.
 *  @param {number} heading whole degrees @param {Target[]} targets @returns {string[]} */
export function composeBar(heading, targets, spanish = false) {
    const key = heading + (spanish ? 360 : 0);
    const layer = layers[key] ??= buildLayer(heading, spanish);
    const placed = layoutMarkers(targets);
    if (!placed.length) return [...layer];
    const grid = layer.slice(ICON_ROW).map(row => row.split(''));
    for (const { target, icon, label, text } of placed) {
        const tile = MARKER_TILES[target.kind];
        for (let row = 0; row < MARKER_TILE; row++)
            for (let col = 0; col < MARKER_TILE; col++)
                if (icon + col >= 0 && icon + col < COLS) grid[row][icon + col] = tile[row * MARKER_TILE + col];
        writeLabel(grid, text, label, LABEL_ROW - ICON_ROW);
    }
    return [...layer.slice(0, ICON_ROW), ...grid.map(cells => cells.join(''))];
}

/** The subtitle of a bar: the prefix, then the rows joined by line breaks. Every visible glyph (letters, ticks, boxes, markers)
 *  travels in the rows: the HUD binds `(#saved_bar - 'ifac:')` to one glyph label, the only form proven to draw in game, and
 *  slices nothing out of it. A malformed bar sends the prefix alone, which hides the strip.
 *  @param {string[]} rows @returns {string} */
export function encodeBar(rows) {
    if (rows.length !== ROWS || rows.some(row => row.length !== COLS)) return BAR_PREFIX;
    return BAR_PREFIX + rows.join('\n');
}

/** Turns the saved places into targets at their bearing from the viewer. A death marker outranks everything and stays
 *  pinned at the tape's end; a place in another dimension or under the viewer's feet is left out. Distances are horizontal,
 *  in blocks.
 *  @param {{location:{x:number,z:number},heading:number,dimension:string,markers:Marker[]}} view
 *  @returns {Target[]} */
export function markerTargets({ location, heading, dimension, markers }) {
    /** @type {Target[]} */ const targets = [];
    for (const marker of markers) {
        if (marker.dimension !== dimension) continue;
        const dx = marker.x - location.x, dz = marker.z - location.z, distance = Math.hypot(dx, dz);
        if (distance < MIN_DISTANCE && marker.kind !== 'death') continue;
        targets.push({
            kind: marker.kind, relative: distance < 0.01 ? 0 : relativeBearing(heading, dx, dz), distance, priority: PRIORITY[marker.kind],
            ...(marker.kind === 'death' ? { pinned: true } : {}),
        });
    }
    return targets;
}
