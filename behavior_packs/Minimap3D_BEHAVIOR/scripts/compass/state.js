// Per-player compass settings: the bar, the coordinates readout and the info line under the minimap (biome and time). All three are on until the player
// turns one off. The choice is one small JSON property per player, validated field by field on read so a damaged or foreign payload falls back to
// "on" instead of leaving the player without a compass; a payload written before the info line existed has no `info`, which reads as on.
/** @typedef {import('@minecraft/server').Player} Player */
/** @typedef {{bar:boolean,coords:boolean,info:boolean}} CompassSettings */
/** @typedef {keyof CompassSettings} CompassSetting */
export const COMPASS_PROPERTY = 'icedfox_atlas:compass_v1';

/** @param {unknown} raw @returns {CompassSettings} */
function parse(raw) {
    /** @type {CompassSettings} */ const settings = { bar: true, coords: true, info: true };
    if (typeof raw !== 'string') return settings;
    try {
        const saved = JSON.parse(raw);
        if (saved && typeof saved === 'object') {
            if (saved.bar === false) settings.bar = false;
            if (saved.coords === false) settings.coords = false;
            if (saved.info === false) settings.info = false;
        }
    } catch {
        // Damaged payload: all the switches stay on.
    }
    return settings;
}

/** @param {{report?:(scope:string,error:unknown)=>void}} [deps] */
export function createCompassState({ report } = {}) {
    /** @type {Map<string,CompassSettings>} */ const cache = new Map();
    /** The live settings of a player; callers treat the object as read-only. @param {Player} player @returns {CompassSettings} */
    function settingsFor(player) {
        let settings = cache.get(player.id);
        if (!settings) {
            let raw;
            try {
                raw = player.getDynamicProperty(COMPASS_PROPERTY);
            } catch {
                raw = undefined;
            }
            settings = parse(raw);
            cache.set(player.id, settings);
        }
        return settings;
    }
    /** Sets one switch and saves all three. A rejected write keeps the change for the session. @param {Player} player @param {string} key @param {boolean} value @returns {boolean} the new value */
    function set(player, key, value) {
        if (key !== 'bar' && key !== 'coords' && key !== 'info') throw new Error(`Unknown compass setting: ${key}`);
        const settings = settingsFor(player);
        settings[key] = value;
        try {
            player.setDynamicProperty(COMPASS_PROPERTY, JSON.stringify({ bar: settings.bar, coords: settings.coords, info: settings.info }));
        } catch (error) {
            report?.('compass settings', error);
        }
        return settings[key];
    }
    return { settingsFor, set, forget: (/** @type {string} */ playerId) => { cache.delete(playerId); } };
}
