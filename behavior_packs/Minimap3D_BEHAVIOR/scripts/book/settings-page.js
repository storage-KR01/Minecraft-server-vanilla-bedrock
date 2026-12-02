// The book's Settings page (0.8.3.41: a page of the book again): what it shows of a player, and the click of one of its buttons,
// applied at once (a switch flips, a style or a colour is picked). The marks reset asks first, so the book session runs it. The
// page and its ribbons are the book's own (book-view.js SETTING_BUTTONS), so a ribbon always goes where it says. Pure of game imports.
import { switchState } from './book-view.js';
import { COMPASS_KEYS, COMPASS_SWITCH_IDS, MENU } from './book-layout.js';

/**
 * @param {object} deps
 * @param {(player: any, message: any) => void} deps.tell
 * @param {any} deps.settings `minimapEnabled`, `changeMinimap`, `hudStyle`, `changeHudStyle`, `hudColor`, `changeHudColor`,
 *   `tintEnabled`, `changeTint`, `canChangeTint`, `compass`
 * @param {{ mapLayers: (player: any) => Record<string, boolean>, setMapLayer: (player: any, id: string, on: boolean) => boolean }} deps.layers
 * @param {{ refreshMarkers: (player: any) => void }} deps.atlas
 * @param {(scope: string, error: unknown) => void} [deps.report]
 */
export function createSettingsPage({ tell, settings, layers, atlas, report = () => {} }) {
  /** What the page shows of a player. @param {any} player @returns {import('./book-view.js').SettingsState} */
  const stateOf = player => ({ minimap: settings.minimapEnabled(player), layers: layers.mapLayers(player), tint: settings.tintEnabled(),
    canTint: settings.canChangeTint(player), style: settings.hudStyle(player), color: settings.hudColor(player),
    compass: settings.compass?.settings(player) ?? {} });

  /** A switch set to `on`. Only the minimap, the compass and the world tint (shared with their commands) say anything in chat.
   *  @returns {boolean} whether it changed */
  function setSwitch(player, id, on) {
    if (id === 'minimap') { settings.changeMinimap(player, on ? 'on' : 'off', report); return true; }
    if (COMPASS_SWITCH_IDS.includes(id)) { settings.compass?.change(player, COMPASS_KEYS[id], on ? 'on' : 'off'); return true; }
    if (id === 'tint') {
      if (!settings.canChangeTint(player)) { tell(player, { translate: `${MENU}tint_locked` }); return false; }
      settings.changeTint(player, on ? 'on' : 'off', report);
      return true;
    }
    if (!layers.setMapLayer(player, id, on)) { report('book layer', 'the setting could not be saved'); return false; }
    // A map layer: the minimap and the book draw their markers again.
    atlas.refreshMarkers(player);
    return true;
  }

  /** The click of one of the page's buttons (not the reset). @param {any} player @param {string} id */
  function apply(player, id) {
    if (id.startsWith('style_')) {
      const style = id.slice(6);
      settings.changeHudStyle(player, style === 'atlas' ? 'minimap' : style, report);
    } else if (id.startsWith('color_')) {
      settings.changeHudColor(player, id.slice(6), report);
    } else {
      setSwitch(player, id, !switchState(stateOf(player), id));
    }
  }

  return { stateOf, apply };
}
