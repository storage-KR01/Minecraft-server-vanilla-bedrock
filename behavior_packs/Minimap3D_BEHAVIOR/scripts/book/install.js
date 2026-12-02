// The Atlas book in the add-on: the map, the places and the settings in one screen the resource pack draws as an open book
// (ui/atlas_book.json), with what it needs round it: the captures of its map and their caches, the HUD notices and the book's
// cover under its forms and the beams over the places. main.js installs it once, after the minimap runtime and
// the compass, and wires the Atlas item (book/item.js): the item opens the live map (atlas/live-map.js), sneaking it opens the book.
// The book's map is captured when the book opens, not kept ready in the background: those captures read every explored chunk again
// every few seconds and were the Watchdog's longest ticks in the content log (2026-11-13: 185-236 ms of script a frame, one of 2.5 s).
import { CommandPermissionLevel, InputPermissionCategory, MolangVariableMap, system, world } from '@minecraft/server';
import { ActionFormData, ModalFormData } from '@minecraft/server-ui';
import { captureExploredOverview } from '../map/overview.js';
import { createBookSessions } from './book-session.js';
import { MAP_SIDE, TAB } from './book-layout.js';
import { mapLayers, setMapLayer } from './book-settings.js';
import { createRasterCache } from './raster-cache.js';
import { createFrameStore } from './frame-store.js';
import { landAt } from './land.js';
import { installBeams } from './beams.js';
import { installNotices } from '../notice/notices.js';
import { installDiscoveries, placeSavedNotice } from '../notice/discoveries.js';
import { changeMinimap, minimapEnabled } from '../atlas/settings.js';
import { changeHudStyle, hudStyle } from '../atlas/style.js';
import { changeHudColor, hudColor } from '../atlas/color.js';
import { changeTint, tintEnabled } from '../atlas/tint.js';
import { LOG_TAG } from '../atlas/log.js';
import { snapshot } from '../atlas/snapshot.js';
import { counts as diagCounts, guard, quiet } from '../atlas/diag.js';
import { lightPhaseNow, sunShadows } from '../atlas/light-phase.js';

/** Camera and walking are locked while the book is open, so the mouse never turns the player between two of its forms. */
const LOCKED_INPUTS = Object.freeze([InputPermissionCategory.Camera, InputPermissionCategory.Jump,
  InputPermissionCategory.MoveForward, InputPermissionCategory.MoveBackward, InputPermissionCategory.MoveLeft, InputPermissionCategory.MoveRight]);

/**
 * @param {object} deps
 * @param {any} deps.atlas the minimap runtime (atlas/runtime.js createAtlasMap)
 * @param {{ change: (player: any, key: 'bar'|'coords'|'info', request: string) => unknown, settings: (player: any) => { bar: boolean, coords: boolean, info: boolean } }} deps.compass
 * @param {{ acquire: (player: any, categories: readonly any[]) => boolean, release: (player: any) => void }} deps.input the input lock (atlas/input-recovery.js)
 * @param {typeof import('../atlas/places.js')} deps.places
 * @param {import('../atlas/saved-keys.js').SavedKeys} deps.savedKeys the world's saved ids, which the stores keep current
 * @param {(scope: string, error: unknown) => void} deps.report
 * @param {{ isActive: (player: any) => boolean, close: (player: any, quiet?: boolean) => unknown }} [deps.model] the model view (atlas/model-view.js)
 * @param {{ isActive: (player: any) => boolean, close: (player: any, quiet?: boolean) => unknown }} [deps.live] the live map (atlas/live-map.js)
 * @param {ReturnType<typeof createRasterCache>} [deps.coldCache] the decoded saved chunks, shared with the live map
 * @returns {{ open: (player: any, options?: { tab?: number }) => void }}
 */
export function installBook({ atlas, compass, input, places, savedKeys, report, model, live, coldCache = createRasterCache({ now: () => system.currentTick }) }) {
  const notices = installNotices({ system, world, report });
  installDiscoveries({ system, world, places, notices, report });
  const store = atlas.minimap.store;
  /** Whether a layer is drawn with the sun's shadows now: not the overworld's surface at night (atlas/light-phase.js, read every few seconds).
   *  @param {string} dimensionId @param {number} layerY */
  const shadowsNow = (dimensionId, layerY) => sunShadows(lightPhaseNow(world, system), dimensionId, layerY);
  const book = createBookSessions({
    system, forms: { ActionFormData, ModalFormData }, atlas, places, report,
    // The pace of a capture is the frame cache's (book/frame-cache.js PACES): quick while a player waits, gentle in the background.
    capture: (player, { focus, scale, centre, maxScale, dimensionId, layerY, pace }) => (diagCounts.bookFrames++, captureExploredOverview({ world, store,
      dimensionId, layerY, player: { x: player.location.x, z: player.location.z }, focus, scale, centre, maxScale, side: MAP_SIDE,
      pace, coldCache, savedKeys, nextTick: () => new Promise(resolve => system.run(resolve)), shadows: shadowsNow(dimensionId, layerY),
      // Asked between the steps of a capture: this tick's snapshot (atlas/snapshot.js), which the minimap has read already.
      current: () => {
        try { return player.isValid !== false && snapshot(player).dimensionId === dimensionId && atlas.minimap.layerOf(player) === layerY; }
        catch { quiet('book capture'); return false; }
      } })),
    settings: { minimapEnabled, changeMinimap, hudStyle, changeHudStyle, hudColor, changeHudColor, tintEnabled: () => tintEnabled(world), changeTint,
      canChangeTint: player => player.commandPermissionLevel >= CommandPermissionLevel.GameDirectors, compass },
    layers: { mapLayers, setMapLayer }, inputLock: input, lockedInputs: LOCKED_INPUTS,
    // A place's row takes the player to the middle of its block, in its dimension.
    teleport: (player, { location, dimensionId }) => player.teleport(location, { dimension: world.getDimension(dimensionId) }),
    land: (player, at) => landAt(player, at, ticks => new Promise(resolve => system.runTimeout(resolve, ticks))),
    biomeOf: player => { try { return player.dimension.getBiome(player.location)?.id; } catch { return undefined; } },
    onPlaceSaved: (player, place) => { try { notices.toast(player, placeSavedNotice(place)); } catch (error) { report('notice', error); } },
    now: () => Date.now(), log: line => console.warn(`${LOG_TAG} ${line}`),
    // The book's cover on the HUD under its forms, so the moment between two of them shows the book and not the world.
    cover: (player, shown, message) => { try { notices.cover(player, shown, message); } catch (error) { report('book cover', error); } },
    // The map round each player is kept between sessions, so the first opening after joining is at once too.
    persist: createFrameStore({ world, now: () => system.currentTick, report }),
    // A frame kept from the other light (dusk or dawn since its capture) is served at once and captured again (frame-cache.js).
    shadowsOf: view => shadowsNow(view.dimensionId, view.layerY),
  });
  installBeams({ system, world, places, layers: { mapLayers }, MolangVariableMap, report });

  /** @param {any} player @param {{ tab?: number }} [options] */
  const open = (player, options = { tab: TAB.map }) => {
    // In the model view (atlas/model-view.js) the book brings the camera back down instead: both hold the same input lock, and the
    // model view gives it back once its camera has landed. The live map gives it back at once, so the book opens over it.
    if (model?.isActive(player)) { model.close(player); return; }
    try {
      if (live?.isActive(player)) live.close(player, true);
      diagCounts.bookOpens++;
      book.open(player, options).catch(error => report('book', error));
    } catch (error) { report('book open', error); }
  };

  world.afterEvents.playerLeave.subscribe(guard('book leave', ({ playerId }) => { book.forget(playerId); }, report));
  // No cover is left on a HUD by a script reloaded with a book open.
  system.run(guard('book cover', () => { for (const player of world.getAllPlayers()) notices.cover(player, false); }, report));
  world.afterEvents.playerSpawn.subscribe(guard('book cover', ({ player, initialSpawn }) => { if (initialSpawn) notices.cover(player, false); }, report));
  return { open };
}
