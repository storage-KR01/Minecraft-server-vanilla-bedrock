// What the Atlas book shows and what its buttons do, without the game: the map view (centre and zoom level), the title with its
// info card, the button list in the order of book-layout.js, and the action of a selected button. Pure: no game imports.
import { biomeName } from '../compass/info.js';
import { isHidden, placeIcon, placeName } from '../atlas/places.js';
import { BOOK, BUTTONS, COMPASS_KEYS, COMPASS_SWITCH_IDS, DEATH_SLOTS, DEFAULT_ZOOM, DISPLAY_ONLY, ENTRY_PARTS, ENTRY_START, HOME_MAX_SCALE, MAP_CONTROLS, MENU,
  PAN_STEPS, PLACE_PICTURES, PLACE_SLOTS, SETTING_BUTTONS, SETTINGS_SWITCHES, TAB, TAGS, ZOOM_ALL, ZOOM_SCALES, bookRoute } from './book-layout.js';

/** @typedef {{ dimensionId: string, layerY: number, center: { x: number, z: number }, zoom: number }} BookView
 *  `zoom` indexes ZOOM_SCALES; ZOOM_ALL is the overview of everything explored. */

/** The view a player gets when the book opens: centred on them at the default zoom. */
export function initialView({ dimensionId, layerY, x, z, zoom = DEFAULT_ZOOM }) {
  if (typeof dimensionId !== 'string' || !Number.isSafeInteger(layerY) || ![x, z].every(Number.isFinite)) throw new Error('Invalid book view');
  return { dimensionId, layerY, center: { x: Math.floor(x), z: Math.floor(z) }, zoom: clampZoom(zoom) };
}

/** @param {number} zoom */
function clampZoom(zoom) {
  return Number.isInteger(zoom) ? Math.max(0, Math.min(ZOOM_ALL, zoom)) : DEFAULT_ZOOM;
}

/** Blocks per cell of a view; undefined for the map the book opens on, whose scale depends on what was explored round the player.
 *  @param {BookView & { scale?: number }} view */
export function scaleOf(view) {
  return view.scale ?? (view.zoom === ZOOM_ALL ? undefined : ZOOM_SCALES[view.zoom]);
}

/** Whether a view is the map the book opens on: centred on the player, at the scale that holds what they explored round them.
 *  @param {BookView & { scale?: number }} view */
export const isHome = view => view.zoom === ZOOM_ALL && view.scale === undefined;

/** What to capture for a view: the map centred on the player at the scale that holds everything explored round them (at most
 *  HOME_MAX_SCALE), or a focus and a scale (the map moved to a point keeps the scale it opened at). @param {BookView & { scale?: number }} view */
export function captureRequest(view) {
  const centre = { x: view.center.x, z: view.center.z };
  const scale = scaleOf(view);
  return scale === undefined ? { centre, maxScale: HOME_MAX_SCALE } : { focus: centre, scale };
}

/** The view of the map moved to a point, at a scale (a search, a place, a move to one side). @param {BookView} view
 *  @param {{ x: number, z: number }} point @param {number} scale */
export function movedView(view, point, scale) {
  return { ...view, center: { x: Math.floor(point.x), z: Math.floor(point.z) }, zoom: ZOOM_ALL, scale };
}

/** The point half a frame away to one side (PAN_STEPS), from the middle `from`. @param {{ x: number, z: number }} from
 *  @param {string} id a key of PAN_STEPS @param {{ side: number, scale: number }} bounds */
export function panTarget(from, id, bounds) {
  const [dx, dz] = PAN_STEPS[id] ?? [0, 0];
  const step = Math.floor(bounds.side * bounds.scale / 2);
  return { x: Math.floor(from.x) + dx * step, z: Math.floor(from.z) + dz * step };
}

/** The view of everything explored, in the view's dimension and layer (what the book opens on and its map button brings back).
 *  The map is zoomed and dragged on the client; the server's pans, zooms and centring of 0.8.3.23-27 went with their buttons.
 *  @param {BookView} view @returns {BookView} */
export function overviewOf(view) {
  return { ...view, zoom: ZOOM_ALL };
}

/**
 * The info card, as the parts of a message: the player's block coordinates, the biome (its name in the player's language,
 * compass/info.js), the scale and, when the map is centred elsewhere, the centre. `centre`: the point the map was moved to.
 * @param {{ location?: { x: number, y: number, z: number }, biome?: string, bounds?: { scale: number }, view: BookView,
 *   centre?: { x: number, z: number } }} input
 * @returns {object[]}
 */
export function bookInfo({ location, biome, bounds, view, centre }) {
  const parts = [];
  if (location && [location.x, location.y, location.z].every(Number.isFinite)) {
    const [x, y, z] = [location.x, location.y, location.z].map(Math.floor);
    parts.push({ text: `X: ${x}  Y: ${y}  Z: ${z}\n` });
  }
  const name = typeof biome === 'string' ? biomeName(biome) : undefined;
  if (name) parts.push(name, { text: ' · ' });
  const scale = bounds?.scale ?? scaleOf(view) ?? 1;
  parts.push(scale === 1 ? { translate: `${BOOK}info_scale_one` } : { translate: `${BOOK}info_scale`, with: [String(scale)] });
  const middle = centre ? { x: Math.floor(centre.x), z: Math.floor(centre.z) } : view.zoom !== ZOOM_ALL ? view.center : undefined;
  if (location && middle) {
    const far = Math.max(Math.abs(middle.x - Math.floor(location.x)), Math.abs(middle.z - Math.floor(location.z)));
    if (far > 4 * scale) parts.push({ text: '\n' }, { translate: `${BOOK}info_centre`, with: [String(middle.x), String(middle.z)] });
  }
  return parts;
}

/** The title: the four-byte route of the tab, then the info card. @param {number} tab @param {object[]} [info] */
export function bookTitle(tab, info = []) {
  return { rawtext: [{ text: bookRoute(tab) }, ...info] };
}

/** @typedef {{ kind: 'place'|'death', entry: import('../atlas/places.js').Place, at: number, hidden: boolean, slot: number, number?: number }} BookEntry
 *  `slot`: the row of the book it is drawn on (book-layout.js PLACE_SLOTS, DEATH_SLOTS). */

/**
 * The saved places in the order they were saved, then the deaths, the newest first (Death 1 is the newest), as the menu lists them.
 * @param {{ places: import('../atlas/places.js').Place[], deaths: import('../atlas/places.js').Place[] }} lists @returns {BookEntry[]}
 */
export function bookEntries({ places, deaths }) {
  /** @type {BookEntry[]} */
  const entries = places.slice(0, PLACE_SLOTS).map((entry, at) => ({ kind: 'place', entry, at, hidden: isHidden(entry), slot: at }));
  for (let at = deaths.length - 1, number = 1; at >= 0 && number <= DEATH_SLOTS; at--, number++)
    entries.push({ kind: 'death', entry: deaths[at], at, hidden: isHidden(deaths[at]), slot: PLACE_SLOTS + number - 1, number });
  return entries;
}

/** The game's own picture of a row (PLACE_PICTURES, one for every place icon); a hidden row is dimmed by the pack from its tag.
 *  @param {BookEntry} item */
function entryIcon(item) {
  return PLACE_PICTURES[item.kind === 'death' ? 'death' : placeIcon(item.entry.icon)];
}
/** The name of a place or death as a message: its own name, or "Death N" or the name of its icon when it has none.
 *  @param {BookEntry} item */
export function entryName(item) {
  if (item.kind === 'death' && !item.entry.label) return { translate: `${MENU}waypoint_death`, with: [String(item.number ?? 1)] };
  return placeName(item.entry);
}
/** The second line of a row: hidden, the distance in your dimension, or the name of the other dimension.
 *  @param {BookEntry} item @param {string} dimensionId @param {{ x: number, y: number, z: number }|undefined} location */
function entryDetail(item, dimensionId, location) {
  if (item.hidden) return { translate: `${MENU}waypoint_hidden` };
  if (item.entry.dimension === dimensionId && location) {
    const distance = Math.round(Math.hypot(item.entry.x - location.x, item.entry.y - location.y, item.entry.z - location.z));
    return { translate: `${MENU}${distance === 1 ? 'waypoint_distance_one' : 'waypoint_distance'}`, with: [String(distance)] };
  }
  return dimensionName(item.entry.dimension);
}
/** @param {BookEntry} item */
function entryTag(item) {
  if (item.kind === 'death') return item.hidden ? TAGS.deathHidden : TAGS.death;
  return item.hidden ? TAGS.placeHidden : TAGS.place;
}

/** The translated name of a fixed button, for the plain list the game shows without the resource pack. @param {string} id */
function buttonName(id) {
  if (id.startsWith('style_')) return { translate: `${MENU}style_${id === 'style_atlas' ? 'minimap' : id.slice(6)}` };
  if (id.startsWith('color_')) return { translate: `${MENU}${id}` };
  if (id === 'minimap' || id === 'tint' || id === 'marks_reset') return { translate: `${MENU}${id}` };
  if (id === 'add_here') return { translate: `${MENU}waypoint_add` };
  if (id === 'confirm' || id === 'cancel') return { translate: `${BOOK}ask_${id}` };
  if (SETTINGS_SWITCHES.includes(id)) return { translate: `${BOOK}switch.${id}` };
  return { translate: `${BOOK}button.${id}` };
}

/**
 * Every button of the book, in the order of BUTTONS and then the entries. Each text starts with its state tag; the icon layer and the
 * pointer to the player are plain text (`overlay`, `pointer`). `question`: the question the book asks over its page (a message); its
 * two answers show with it.
 * `home`: the map is centred on the player (the button back to them hides); `me`: the tag of the player's marker in its middle;
 * `settings`: what the Settings page shows (its buttons' tags).
 * @param {{ overlay?: string, pointer?: string, me?: string, home?: boolean, question?: any, view: BookView, entries: BookEntry[], placesFull: boolean,
 *   dimensionId: string, location?: { x: number, y: number, z: number }, settings?: SettingsState }} state
 * @returns {Array<{ text: string | { rawtext: object[] }, icon?: string }>}
 */
export function bookButtons(state) {
  const tagOf = id => {
    if (id === 'home') return state.home === false ? TAGS.plain : TAGS.picked;
    if (id === 'add_here') return state.placesFull ? TAGS.locked : TAGS.plain;
    // The places page shows its empty notes from these two tags.
    if (id === 'manage') return `${TAGS.plain}${state.entries.some(item => item.kind === 'place') ? '' : TAGS.noPlaces}${state.entries.some(item => item.kind === 'death') ? '' : TAGS.noDeaths}`;
    // The answers show only with a question (the pack reads the question's tag).
    if (id === 'confirm' || id === 'cancel') return state.question ? TAGS.ask : TAGS.plain;
    if (SETTING_BUTTONS.includes(id)) return settingTag(state.settings, id);
    return TAGS.plain;
  };
  const buttons = BUTTONS.map(id => id === 'overlay' ? { text: state.overlay || ' ' }
    : id === 'pointer' ? { text: state.pointer || ' ' }
    : id === 'me' ? { text: state.me || ' ' }
    : id === 'question' ? { text: state.question ? { rawtext: [{ text: TAGS.ask }, state.question] } : ' ' }
    : { text: { rawtext: [{ text: tagOf(id) }, buttonName(id)] } });
  // Every slot up to the last one used: an empty slot before it (no places, some deaths) is blank buttons the pack never shows.
  const bySlot = new Map(state.entries.map(item => [item.slot, item]));
  const last = Math.max(-1, ...bySlot.keys());
  for (let slot = 0; slot <= last; slot++) {
    const item = bySlot.get(slot);
    buttons.push(...(item ? entryButtons(item, state.dimensionId, state.location) : ENTRY_PARTS.map(() => ({ text: ' ' }))));
  }
  return buttons;
}

/** The buttons of one place or death, in the order of ENTRY_PARTS, each starting with its tag: its row (its name, a second line
 *  with the distance, its dimension or Hidden, and its picture), then teleport, hide or show, and delete, each with a short line of
 *  what it does: the pack draws them as icons and shows that line on hover (0.8.3.36), and the game lists them by it without the
 *  resource pack. @param {BookEntry} item @param {string} dimensionId @param {{ x: number, y: number, z: number }|undefined} location */
export function entryButtons(item, dimensionId, location) {
  const tag = { text: entryTag(item) };
  return [
    { text: { rawtext: [tag, entryName(item), { text: '\n' }, entryDetail(item, dimensionId, location)] }, icon: entryIcon(item) },
    { text: { rawtext: [tag, { translate: `${BOOK}entry_teleport` }] } },
    { text: { rawtext: [tag, { translate: `${BOOK}entry_${item.hidden ? 'show' : 'hide'}` }] } },
    { text: { rawtext: [tag, { translate: `${BOOK}entry_delete` }] } },
  ];
}

/** The two lists of the places page as messages (0.8.3.37), for the new place's card to draw behind it: each place or death on a
 *  line with its distance or dimension, or the page's empty note. @param {BookEntry[]} entries @param {string} dimensionId
 *  @param {{ x: number, y: number, z: number }|undefined} location @returns {{ places: { rawtext: object[] }, deaths: { rawtext: object[] } }} */
export function placesPageText(entries, dimensionId, location) {
  const list = (kind, empty) => {
    const items = entries.filter(item => item.kind === kind);
    if (!items.length) return { rawtext: [{ translate: `${BOOK}${empty}` }] };
    return { rawtext: items.flatMap((item, i) => [...(i ? [{ text: '\n\n' }] : []), entryName(item), { text: '\n' }, entryDetail(item, dimensionId, location)]) };
  };
  return { places: list('place', 'places_empty'), deaths: list('death', 'deaths_empty') };
}

/** The translated name of a dimension id (the three of the game; any other is its id without the namespace). @param {string} dimension */
export function dimensionName(dimension) {
  const id = dimension.split(':').pop() ?? dimension;
  return ['overworld', 'nether', 'the_end'].includes(id) ? { translate: `${MENU}dimension_${id}` } : { text: id };
}

/** What a selected button asks for, or undefined (the icon layer, an index past the list, a cancelled form).
 * @param {number|undefined} selection @param {BookEntry[]} entries */
export function bookAction(selection, entries) {
  if (!Number.isInteger(selection) || /** @type {number} */ (selection) < 0) return undefined;
  const index = /** @type {number} */ (selection);
  if (index >= ENTRY_START) {
    const slot = Math.floor((index - ENTRY_START) / ENTRY_PARTS.length), part = ENTRY_PARTS[(index - ENTRY_START) % ENTRY_PARTS.length];
    const entry = entries.find(item => item.slot === slot);
    return entry ? { kind: 'entry', entry, part } : undefined;
  }
  const id = BUTTONS[index];
  if (id === undefined || id === 'overlay' || DISPLAY_ONLY.includes(id)) return undefined;
  if (MAP_CONTROLS.includes(id)) return { kind: 'map', id };
  if (SETTING_BUTTONS.includes(id)) return { kind: 'setting', id };
  return { kind: id };
}

/** The tab the book goes to after an action: the map after moving it or picking a place's row, the Settings page after one of its
 * buttons, the places otherwise. @param {{ kind: string, part?: string } | undefined} action */
export function tabAfter(action) {
  if (!action) return TAB.map;
  if (action.kind === 'map' || (action.kind === 'entry' && action.part === 'row')) return TAB.map;
  if (action.kind === 'setting') return TAB.settings;
  return TAB.places;
}

// ---------------------------------------------------------------- the Settings page (a page of the book since 0.8.3.41)
/** What the Settings page shows of a player (settings-page.js stateOf). The defaults are the add-on's own.
 *  @typedef {{ minimap: boolean, layers: Record<string, boolean>, tint: boolean, canTint: boolean, style: string, color: string,
 *    compass?: Record<string, boolean> }} SettingsState */
/** @param {SettingsState} state @param {string} id whether a switch of the page is on */
export function switchState(state, id) {
  if (id === 'minimap') return state.minimap === true;
  if (id === 'tint') return state.tint === true;
  if (COMPASS_SWITCH_IDS.includes(id)) return state.compass?.[COMPASS_KEYS[id]] === true;
  return state.layers?.[id] === true;
}
/** The state tag of a button of the Settings page: a switch on or off (and locked, the world tint for anyone but a game director), a
 *  style or a colour picked or not. @param {SettingsState | undefined} state @param {string} id */
function settingTag(state, id) {
  if (!state) return TAGS.plain;
  if (SETTINGS_SWITCHES.includes(id)) return `${switchState(state, id) ? TAGS.on : TAGS.off}${id === 'tint' && !state.canTint ? TAGS.locked : ''}`;
  if (id.startsWith('style_')) return state.style === id.slice(6) ? TAGS.picked : TAGS.plain;
  if (id.startsWith('color_')) return state.color === id.slice(6) ? TAGS.picked : TAGS.plain;
  return TAGS.plain;
}
/** The title of a small form drawn as a card over the book (ui/atlas_book.json coords_screen, place_screen): its route (COORDS_ROUTE
 *  or PLACE_ROUTE) and its heading.
 *  @param {string | { translate: string, with?: any } | { text: string }} heading @param {string} route @returns {{ rawtext: object[] }} */
export function cardTitle(heading, route) {
  return { rawtext: [{ text: route }, typeof heading === 'string' ? { text: heading } : heading] };
}
