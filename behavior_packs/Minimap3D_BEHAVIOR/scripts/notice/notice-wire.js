// The HUD notices (0.8.3.27), in the grimoire look of the Atlas book: toasts at the top of the screen and
// banners in its middle, drawn by RP ui/atlas_notice.json (generate-notice-ui.mjs reads this module, so the pack and the script
// agree on every byte). A notice travels as a title that the game's own title never shows (hud_screen.json hides every title
// that starts with NOTICE_PREFIX); the HUD keeps the last one of each channel, so a toast and a banner live side by side.
//
//   bytes 0-3  NOTICE_PREFIX
//   byte  4    the channel: t toast, b banner
//   byte  5    1 shown, 0 hidden
//   byte  6    a sequence digit: the same notice twice is still a new title, which the HUD's latch needs to see it
//   byte  7    the kind, which picks the plate's colour
//   bytes 8-9  the icon, two letters
//   then       the text, any length, translated by the client (a rawtext message)
// Pure: no game imports.

export const NOTICE_PREFIX = 'atn:';
/** The channels: the toasts, the banners, and the book's cover (0.8.3.38): the book, empty, drawn on the HUD under the book's forms
 *  for as long as a book is open, so the moment between two forms (the game closes a server form on every click) shows the book
 *  and not the world. Its packet is the header (kind `i`, icon `bk`) and an optional line of text in the middle of the book. */
export const CHANNELS = Object.freeze({ toast: 't', banner: 'b', cover: 'k' });
export const HEADER_BYTES = 10;
/** The plates of the grimoire's HUD: info (cyan), success (green), warning (gold), error (red), book (violet). */
export const TOAST_KINDS = Object.freeze(['i', 's', 'w', 'e', 'b']);
/** The banners: learned (gold), discovery (gold), warning (cyan), book (violet). */
export const BANNER_KINDS = Object.freeze(['l', 'v', 'w', 'b']);
/** Every icon a notice can carry, by name, with its two letters and its picture. */
export const NOTICE_ICONS = Object.freeze({
  home: { code: 'hm', texture: 'textures/icedfox_atlas/menu/list/home' },
  chest: { code: 'ch', texture: 'textures/icedfox_atlas/menu/list/chest' },
  star: { code: 'st', texture: 'textures/icedfox_atlas/menu/list/star' },
  diamond: { code: 'di', texture: 'textures/icedfox_atlas/menu/list/diamond' },
  heart: { code: 'he', texture: 'textures/icedfox_atlas/menu/list/heart' },
  mark: { code: 'mk', texture: 'textures/icedfox_atlas/menu/list/mark' },
  // The icons of 0.8.3.35 have no picture of the minimap's own: the game's, as in the book.
  mine: { code: 'mn', texture: 'textures/items/iron_pickaxe' },
  farm: { code: 'fm', texture: 'textures/items/wheat' },
  village: { code: 'vl', texture: 'textures/items/villagebell' },
  portal: { code: 'pt', texture: 'textures/blocks/portal_placeholder' },
  death: { code: 'dt', texture: 'textures/icedfox_atlas/menu/list/death' },
  biome: { code: 'bi', texture: 'textures/icedfox_atlas/book/book/icon_map' },
  explore: { code: 'ex', texture: 'textures/icedfox_atlas/book/book/all' },
  book: { code: 'bk', texture: 'textures/icedfox_atlas/book/book/icon_guide' },
});
const CODES = new Set(Object.values(NOTICE_ICONS).map(icon => icon.code));

/** @typedef {{ kind: string, icon: string, text: Array<{ text?: string, translate?: string, with?: any }> }} Notice */

/** @param {'toast'|'banner'|'cover'} channel */
function channelCode(channel) {
  const code = CHANNELS[channel];
  if (!code) throw new Error(`Unknown notice channel ${channel}`);
  return code;
}

/** The ten ASCII bytes before the text. @param {'toast'|'banner'} channel @param {boolean} shown @param {number} seq
 *  @param {string} kind @param {string} icon a name of NOTICE_ICONS */
export function noticeHeader(channel, shown, seq, kind, icon) {
  const kinds = channel === 'toast' ? TOAST_KINDS : BANNER_KINDS;
  if (!kinds.includes(kind)) throw new Error(`Unknown ${channel} kind ${kind}`);
  const code = NOTICE_ICONS[icon]?.code;
  if (!code || !CODES.has(code)) throw new Error(`Unknown notice icon ${icon}`);
  if (!Number.isInteger(seq) || seq < 0) throw new Error('Invalid notice sequence');
  return `${NOTICE_PREFIX}${channelCode(channel)}${shown ? 1 : 0}${seq % 10}${kind}${code}`;
}

/** The title that shows a notice. @param {'toast'|'banner'} channel @param {number} seq @param {Notice} notice */
export function shownNotice(channel, seq, notice) {
  return { rawtext: [{ text: noticeHeader(channel, true, seq, notice.kind, notice.icon) }, ...notice.text] };
}

/** The title that hides the notice of a channel. @param {'toast'|'banner'} channel @param {number} seq */
export function hiddenNotice(channel, seq) {
  return { rawtext: [{ text: noticeHeader(channel, false, seq, channel === 'toast' ? 'i' : 'b', 'book') }] };
}

/** The title that shows or hides the book's cover. @param {boolean} shown @param {number} seq @param {any} [message] its line of text */
export function coverPacket(shown, seq, message) {
  if (!Number.isInteger(seq) || seq < 0) throw new Error('Invalid notice sequence');
  return { rawtext: [{ text: `${NOTICE_PREFIX}${CHANNELS.cover}${shown ? 1 : 0}${seq % 10}i${NOTICE_ICONS.book.code}` }, ...(shown && message ? [message] : [])] };
}
