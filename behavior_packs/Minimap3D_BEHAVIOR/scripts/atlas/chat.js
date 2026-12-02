// Player-facing chat lines. Text lives in RP/texts/*.lang under `icedfox_atlas.<scope>.*` (the map by
// default, the compass for its switches), so the client shows the player's language; scripts only name the key.
export const CHAT_PREFIX = '§b[Minimap 3D & Compass] §r';
/** @param {string} key lang key under `icedfox_atlas.<scope>.` @param {string} [scope] defaults to the map
 *  @param {string[]|import('@minecraft/server').RawMessage} [args] what fills the %s of the line, in order: literal text (a % in it is not a format) or a message
 *  @returns {import('@minecraft/server').RawMessage} */
export function chatMessage(key, scope = 'map', args) {
    return { rawtext: [{ text: CHAT_PREFIX }, { translate: `icedfox_atlas.${scope}.${key}`, ...(args === undefined ? {} : { with: args }) }] };
}
/** Sends a message to a player's chat as it is. A player who left mid-command has no chat to write to, which is not an error.
 *  @param {{sendMessage: (message: any) => void}} player @param {string|import('@minecraft/server').RawMessage} message */
export function send(player, message) {
    try {
        player.sendMessage(message);
    } catch {
        // Nothing to report to.
    }
}
/** Sends one chat line of the add-on to a player, with its prefix.
 *  @param {import('@minecraft/server').Player} player @param {string} key lang key (see chatMessage) @param {string} [scope]
 *  @param {string[]|import('@minecraft/server').RawMessage} [args] what fills the %s of the line */
export function tell(player, key, scope, args) {
    send(player, chatMessage(key, scope, args));
}
