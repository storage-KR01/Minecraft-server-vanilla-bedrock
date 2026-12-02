// One Atlas book per player: the map, the places and the settings, in one server form that the resource pack draws as
// an open book (ui/atlas_book.json). The game closes a server form on every button, so every click is one round: apply what it
// asks, then show the book again on the tab of that control. The map has no end (0.8.3.39): it opens centred on the player, at the
// scale that holds what they explored round them, and searching for coordinates, showing a place, the compass letters at its edges
// and the button back to the player show it round another point, each captured once and kept (frame-cache.js). The small forms
// are cards over the book (book-cards.js), the Settings page a page of the book whose buttons apply at once (settings-page.js)
// and the frames a cache of their own (frame-cache.js). Camera and walking are locked for the whole session, as the minimap's menu
// does, so the mouse never turns the player in the moment between two forms, and the HUD draws the book's cover under the forms
// (notices.js cover), so that moment shows the book and not the world. All game access is injected, so the rounds are tested
// without the game.
import { BOOK, MAP_SIDE, PAN_STEPS, TAB, TAGS, buttonIndex, meTag } from './book-layout.js';
import { bookAction, bookButtons, bookEntries, bookInfo, bookTitle, initialView, isHome, movedView, overviewOf, panTarget, placesPageText, scaleOf,
  tabAfter } from './book-view.js';
import { LOCATOR, OCTANTS, octant } from '../atlas/wire.js';
import { hudStyle } from '../atlas/style.js';
import { visibleMarkers } from './book-settings.js';
import { createBookCards } from './book-cards.js';
import { createFormTools } from './form-show.js';
import { cancelledCapture, createFrameCache } from './frame-cache.js';
import { shiftFrame } from './frame-shift.js';
import { createSettingsPage } from './settings-page.js';
import { decorateMap } from '../map/map-markers.js';
import { bookOverlay } from './book-overlay.js';
import { POINTER_DIRECTIONS, pointerText } from './player-pointer.js';

export { SHOW_ATTEMPTS } from './form-show.js';
export { FRAME_CACHE, FRAME_FRESH, FRAME_STALE } from './frame-cache.js';
/** A session ends by itself after this many rounds (a safety net: every round needs a click). */
export const MAX_ROUNDS = 500;
export { MAP_SIDE };
/** A piece of the book's work that takes this long or more is told to the log (the start probe's threshold). */
export const SLOW_MS = 40;
/** The script time of a capture's sections (map/overview.js `timing`), for the log of a slow frame.
 *  @param {{ chunks: number, assembly: number, terrain: number, ticks: number }|undefined} timing */
const timingText = timing => (timing ? ` (script: chunks ${Math.round(timing.chunks)}, assembly ${Math.round(timing.assembly)}, terrain ${
  Math.round(timing.terrain)} ms; ${timing.ticks} ticks${timing.longest === undefined ? '' : `; longest tick ${Math.round(timing.longest)} ms, in ${timing.longestPhase}`})` : '');
/** The book opens again this many ticks after a teleport, once the player stands where they landed and the minimap has read the
 *  layer there: it reads the player's origin every 10 ticks (atlas/minimap.js ORIGIN_TICKS), and a capture of the old layer was
 *  cancelled the moment it did (it waited 3 ticks, and the book closed with "failed"). */
export const TELEPORT_TICKS = 12;
/** How many times a capture cancelled under the player (their minimap's layer or their dimension changed while it ran) is tried
 *  again, round them as they are then, before the book gives up. */
export const CAPTURE_RETRIES = 3;

/**
 * @param {object} deps
 * @param {{ runTimeout: (fn: () => void, ticks: number) => unknown, currentTick: number }} deps.system
 * @param {{ ActionFormData: any, ModalFormData: any, MessageFormData: any }} deps.forms
 * @param {(player: any, request: { focus?: { x: number, z: number }, scale?: number, dimensionId: string, layerY: number }) => Promise<any>} deps.capture
 *   the terrain frame of a view: `{ rows, bounds, knownChunks, readFailures }`, without markers or the player
 * @param {any} deps.atlas the shared minimap runtime (markers, entityMarkers, refreshMarkers, minimap.layerOf)
 * @param {any} deps.places atlas/places.js
 * @param {any} deps.settings see settings-page.js
 * @param {{ mapLayers: (player: any) => Record<string, boolean>, setMapLayer: (player: any, id: string, on: boolean) => boolean }} deps.layers
 * @param {(player: any, target: { location: { x: number, y: number, z: number }, dimensionId: string }) => void} [deps.teleport]
 * @param {(player: any, at: { x: number, z: number }) => Promise<boolean>} [deps.land] a teleport onto the ground at typed coordinates (land.js)
 * @param {{ acquire: (player: any, categories: readonly any[]) => boolean, release: (player: any) => void }} [deps.inputLock]
 * @param {readonly any[]} [deps.lockedInputs]
 * @param {(player: any) => string | undefined} [deps.biomeOf]
 * @param {(player: any, place: any) => void} [deps.onPlaceSaved] after a place is saved here (the HUD notice of 0.8.3.27)
 * @param {(scope: string, error: unknown) => void} [deps.report]
 * @param {() => number} [deps.now] the wall clock in milliseconds, to time the book's work (0.8.3.35)
 * @param {ReturnType<typeof import('./frame-store.js').createFrameStore>} [deps.persist] keeps the map round each player between sessions
 * @param {(line: string) => void} [deps.log] where a slow round of the book is told (the content log)
 * @param {(player: any, shown: boolean, message?: any) => void} [deps.cover] shows or hides the book's cover on the HUD, with an
 *   optional line of text on it (notices.js)
 * @param {(view: any) => boolean} [deps.shadowsOf] whether a view is drawn with the sun's shadows now (atlas/light-phase.js): a frame kept from
 *   the other light is served at once and captured again (frame-cache.js)
 */
export function createBookSessions({ system, forms, capture, atlas, places, settings, layers, inputLock, lockedInputs = [],
  teleport = () => { throw new Error('No teleport'); }, land = async () => false, biomeOf = () => undefined, onPlaceSaved = () => {}, report = () => {},
  now = () => Date.now(), log = () => {}, cover = () => {}, persist, shadowsOf }) {
  /** Times `work` and tells the log when it took SLOW_MS or more: the book's own work, to find what makes a tick heavy. */
  const timed = (what, work) => {
    const started = now(), result = work();
    const spent = now() - started;
    if (spent >= SLOW_MS) log(`book ${what}: ${spent} ms`);
    return result;
  };
  /** @param {number} ticks @returns {Promise<void>} */
  const afterTicks = ticks => new Promise(resolve => system.runTimeout(resolve, ticks));
  /** @type {Set<string>} */
  const open = new Set();
  const { valid, tell, show } = createFormTools({ system });
  const frames = createFrameCache({ system, capture, report, persist, log, now, shadowsOf });
  const cards = createBookCards({ forms, show, tell, places, atlas, teleport, onPlaceSaved, report });
  const settingsPage = createSettingsPage({ tell, settings, layers, atlas, report });
  /** @param {any} player */
  const layerOf = player => atlas.minimap.layerOf(player);

  /** The book for one round: the frame with the markers of this moment, the info card and every button; and the map's text (the
   *  terrain rows and the icon layer), which the coordinates' card shows behind it. `question`: a question asked over the page.
   *  A map centred on the player shows their marker in its middle; a map moved elsewhere says where its middle is. */
  function bookForm(player, tab, view, frame, entries, question) {
    const dimensionId = view.dimensionId, location = player.location;
    const home = isHome(view), centre = home ? undefined : view.center;
    const playerLayers = layers.mapLayers(player);
    let saved = [], entities = [];
    try { saved = atlas.markers(player) ?? []; } catch (error) { report('book markers', error); }
    try { if (playerLayers.mobs) entities = atlas.entityMarkers(player) ?? []; } catch (error) { report('book entities', error); }
    // The mobs stay in the terrain; the places and deaths are drawn without their badge in the icon layer over it (0.8.3.35).
    const shown = visibleMarkers(playerLayers, saved, entities);
    const pictured = marker => marker.stamp === 'place' || marker.stamp === 'death-x';
    const rows = decorateMap({ rows: frame.rows, bounds: frame.bounds, dimensionId, layerY: view.layerY,
      markers: shown.filter(marker => !pictured(marker)), compact: true });
    let yaw;
    try { yaw = player.getRotation().y; } catch { /* no heading: the neutral player glyph */ }
    // The player in the look of their own minimap (2026-11-19, the user: "EL ICONO DEL MINIMAPA ES DIFERENTE QUE EL DEL LIBRO"): the
    // white arrow of the vanilla looks, the gold one of the atlas look, in the icon layer, the marker in the middle and the arrows to them.
    let vanilla = true;
    try { vanilla = hudStyle(player) !== 'atlas'; } catch { /* the default look */ }
    const look = vanilla ? TAGS.vanillaLook : '';
    // The player in the icon layer only while the marker in the middle does not show them (the map moved away from them): under the
    // marker it was a second arrow, larger than it at the closer zooms (2026-11-19, "Deberían ser del mismo tamaño").
    const overlay = bookOverlay({ bounds: frame.bounds, markers: shown.filter(pictured), player: home ? undefined : { x: location.x, z: location.z }, yaw, vanilla });
    const pointed = pointerText({ bounds: frame.bounds, player: { x: location.x, z: location.z } });
    const pointer = pointed === ' ' ? pointed : look + pointed;
    const me = home && Number.isFinite(yaw) ? look + meTag(POINTER_DIRECTIONS.indexOf(LOCATOR[OCTANTS[octant(yaw)]])) : home ? look + meTag(POINTER_DIRECTIONS.indexOf('n')) : ' ';
    const info = bookInfo({ location, biome: biomeOf(player), bounds: frame.bounds, view, centre });
    const buttons = bookButtons({ overlay, pointer, me, home, question, view, entries, placesFull: places.readPlaces(player).length >= places.PLACE_LIMIT,
      dimensionId, location, settings: settingsPage.stateOf(player) });
    const body = rows.join('\n');
    const form = new forms.ActionFormData().title(bookTitle(tab, info)).body(body);
    for (const button of buttons) {
      if (button.icon) form.button(button.text, button.icon); else form.button(button.text);
    }
    return { form, map: { rows: body, overlay } };
  }

  /** @param {any} player @param {{ tab?: number }} options */
  async function run(player, { tab = TAB.map } = {}) {
    const here = () => ({ dimensionId: player.dimension.id, layerY: layerOf(player), x: player.location.x, z: player.location.z });
    /** The map round the player as they are now (0.8.3.39: the book opens centred on them, the map has no end). */
    const homeView = () => overviewOf(initialView(here()));
    let view = homeView();
    /** Whether the player is in another dimension than the view: the map starts again round them there. (The layer is checked only
     *  after a teleport: switching the minimap off and on in Settings changed it, and the map was captured again.) */
    const moved = () => { try { return view.dimensionId !== player.dimension.id; } catch { return false; } };
    /** The frame of the view, the frame as shown (the map round the player moved so they are in its middle), and the scale the map
     *  opened at, which a map moved elsewhere keeps. */
    let frame, shown, scale, locked = false, first = true, covered = false;
    const lock = () => { if (!locked && inputLock && lockedInputs.length) locked = inputLock.acquire(player, lockedInputs); };
    /** The book's cover on the HUD (0.8.3.38), from the first form on: the moment between two forms shows the book, not the world. */
    const coverUp = message => { covered = true; cover(player, true, message); };
    const entriesNow = () => bookEntries({ places: places.readPlaces(player), deaths: places.readDeaths(player) });
    /** Moves the map to a point at the scale it opened at, or back round the player (undefined). Each point is a frame of its own,
     *  captured once and kept (frame-cache.js). @param {{ x: number, z: number } | undefined} point */
    const moveTo = point => {
      view = point ? movedView(view, point, scale ?? scaleOf(view) ?? 1) : homeView();
      frame = undefined; shown = undefined;
    };
    /** The frame as shown: round the player, it is moved so they stand in its middle (a frame kept from a little earlier was
     *  captured where they were then). */
    const display = () => (isHome(view) ? shiftFrame(frame, player.location) : frame);
    /** The frame of the view, read when there is none (or the player changed dimension). @returns {Promise<boolean>} */
    async function ensureFrame() {
      if (moved()) { view = homeView(); frame = undefined; shown = undefined; }
      if (frame) { shown ??= display(); return true; }
      // A capture the player waits for is said: in chat before the book first shows, on its cover after. A kept frame says nothing.
      const preparing = { translate: `${BOOK}preparing_all` };
      const waits = !frames.ready(player, view);
      if (waits && covered) coverUp(preparing); else if (waits) tell(player, preparing);
      // The frame is read over several ticks; its whole time (with the ticks between its steps) goes to the log when long.
      const started = now();
      for (let attempt = 0; ; attempt++) {
        try { frame = await frames.frameOf(player, view); break; }
        catch (error) {
          // The minimap's layer or the dimension changed under the capture (right after a teleport, say): once the minimap has read
          // where the player is, the map round them there. Anything else, or a change that never settles, closes the book; a player
          // who left (their capture is cancelled too) is not told.
          if (!cancelledCapture(error) || attempt >= CAPTURE_RETRIES) throw error;
          if (!valid(player)) return false;
          await afterTicks(TELEPORT_TICKS);
          if (!valid(player)) return false;
          view = homeView();
        }
      }
      const spent = now() - started;
      if (spent >= SLOW_MS) log(`book frame (${isHome(view) ? 'round the player' : 'moved'}): ${spent} ms over its ticks${timingText(frame?.timing)}`);
      if (waits && covered) coverUp();
      if (!valid(player)) return false;
      if (isHome(view) || scale === undefined) scale = frame.bounds.scale;
      shown = display();
      if (first && !frame.knownChunks && isHome(view)) tell(player, { translate: `${BOOK}nothing_explored` });
      if (frame.readFailures) tell(player, { translate: `${BOOK}read_failures` });
      return true;
    }
    /** Shows a form of the book, with its cover on the HUD under it from the first one on. @param {any} form */
    const showBook = form => { if (!covered) coverUp(); return show(form, player); };
    /** The book's own question over a page of it (0.8.3.37: the user asked for the question over the book, not the game's grey
     *  dialog over an empty one): the same book, its page as it is, the question and its two answers on a card. Esc and the
     *  cancel answer say no. @param {number} on the tab it is asked on @param {any} question @returns {Promise<boolean>} */
    async function ask(on, question) {
      if (!await ensureFrame()) return false;
      const { form } = bookForm(player, on, view, shown, entriesNow(), question);
      const response = await showBook(form);
      return !!response && !response.canceled && response.selection === buttonIndex('confirm');
    }
    const askOnPlaces = question => ask(TAB.places, question);
    /** The Teleport switch of the coordinates' card (0.8.3.41): the player lands on the ground there, and the book opens again on
     *  the map round them. @param {{ x: number, z: number }} at */
    async function landThere(at) {
      let landed = false;
      try { landed = await land(player, at); } catch (error) { report('book teleport', error); }
      if (!valid(player)) return;
      tell(player, landed ? { translate: `${BOOK}search_teleported`, with: [String(Math.floor(at.x)), String(Math.floor(at.z))] }
        : { translate: `${BOOK}teleport_failed` });
      await afterTicks(TELEPORT_TICKS);
      tab = TAB.map;
      if (valid(player)) moveTo(undefined);
    }
    try {
      for (let round = 0; round < MAX_ROUNDS; round++) {
        if (!valid(player)) return;
        if (!await ensureFrame()) return;
        const entries = entriesNow();
        const { form, map } = timed('form (markers, icon layer, buttons)', () => bookForm(player, tab, view, shown, entries));
        lock();
        first = false;
        const response = await showBook(form);
        if (!response || response.canceled) return;
        const action = bookAction(response.selection, entries);
        tab = tabAfter(action);
        if (!action) continue;
        if (action.kind === 'map') {
          // The map has no end (0.8.3.39): going to coordinates, the compass letters at its edges (half a frame that way) and the
          // button back to the player each show the map round a point, captured once and kept.
          if (action.id === 'search') {
            const target = await cards.askCoordinates(player, view, map);
            if (target?.teleport) await landThere(target);
            else if (target) moveTo(target);
          } else if (action.id === 'home') moveTo(undefined);
          else if (PAN_STEPS[action.id]) moveTo(panTarget(view.center, action.id, shown.bounds));
        } else if (action.kind === 'entry') {
          // The row shows the place on the map; its icons teleport, hide or show, and delete (book-cards.js).
          if (action.part === 'row') {
            if (action.entry.entry.dimension !== view.dimensionId) { tell(player, { translate: `${BOOK}other_dimension` }); tab = TAB.places; }
            else moveTo(action.entry.entry);
          } else if (await cards.entryAction(player, action.entry, action.part, askOnPlaces) === 'teleported') {
            // The book opens again on the map, round the player where they landed (0.8.3.37: it closed after a teleport): the
            // teleport takes effect on a later tick. The map round them there is that layer's (and dimension's).
            await afterTicks(TELEPORT_TICKS);
            tab = TAB.map;
            if (valid(player)) moveTo(undefined);
          }
        } else if (action.kind === 'add_here') await cards.addHere(player, placesPageText(entries, view.dimensionId, player.location));
        else if (action.kind === 'setting') {
          // A button of the Settings page applies at once, and the page shows again (the reset asks first, over the page).
          if (action.id === 'marks_reset') await cards.resetMarks(player, question => ask(TAB.settings, question));
          else settingsPage.apply(player, action.id);
        }
      }
    } finally {
      if (locked) inputLock?.release(player);
      if (covered) cover(player, false);
    }
  }

  return {
    /** Opens the book on a tab (the map by default); a second call while one is open does nothing. @param {any} player
     *  @param {{ tab?: number }} [options] */
    async open(player, options) {
      if (!player || open.has(player.id)) return;
      open.add(player.id);
      try { await run(player, options); }
      catch (error) {
        report('book', error);
        tell(player, { translate: `${BOOK}failed` });
      } finally { open.delete(player.id); }
    },
    /** @param {string} playerId */
    forget(playerId) { frames.forget(playerId); },
  };
}
