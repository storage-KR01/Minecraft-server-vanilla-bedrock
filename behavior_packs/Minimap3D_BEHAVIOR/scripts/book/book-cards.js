// The book's small forms, drawn as cards over it (ui/atlas_book.json card_screen, coords_screen, place_screen): the coordinates of
// the search, a new place, the icons of a place's or death's row (teleport, hide or show, delete after asking) and the marks reset.
// Pure of game imports: forms, places, the teleport and the chat are injected.
import { BOOK, COORDS_ROUTE, MAP_LABELS, MENU, PLACE_LABELS, PLACE_ROUTE } from './book-layout.js';
import { cardTitle, entryName } from './book-view.js';
import { blockCentre } from './land.js';

/** @typedef {(question: any) => Promise<boolean>} Ask the book's question over its page: true for its confirm button */

/** The farthest coordinate the search takes, the edge of the game's world. */
const WORLD_EDGE = 30_000_000;
/** A typed coordinate: a whole number, nothing before or after it but blanks (Number.parseInt took "12abc" as 12, "1e5" as 1 and "-1.9" as -1).
 *  @param {unknown} value @returns {number} NaN for anything else */
export function parseCoordinate(value) {
  const typed = String(value ?? '').trim();
  return /^-?\d+$/.test(typed) ? Number(typed) : Number.NaN;
}

/** Where a teleport to a saved place or death lands: the middle of its block, in its dimension (places are stored floored).
 *  @param {{ x: number, y: number, z: number, dimension: string }} entry */
export function teleportTarget(entry) {
  const { x, z } = blockCentre(entry);
  return { location: { x, y: Math.floor(entry.y), z }, dimensionId: entry.dimension };
}

/**
 * @param {object} deps
 * @param {{ ActionFormData: any, ModalFormData: any, MessageFormData: any }} deps.forms
 * @param {(form: any, player: any) => Promise<any>} deps.show
 * @param {(player: any, message: any) => void} deps.tell
 * @param {any} deps.places atlas/places.js
 * @param {{ refreshMarkers: (player: any) => void }} deps.atlas
 * @param {(player: any, target: ReturnType<typeof teleportTarget>) => void} deps.teleport
 * @param {(player: any, place: any) => void} [deps.onPlaceSaved]
 * @param {(scope: string, error: unknown) => void} [deps.report]
 */
export function createBookCards({ forms, show, tell, places, atlas, teleport, onPlaceSaved = () => {}, report = () => {} }) {
  /** Coordinates to centre the map on, and whether to teleport there (the card's Teleport switch, 0.8.3.41); undefined when the card
   *  is closed or what was typed is not two coordinates. `map`: the terrain rows and the icon layer the book showed, sent as the
   *  form's first MAP_LABELS labels so the card is drawn over the map (0.8.3.35); the fields follow them.
   *  @param {any} player @param {any} view @param {{ rows: string, overlay: string }} [map] @returns {Promise<{ x: number, z: number, teleport: boolean } | undefined>} */
  async function askCoordinates(player, view, map) {
    const form = new forms.ModalFormData().title(cardTitle({ translate: `${BOOK}search_title` }, COORDS_ROUTE))
      .label(map?.rows || ' ').label(map?.overlay || ' ')
      .textField({ translate: `${BOOK}search_x` }, String(view.center.x), { defaultValue: String(view.center.x) })
      .textField({ translate: `${BOOK}search_z` }, String(view.center.z), { defaultValue: String(view.center.z) })
      .toggle({ translate: `${BOOK}search_teleport` }, { defaultValue: false })
      .submitButton({ translate: `${BOOK}search_go` });
    const result = await show(form, player);
    if (!result || result.canceled || !Array.isArray(result.formValues)) return undefined;
    const [x, z] = result.formValues.slice(MAP_LABELS, MAP_LABELS + 2).map(parseCoordinate);
    if (![x, z].every(Number.isSafeInteger) || Math.abs(x) > WORLD_EDGE || Math.abs(z) > WORLD_EDGE) {
      tell(player, { translate: `${BOOK}search_invalid` });
      return undefined;
    }
    return { x, z, teleport: result.formValues[MAP_LABELS + 2] === true };
  }

  /** Saves a place where the player stands, with a name and one of the place icons. `page`: the two lists of the places page as
   *  messages, sent as the form's first PLACE_LABELS labels so the card is drawn over the page it was opened from (0.8.3.37: the
   *  user saw the card over an empty book); the fields follow them. @param {any} player @param {{ places: any, deaths: any }} [page] */
  async function addHere(player, page) {
    const list = places.readPlaces(player);
    const full = { translate: `${MENU}waypoint_full`, with: [String(places.PLACE_LIMIT)] };
    if (list.length >= places.PLACE_LIMIT) { tell(player, full); return; }
    const icons = places.PLACE_ICONS;
    // The icon's options are its ids: the card draws each as the game's own picture of it (ui/atlas_book.json place_icon_option).
    const form = new forms.ModalFormData().title(cardTitle({ translate: `${MENU}waypoint_new` }, PLACE_ROUTE))
      .label(page?.places ?? ' ').label(page?.deaths ?? ' ')
      // Left empty, the place is saved without a name and shown under its icon's name, in the player's language (atlas/places.js placeName).
      .textField({ translate: `${MENU}waypoint_name` }, { translate: `${MENU}waypoint_name_hint` })
      .dropdown({ translate: `${MENU}waypoint_icon` }, [...icons], { defaultValueIndex: 0 })
      .submitButton({ translate: `${BOOK}save` });
    const result = await show(form, player);
    if (!result || result.canceled || !Array.isArray(result.formValues)) return;
    const [name, iconIndex] = result.formValues.slice(PLACE_LABELS);
    const { x, y, z } = player.location;
    const saved = places.addPlace(player, { x, y, z, dimension: player.dimension.id, icon: icons[Number(iconIndex)] ?? icons[0],
      label: typeof name === 'string' ? name : '' });
    if (!saved.ok) { tell(player, saved.reason === 'full' ? full : { translate: `${MENU}waypoint_unsaved` }); return; }
    atlas.refreshMarkers(player);
    tell(player, { translate: `${MENU}waypoint_added`, with: { rawtext: [places.placeName(saved.place), { text: places.describe(saved.place) }] } });
    onPlaceSaved(player, saved.place);
  }

  /** Hides or shows a place or death, or deletes it after asking (`ask`: the book's own question over its page, 0.8.3.37; the
   *  game's grey dialog until then). @param {any} player @param {any} item @param {'visibility'|'delete'} what @param {Ask} ask */
  async function change(player, item, what, ask) {
    const death = item.kind === 'death', kind = death ? 'death' : 'waypoint', named = { rawtext: [entryName(item)] };
    if (what === 'delete' && !await ask({ translate: `${MENU}waypoint_delete_body`, with: named })) return;
    const result = what === 'delete'
      ? (death ? places.removeDeath(player, item.entry, item.at) : places.removePlace(player, item.entry, item.at))
      : (death ? places.setDeathHidden(player, item.entry, !item.hidden, item.at) : places.setPlaceHidden(player, item.entry, !item.hidden, item.at));
    if (!result.ok) { tell(player, { translate: `${MENU}${kind}_${result.reason === 'missing' ? 'gone' : 'unsaved'}` }); return; }
    atlas.refreshMarkers(player);
    tell(player, { translate: `${MENU}${kind}_${what === 'delete' ? 'deleted' : item.hidden ? 'shown' : 'hid'}`, with: named });
  }

  /**
   * One of the icons at the right end of a place's or death's row (0.8.3.35; a card of its own until then): teleport there, hide or
   * show it, or delete it after asking. @param {any} player @param {import('./book-view.js').BookEntry} item
   * @param {'teleport'|'visibility'|'delete'} part @param {Ask} ask @returns {Promise<'teleported'|'places'>} what the book does next
   */
  async function entryAction(player, item, part, ask) {
    if (part === 'teleport') {
      try {
        teleport(player, teleportTarget(item.entry));
        tell(player, { translate: `${BOOK}teleported`, with: { rawtext: [entryName(item)] } });
        return 'teleported';
      } catch (error) {
        report('book teleport', error);
        tell(player, { translate: `${BOOK}teleport_failed` });
        return 'places';
      }
    }
    if (part === 'visibility' || part === 'delete') await change(player, item, part, ask);
    return 'places';
  }

  /** The marks reset of the minimap's menu, with its question (the book's own, `ask`): every saved place and death of the player
   *  goes. @param {any} player @param {Ask} ask */
  async function resetMarks(player, ask) {
    if (!await ask({ translate: `${MENU}reset_body` })) return;
    const { ok } = places.clearMarks(player);
    atlas.refreshMarkers(player);
    tell(player, { translate: `icedfox_atlas.map.${ok ? 'marks_reset' : 'marks_reset_failed'}` });
  }

  return { askCoordinates, addHere, entryAction, resetMarks };
}
