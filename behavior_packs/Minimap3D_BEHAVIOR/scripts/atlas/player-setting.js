// A setting of each player kept in one dynamic property, read once a session and written through: the painters read the HUD style,
// the border colour and the map layers on every paint. `parse` turns what is stored into the value, and must give the default for
// anything it does not know (an unset, foreign or damaged value never changes what a player sees). An unreadable property gives the
// default too, and is not cached, so the next read asks again. Pure: the player is passed in.

/**
 * @template T
 * @param {string} property the dynamic property
 * @param {(stored: unknown) => T} parse
 */
export function createPlayerSetting(property, parse) {
    /** @type {Map<string, T>} */
    const cache = new Map();
    return {
        /** @param {{ id?: unknown, getDynamicProperty: (id: string) => unknown }} player @returns {T} */
        get(player) {
            const id = typeof player.id === 'string' ? player.id : undefined;
            const cached = id === undefined ? undefined : cache.get(id);
            if (cached !== undefined) return cached;
            let value;
            try {
                value = parse(player.getDynamicProperty(property));
            } catch {
                return parse(undefined);
            }
            if (id !== undefined) cache.set(id, value);
            return value;
        },
        /** Saves a value, stored as `stored` (the value itself by default).
         *  @param {{ id: string, setDynamicProperty: (id: string, value: any) => void }} player @param {T} value @param {unknown} [stored]
         *  @returns {boolean} whether it was saved */
        set(player, value, stored = value) {
            try {
                player.setDynamicProperty(property, stored);
            } catch {
                return false;
            }
            cache.set(player.id, value);
            return true;
        },
        /** Drops the cached value of a player who left (and lets a test simulate a rejoin). @param {string} playerId */
        forget(playerId) {
            cache.delete(playerId);
        },
    };
}
