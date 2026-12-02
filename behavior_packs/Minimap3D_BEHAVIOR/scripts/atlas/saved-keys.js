// The world's saved dynamic property ids (the minimap's chunks, the add-on's settings), listed once and
// then kept current by the stores that write and delete them (0.8.3.40). Listing them is one native call over every saved key: up to
// 262 ms in a well explored world (the 0.8.3.27 lab test), so after the first listing nothing lists them again. Pure of game imports.

/** @typedef {{ getDynamicPropertyIds: () => string[] }} IdWorld */

/** @param {{onList?:(count:number, ms:number)=>void}} [options] `onList` is told how many ids each listing found and how long it took */
export function createSavedKeys({ onList } = {}) {
  /** Unknown until the first listing, and again after a native write or delete that threw (it may or may not have applied).
   *  @type {Set<string>|undefined} */
  let ids;
  return {
    /** Every saved id; the first call (or the first after `forget`) lists them. @param {IdWorld} world @returns {ReadonlySet<string>} */
    ids(world) {
      if (ids === undefined) {
        const began = Date.now();
        ids = new Set(world.getDynamicPropertyIds());
        onList?.(ids.size, Date.now() - began);
      }
      return ids;
    },
    /** Whether `key` is saved, as far as the index knows: undefined while the ids are unknown (before the first listing, after a
     *  failed write). @param {string} key @returns {boolean|undefined} */
    has(key) { return ids === undefined ? undefined : ids.has(key); },
    /** A store has just written `key`. @param {string} key */
    saved(key) { ids?.add(key); },
    /** A store has just deleted `key`. @param {string} key */
    deleted(key) { ids?.delete(key); },
    /** The ids are unknown again: the next call lists them. */
    forget() { ids = undefined; },
  };
}

/** @typedef {ReturnType<typeof createSavedKeys>} SavedKeys */
