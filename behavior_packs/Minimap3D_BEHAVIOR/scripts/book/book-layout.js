// The Atlas book's form layout, shared by the script and the UI generator (tools/book/build-ui.mjs), so the resource pack places
// every button by the same index the script gives it. Pure: no game imports.
//
// One ActionFormData is the whole book:
//   title   BOOK_ROUTE + the tab it opens on (one ASCII digit, four bytes in all) + the info card text
//   body    the map's glyph rows (the same payload as the large map of 0.8.3.22)
//   button 0 the icon layer drawn over the terrain (the player's locator), never shown as a button
//   then the fixed controls of BUTTONS, in this order, and from ENTRY_START the saved places and deaths (ENTRY_PARTS each)
// The tabs and the map's magnifier are toggles browsed on the client without closing the form. A click on a control closes the
// form (the game closes a server form on every button) and the script shows the book again on the tab of that control. The
// Settings tab is a page of the same book since 0.8.3.41 (it was a custom form of its own from 0.8.3.30): its switches, styles,
// colours and reset are buttons of the form (SETTING_BUTTONS), so a ribbon is the book's own and goes where it says (the custom form's
// ribbons were submit buttons over unseen marks, and no mark ever arrived: every ribbon and Apply went to the map).

/** The lang key prefixes of the book's texts: the menu's (shared with the commands' window of earlier builds) and the book's own. */
export const MENU = 'icedfox_atlas.menu.';
export const BOOK = 'icedfox_atlas.book.';

/** The title prefix the router reads ("AB:" plus the tab digit: exactly four ASCII bytes). */
export const BOOK_ROUTE = 'AB:';
/** The book's tabs, in the order of their ribbons. The index is the digit after BOOK_ROUTE. */
export const TABS = Object.freeze(['map', 'places', 'settings']);
export const TAB = Object.freeze({ map: 0, places: 1, settings: 2 });

/** The four-byte route of a tab. @param {number} tab */
export function bookRoute(tab) {
  if (!Number.isInteger(tab) || tab < 0 || tab >= TABS.length) throw new Error('Invalid book tab');
  return `${BOOK_ROUTE}${tab}`;
}

// Invisible state tags at the start of a button's text: formatting codes the label never draws. The pack tests whether the
// text contains one (`(not ((#form_button_text - tag) = #form_button_text))`). A saved name can never form one: places.js drops
// every section sign from a name. The hidden entries end in dark grey instead of a reset, so their rows read dimmed.
export const TAGS = Object.freeze({
  off: '§2§0§r',
  on: '§2§1§r',
  locked: '§2§2§r',
  picked: '§2§3§r',
  plain: '§2§4§r',
  place: '§2§5§r',
  placeHidden: '§2§6§8',
  death: '§2§7§r',
  deathHidden: '§2§8§8',
  noPlaces: '§2§9§r',
  noDeaths: '§2§a§r',
  ask: '§2§b§r',
  // The player's marker and the arrows to them in the minimap's vanilla look (HUD styles vanilla and vanilla_round): the white arrow.
  vanillaLook: '§2§c§r',
});

export const HUD_STYLE_IDS = Object.freeze(['vanilla', 'vanilla_round', 'atlas']);
export const HUD_COLOR_IDS = Object.freeze(['default', 'auto', 'white', 'red', 'orange', 'yellow', 'lime', 'green', 'aqua', 'blue', 'purple', 'pink']);
/** The per-player switches of the Settings tab, in the order of their rows. `tint` is the world's biome tint (game directors only). */
export const SWITCH_IDS = Object.freeze(['minimap', 'mobs', 'places', 'deaths', 'pins', 'beams', 'tint']);
/** The compass's switches, on the right page: the compass bar, the coordinates under it, and the biome and time line under the
 *  minimap (compass/controller.js `bar`, `coords`, `info`). */
export const COMPASS_SWITCH_IDS = Object.freeze(['compass', 'coords', 'info']);
/** The compass's own key of each of its switches. */
export const COMPASS_KEYS = Object.freeze({ compass: 'bar', coords: 'coords', info: 'info' });
/** The switches of the Settings page, in the order of their rows: the minimap's, then the compass's. */
export const SETTINGS_SWITCHES = Object.freeze([...SWITCH_IDS, ...COMPASS_SWITCH_IDS]);
/** The buttons of the Settings page: a switch per setting, a HUD style, a border colour, and the marks reset. A click applies it at
 *  once and the book shows the page again. */
export const SETTING_BUTTONS = Object.freeze([...SETTINGS_SWITCHES, ...HUD_STYLE_IDS.map(id => `style_${id}`), ...HUD_COLOR_IDS.map(id => `color_${id}`), 'marks_reset']);

/** Every fixed button, by index. The pack and the script read this same list, so the order may change between versions.
 *  The map's arrows, its + and - and its centre button are gone since 0.8.3.28: the map is dragged and zoomed on the client. The
 *  map always shows everything explored (0.8.3.38: the button back to it went, the user never wanted it); `search` moves it to
 *  coordinates. The Settings page's buttons close the list (SETTING_BUTTONS). */
export const BUTTONS = Object.freeze([
  'overlay',
  'search', 'home', 'pan_n', 'pan_e', 'pan_s', 'pan_w', 'pan_ne', 'pan_se', 'pan_sw', 'pan_nw',
  'add_here',
  'manage',
  'pointer', 'me',
  'question', 'confirm', 'cancel',
  ...SETTING_BUTTONS,
]);
/** The fixed buttons the pack only reads (their state tags), never draws as buttons: `manage` carries the empty notes of the two
 *  lists since 0.8.3.34, when a place's own card (opened from its row) took over editing it; `pointer` the arrow to the player at
 *  the map's edge when the map does not show them as it opens (player-pointer.js, 0.8.3.35); `me` the player's own marker, drawn at
 *  the middle of the map while it is centred on them (0.8.3.39), the tag of their heading; `question` the question the book asks
 *  over its page (0.8.3.37: deleting a place, resetting the marks), answered with `confirm` and `cancel`, which show only with it.
 *  (The gold arrows over the ground of 0.8.3.37 went in 0.8.3.38: the user found them too many.) */
export const DISPLAY_ONLY = Object.freeze(['manage', 'pointer', 'me', 'question']);
/** The tag of the player's heading on the `me` button (an index of player-pointer.js POINTER_DIRECTIONS). @param {number} direction */
export const meTag = direction => `§4§${direction}§r`;
/** The map's moves (0.8.3.39: the map has no end; the user found no way past the edge of the one frame): a compass letter at the
 *  middle of each edge of the map moves it half a frame that way, north, east, south, west; past the terrain on a level's drag surface
 *  the side beyond each edge and the corner beyond each corner do too (2026-11-18), the corners half a frame both ways. */
export const PAN_STEPS = Object.freeze({ pan_n: [0, -1], pan_e: [1, 0], pan_s: [0, 1], pan_w: [-1, 0],
  pan_ne: [1, -1], pan_se: [1, 1], pan_sw: [-1, 1], pan_nw: [-1, -1] });
/** The moves only the drag surface draws (its corners): the window's edges have a compass letter for the four others. */
export const CORNER_STEPS = Object.freeze(['pan_ne', 'pan_se', 'pan_sw', 'pan_nw']);
/** The scale of the map the book opens on is the one that holds everything explored round the player, at most this many blocks a
 *  cell (0.8.3.39: one frame for all of it put a far trip at -20 000 at dozens of blocks a cell; what lies farther is reached by
 *  moving the map). */
// Minimap 3D & Compass opens it close in: at four blocks a cell the relief read as flat in game, and at one block a cell
// (288 blocks across) the land the player had walked lay past the frame's edge and the drag stopped there (2026-11-13). Two blocks a cell
// holds 576 blocks round the player with the relief standing; the zoom bar and the compass letters at the edges reach farther.
export const HOME_MAX_SCALE = 2;

/** The title prefixes of the book's two small custom forms, drawn field by field as cards (0.8.3.33): the coordinates of the map's
 *  search (two text fields) and a new place (its name, then its icon as a dropdown whose options are PLACE_ICONS ids). Every custom
 *  form of the book is drawn by the pack field by field; none goes through the game's generic
 *  field factory (server_form.generated_contents), which drew the Settings page's toggles the moment the game closed. */
export const COORDS_ROUTE = 'AK:';
export const PLACE_ROUTE = 'AW:';
/** The coordinates' card starts with this many labels (0.8.3.35): the map's terrain rows and its icon layer, which the pack draws
 *  behind the card (tools/book/ui/map.mjs card_map); its X and Z fields follow them. */
export const MAP_LABELS = 2;
/** The new place's card starts with this many labels (0.8.3.37): the two lists of the places page, which the pack draws behind the
 *  card (tools/book/ui/cards.mjs places_backdrop); its name and icon fields follow them. */
export const PLACE_LABELS = 2;
/** Every custom form route the pack draws itself; the game's own custom form shows for any other title. */
export const CUSTOM_ROUTES = Object.freeze([COORDS_ROUTE, PLACE_ROUTE]);
/** The index of a fixed button. @param {string} id */
export function buttonIndex(id) {
  const index = BUTTONS.indexOf(id);
  if (index < 0) throw new Error(`Unknown book button ${id}`);
  return index;
}
/** The first button of the saved places and deaths. Each list has rows of its own (0.8.3.35): the places from slot 0, the deaths
 *  from slot PLACE_SLOTS (atlas/places.js PLACE_LIMIT and DEATH_LIMIT), so each page of the book draws only its own rows. */
export const ENTRY_START = BUTTONS.length;
export const PLACE_SLOTS = 32;
export const DEATH_SLOTS = 8;
export const ENTRY_SLOTS = PLACE_SLOTS + DEATH_SLOTS;
/** Every entry is these buttons, in this order (0.8.3.35, the user's video of 0.8.3.34): its row, which shows it on the map, and
 *  the icons at the row's right end, teleport, hide or show, and delete, so nothing needs the place's own card. */
export const ENTRY_PARTS = Object.freeze(['row', 'teleport', 'visibility', 'delete']);
/** The button of one part of the entry in `slot`. @param {number} slot @param {string} part */
export function entryButtonIndex(slot, part) {
  const at = ENTRY_PARTS.indexOf(part);
  if (!Number.isInteger(slot) || slot < 0 || slot >= ENTRY_SLOTS || at < 0) throw new Error('Invalid entry button');
  return ENTRY_START + slot * ENTRY_PARTS.length + at;
}

/** The controls of the map tab: the tab the book comes back on after each one. `home` brings the map back to the player; it shows
 *  only while the map is moved elsewhere (its tag is `picked` while it is on them). */
export const MAP_CONTROLS = Object.freeze(['search', 'home', ...Object.keys(PAN_STEPS)]);

/** Blocks per map cell at each zoom level, closest first. The widest level, ZOOM_ALL, fits everything explored instead. */
export const ZOOM_SCALES = Object.freeze([1, 2, 4, 8, 16]);
export const ZOOM_ALL = ZOOM_SCALES.length;
/** One block per cell: the finest the minimap's exploration holds. */
export const DEFAULT_ZOOM = 0;
/** The book's map frame is this many cells across and down. 288 since 0.8.3.36 (192 until then): 2.25 times the cells, so the
 *  view of everything explored is drawn at fewer blocks a cell (the user asked for twice the pixels; their world went from 3
 *  blocks a cell to 2). */
export const MAP_SIDE = 288;
/** The zoom of the map, on the client: the font scales of its levels, each 1.5 times the last. Each level is a terrain label of its
 *  own, shown exactly by the zoom bar's notch picked (0.8.3.40: no mouse wheel); nothing is sent to the script, so zooming
 *  never closes the book. Every level has its seam copy again (0.8.3.36: without it the two far levels of 0.8.3.35 showed thin
 *  lines between the columns). The scales are those of 0.8.3.35 times 192/288, so the frame is drawn the same size with smaller
 *  cells. (The native crashes of 0.8.3.30-33 came from the Settings page's option pictures, not from the labels.) */
export const LENS_SCALES = Object.freeze([0.09, 0.13, 0.2, 0.3, 0.45, 0.68]);
/** The book opens on this level; a level farther away (0.8.3.37, the user asked to zoom out further) shows the whole frame small. */
export const DEFAULT_LENS = 2;

/** The game's own pictures of the place icons and of a death (0.8.3.33), for the book's rows, its cards and the icon chooser,
 *  the same as the map's markers (atlas/place-icons.js): the oak door for home (the red bed is the respawn point), the chest, the
 *  nether star, the diamond, the heart, a sign for a mark, the iron pickaxe for a mine, the wheat for a farm, the village bell,
 *  the nether portal (0.8.3.35), a bone for a death. In the order of atlas/places.js PLACE_ICONS, then the death. */
export const PLACE_PICTURES = Object.freeze({ home: 'textures/items/door_wood', chest: 'textures/blocks/chest_front', star: 'textures/items/nether_star',
  diamond: 'textures/items/diamond', heart: 'textures/ui/heart_new', mark: 'textures/items/sign', mine: 'textures/items/iron_pickaxe',
  farm: 'textures/items/wheat', village: 'textures/items/villagebell', portal: 'textures/blocks/portal_placeholder', death: 'textures/items/bone' });
