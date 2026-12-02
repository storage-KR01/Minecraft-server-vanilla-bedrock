// Persistent player places: the saved places (the waypoints the menu creates and deletes, and the ones an earlier version let players create) and
// the last death markers. Both live in one versioned dynamic property per list, validated on read so a corrupted or foreign payload
// is dropped instead of guessed. A waypoint is a saved place: addPlace and removePlace write the same list the map and the compass already read,
// in the format earlier builds wrote, so nothing stored has to change. The marks reset (clearMarks) empties both lists. A place or a death can be hidden and shown
// again without being deleted (setPlaceHidden, setDeathHidden): the entry then carries `hidden: true`; absent means shown, so a list an earlier build wrote is valid and an
// earlier build that reads one with the field ignores it. A hidden entry still counts toward the limits and is still retired when its owner comes back for a death.
export const PLACES_PROPERTY = 'icedfox_atlas:places';
export const DEATHS_PROPERTY = 'icedfox_atlas:deaths';
export const PLACE_MARK = 1;
export const PLACE_LIMIT = 32;
export const DEATH_LIMIT = 8;
/** The longest name a waypoint keeps, in code points (a character outside the basic plane, an emoji for one, is one; a sequence of several, such as a flag, is more). */
export const LABEL_LIMIT = 24;
/** The icons a saved place can carry: the six an earlier version offered, then a mine, a farm, a village and a portal (0.8.3.35).
 *  Every list of the icons (the book's pictures, the map's glyphs, the notices, the beams) follows this one. */
export const PLACE_ICONS = ['home', 'chest', 'star', 'diamond', 'heart', 'mark', 'mine', 'farm', 'village', 'portal'];
// The death marker is written by the runtime, never chosen by the player, so it
// is a valid stored icon without being one of the place icons.
export const VALID_ICONS = [...PLACE_ICONS, 'death'];
/** The icon a place is drawn and listed with: its own when it is one of PLACE_ICONS, the mark for any other stored icon (a stored death, say).
 *  @param {string|undefined} icon @returns {string} */
export function placeIcon(icon) {
    return PLACE_ICONS.includes(icon ?? '') ? /** @type {string} */ (icon) : 'mark';
}
/** @typedef {{x:number,y:number,z:number,dimension:string,icon:string,label?:string,bagId?:string,order?:number,hidden?:boolean}} Place */
/** Whether an entry is hidden: only `hidden: true` hides, so an entry of an earlier build, with no field, is shown. @param {{hidden?:boolean}|undefined} entry @returns {boolean} */
export function isHidden(entry) {
    return entry?.hidden === true;
}
/** @param {unknown} value @returns {boolean} */
function finite(value) {
    return typeof value === 'number' && Number.isFinite(value);
}
/** @param {unknown} entry @returns {entry is Place} */
function validPlace(entry) {
    if (!entry || typeof entry !== 'object') return false;
    const place = /** @type {Record<string,unknown>} */ (entry);
    return finite(place.x) && finite(place.y) && finite(place.z)
        && typeof place.dimension === 'string'
        && typeof place.icon === 'string' && VALID_ICONS.includes(place.icon)
        && (place.label === undefined || typeof place.label === 'string')
        && (place.bagId === undefined || typeof place.bagId === 'string')
        && (place.order === undefined || (typeof place.order === 'number' && Number.isSafeInteger(place.order) && place.order >= 0))
        && (place.hidden === undefined || typeof place.hidden === 'boolean');
}
/** @param {import('@minecraft/server').Player} player @param {string} property @param {number} limit @returns {Place[]} */
function readList(player, property, limit) {
    try {
        const raw = player.getDynamicProperty(property);
        if (typeof raw !== 'string' || raw.length > 16384) return [];
        const data = JSON.parse(raw);
        if (!data || data.v !== PLACE_MARK || !Array.isArray(data.list)) return [];
        return data.list.filter(validPlace).slice(0, limit);
    } catch {
        return [];
    }
}
/** Writes per player, counted by this module: readers that cache the parsed lists (the map markers) compare it
 *  instead of re-reading and re-parsing the property on every paint.
 *  @type {Map<string, number>} */
const revisions = new Map();
/** How many place or death writes this player has had this session. @param {string} playerId @returns {number} */
export function placesRevision(playerId) {
    return revisions.get(playerId) ?? 0;
}
/** @param {import('@minecraft/server').Player} player @param {string} property @param {Place[]} list */
function writeList(player, property, list) {
    try {
        revisions.set(player.id, placesRevision(player.id) + 1);
        player.setDynamicProperty(property, JSON.stringify({ v: PLACE_MARK, list }));
        return true;
    } catch {
        return false;
    }
}
/** @param {import('@minecraft/server').Player} player @returns {Place[]} */
export function readPlaces(player) {
    return readList(player, PLACES_PROPERTY, PLACE_LIMIT);
}
/** @param {import('@minecraft/server').Player} player @returns {Place[]} */
export function readDeaths(player) {
    return readList(player, DEATHS_PROPERTY, DEATH_LIMIT);
}
/** @param {import('@minecraft/server').Player} player @param {Place} place */
export function rememberDeath(player, place) {
    const list = readDeaths(player);
    if (place.bagId && list.some(entry => entry.bagId === place.bagId)) return true;
    list.push(place);
    if (place.order !== undefined) list.sort((a,b)=>(a.order??0)-(b.order??0));
    while (list.length > DEATH_LIMIT) list.shift();
    return writeList(player, DEATHS_PROPERTY, list);
}
/** @param {import('@minecraft/server').Player} player @param {string} property @param {number} limit
 *  @returns {{ok:boolean, count:number}} count is the number of markers dropped */
function clearList(player, property, limit) {
    const list = readList(player, property, limit);
    if (list.length === 0) return { ok: true, count: 0 };
    return writeList(player, property, [])
        ? { ok: true, count: list.length }
        : { ok: false, count: 0 };
}
/** Removes every saved place of one player (the death markers are a different list: see clearDeaths and clearMarks).
 *  @param {import('@minecraft/server').Player} player
 *  @returns {{ok:boolean, count:number}} count is the number of places dropped */
export function clearPlaces(player) {
    return clearList(player, PLACES_PROPERTY, PLACE_LIMIT);
}
/** Removes every stored death marker of one player.
 *  @param {import('@minecraft/server').Player} player
 *  @returns {{ok:boolean, count:number}} count is the number of deaths dropped */
export function clearDeaths(player) {
    return clearList(player, DEATHS_PROPERTY, DEATH_LIMIT);
}
/** The marks reset: every marker of one player, the saved places and the death markers, so nothing is left on the map or the compass.
 *  @param {import('@minecraft/server').Player} player
 *  @returns {{ok:boolean, places:number, deaths:number}} ok only when both lists were emptied; the counts are what each dropped */
export function clearMarks(player) {
    const places = clearPlaces(player), deaths = clearDeaths(player);
    return { ok: places.ok && deaths.ok, places: places.count, deaths: deaths.count };
}
/** What a player asks to save: where, which of the six icons, and a name that may be empty.
 *  @typedef {{x:number,y:number,z:number,dimension:string,icon:string,label?:string}} Waypoint */
/** @typedef {{ok:true, place:Place, index:number}|{ok:false, reason:'invalid'|'full'|'unsaved'}} AddResult
 *  `invalid`: the request is not a position, a dimension, one of PLACE_ICONS and a text; `full`: PLACE_LIMIT places are saved; `unsaved`: the list could not be written. */
/** @typedef {{ok:true, place:Place}|{ok:false, reason:'missing'|'unsaved'}} RemoveResult
 *  `missing`: no saved place is the one asked for; `unsaved`: the list could not be written. The same answer tells what happened to a death or to the flag of an entry. */

/** The name of a place as a message: its own name, or the translated name of its icon when it has none (a place saved unnamed, or one of an
 *  earlier build), so an unnamed place reads in the player's language. @param {{icon?:string, label?:string}} place */
export function placeName(place) {
    return place.label ? { text: place.label } : { translate: `icedfox_atlas.menu.waypoint_icon_${placeIcon(place.icon)}` };
}

/** The name a waypoint is saved with. A section sign is dropped (it would start a formatting code in a button or a chat line), a control character becomes a
 *  blank (a name never breaks a line), the blanks round it go, and it is cut to LABEL_LIMIT code points (a pair of UTF-16 code units is never split, but a flag or a
 *  family emoji, several code points, can be cut between them) and trimmed again, since the cut can fall on a blank. An empty result is `undefined`: the place is
 *  saved without a name and shown under its icon's name (placeName).
 *  @param {string} label @returns {string|undefined} */
export function labelOf(label) {
    const cut = [...label.replaceAll('\u00a7', '').replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ').trim()].slice(0, LABEL_LIMIT).join('').trim();
    return cut === '' ? undefined : cut;
}

/** Saves a waypoint at the end of the player's list of places. The position is floored to the block and the name is cleaned by labelOf; an empty name
 *  is not stored at all, so the place is shown under the translated name of its icon (placeName) in every language, never under an English literal.
 *  Nothing is written for an invalid request or a full list, and a write goes through writeList, so the map and the compass read the list again at once
 *  (placesRevision).
 *  @param {import('@minecraft/server').Player} player @param {Waypoint} waypoint @returns {AddResult} */
export function addPlace(player, waypoint) {
    if (!waypoint || typeof waypoint !== 'object') return { ok: false, reason: 'invalid' };
    const { x, y, z, dimension, icon, label } = waypoint;
    if (!finite(x) || !finite(y) || !finite(z) || typeof dimension !== 'string' || dimension === '') return { ok: false, reason: 'invalid' };
    if (typeof icon !== 'string' || !PLACE_ICONS.includes(icon) || (label !== undefined && typeof label !== 'string')) return { ok: false, reason: 'invalid' };
    const list = readPlaces(player);
    if (list.length >= PLACE_LIMIT) return { ok: false, reason: 'full' };
    const name = labelOf(label ?? '');
    /** @type {Place} */
    const place = { x: Math.floor(x), y: Math.floor(y), z: Math.floor(z), dimension, icon, ...(name === undefined ? {} : { label: name }) };
    list.push(place);
    return writeList(player, PLACES_PROPERTY, list) ? { ok: true, place, index: list.length - 1 } : { ok: false, reason: 'unsaved' };
}

/** Whether two saved places are the same one: the position, the dimension, the icon and the name. @param {Place} a @param {Place} b */
function samePlace(a, b) {
    return a.x === b.x && a.y === b.y && a.z === b.z && a.dimension === b.dimension && a.icon === b.icon && a.label === b.label;
}

/** The index of the entry of a list that `entry` stands for, or -1: the entries that are the same one by `same`; of several alike entries (two deaths on one block, say)
 *  the ones in the state the entry was read in (hidden or shown), so a twin in the other state is never the one that is taken; then the one at `at`, the place the entry had
 *  in the list when it was read, if it is one of them, else the first. When no twin is in the state it was read in (another session changed them) and a flag is being set
 *  to `wanted`, a twin that is not yet in that state is preferred, so the change does something.
 *  @param {Place[]} list @param {Place} entry @param {(a:Place, b:Place)=>boolean} same @param {number|undefined} at @param {boolean} [wanted] @returns {number} */
function findAlike(list, entry, same, at, wanted) {
    const alike = list.flatMap((candidate, index) => (same(candidate, entry) ? [index] : []));
    if (alike.length === 0) return -1;
    const read = alike.filter(index => isHidden(list[index]) === isHidden(entry));
    const changing = wanted === undefined ? [] : alike.filter(index => isHidden(list[index]) !== wanted);
    const pool = read.length > 0 ? read : changing.length > 0 ? changing : alike;
    return at !== undefined && pool.includes(at) ? at : pool[0];
}

/** Removes one saved place, the one that is exactly `place` (a place read from readPlaces): found by what it is, not by where it stood in the list, so a
 *  list that changed since the player picked it can never lose a different entry. Of several alike places the one in the state the place was read in goes, then the
 *  one at `at`, then the first. The other places keep their order.
 *  @param {import('@minecraft/server').Player} player @param {Place} place @param {number} [at] the index the place had in the list it was read from @returns {RemoveResult} */
export function removePlace(player, place, at) {
    if (!place || typeof place !== 'object') return { ok: false, reason: 'missing' };
    const list = readPlaces(player);
    const index = findAlike(list, place, samePlace, at);
    if (index < 0) return { ok: false, reason: 'missing' };
    const [removed] = list.splice(index, 1);
    return writeList(player, PLACES_PROPERTY, list) ? { ok: true, place: removed } : { ok: false, reason: 'unsaved' };
}

/** Whether two stored entries are the same one: what samePlace compares, and the bag and the order of a death (two deaths on one spot are two entries). The flag is not
 *  part of what an entry is, so one read hidden is still found after it was shown. @param {Place} a @param {Place} b */
function sameEntry(a, b) {
    return samePlace(a, b) && a.bagId === b.bagId && a.order === b.order;
}

/** Hides or shows one entry of a list, the one that is exactly `entry` (found by what it is, not by where it stood; of several alike entries see findAlike, so pressing
 *  Hide on the second of two alike deaths hides the second). Hiding what is hidden, or showing what is shown, succeeds and writes nothing. Showing removes the field:
 *  absent means shown, a stored `false` is never written.
 *  @param {import('@minecraft/server').Player} player @param {string} property @param {number} limit @param {Place} entry @param {boolean} hidden @param {number|undefined} at
 *  @returns {RemoveResult} */
function changeHidden(player, property, limit, entry, hidden, at) {
    if (!entry || typeof entry !== 'object') return { ok: false, reason: 'missing' };
    const list = readList(player, property, limit);
    const index = findAlike(list, entry, sameEntry, at, hidden);
    if (index < 0) return { ok: false, reason: 'missing' };
    if (isHidden(list[index]) === hidden) return { ok: true, place: list[index] };
    const { hidden: _flag, ...rest } = list[index];
    list[index] = hidden ? { ...rest, hidden: true } : rest;
    return writeList(player, property, list) ? { ok: true, place: list[index] } : { ok: false, reason: 'unsaved' };
}

/** Hides or shows one saved place without deleting it; the map and the compass read the list again at once (placesRevision).
 *  @param {import('@minecraft/server').Player} player @param {Place} place a place read from readPlaces @param {boolean} hidden @param {number} [at] the index it had when it was read
 *  @returns {RemoveResult} */
export function setPlaceHidden(player, place, hidden, at) {
    return changeHidden(player, PLACES_PROPERTY, PLACE_LIMIT, place, hidden, at);
}

/** Hides or shows one death marker without deleting it. @param {import('@minecraft/server').Player} player @param {Place} death a death read from readDeaths
 *  @param {boolean} hidden @param {number} [at] the index it had when it was read @returns {RemoveResult} */
export function setDeathHidden(player, death, hidden, at) {
    return changeHidden(player, DEATHS_PROPERTY, DEATH_LIMIT, death, hidden, at);
}

/** Removes one death marker, the one that is exactly `death` (a death read from readDeaths, hidden or not), found by what it is; of several alike deaths see findAlike.
 *  The others keep their order. @param {import('@minecraft/server').Player} player @param {Place} death @param {number} [at] the index it had when it was read @returns {RemoveResult} */
export function removeDeath(player, death, at) {
    if (!death || typeof death !== 'object') return { ok: false, reason: 'missing' };
    const list = readDeaths(player);
    const index = findAlike(list, death, sameEntry, at);
    if (index < 0) return { ok: false, reason: 'missing' };
    const [removed] = list.splice(index, 1);
    return writeList(player, DEATHS_PROPERTY, list) ? { ok: true, place: removed } : { ok: false, reason: 'unsaved' };
}

/** @param {Place} place @returns {string} */
export function describe(place) {
    return `${Math.floor(place.x)} ${Math.floor(place.y)} ${Math.floor(place.z)}`;
}

/** Retires every stored death of one player that lies within `radius` blocks (3D) of `at` in `dimension`: the owner came back
 *  for their things (death-visits.js). Other players' lists are never read.
 *  @param {import('@minecraft/server').Player} player @param {{x:number,y:number,z:number}} at @param {string} dimension @param {number} [radius]
 *  @returns {number} how many deaths were removed, or -1 when the list could not be saved */
export function removeDeathsNear(player, at, dimension, radius = 3) {
    const list = readDeaths(player);
    const remaining = list.filter(place => place.dimension !== dimension
        || (place.x - at.x) ** 2 + (place.y - at.y) ** 2 + (place.z - at.z) ** 2 > radius ** 2);
    if (remaining.length === list.length) return 0;
    return writeList(player, DEATHS_PROPERTY, remaining) ? list.length - remaining.length : -1;
}
