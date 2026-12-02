// The bounded caches of the add-on are insertion-ordered Maps and Sets used as least recently used lists: the first key is the
// oldest. These two helpers are the whole of that pattern (0.8.3.40: it was written out by hand in a dozen places). Pure.

/** Moves `key` to the end, as the most recent, with `value` for a Map. @template K, V @param {Map<K, V>|Set<K>} collection @param {K} key @param {V} [value] */
export function touch(collection, key, value) {
  collection.delete(key);
  if (collection instanceof Map) collection.set(key, /** @type {V} */ (value)); else collection.add(key);
}

/** Drops the oldest entries until at most `cap` are left. @param {Map<any, any>|Set<any>} collection @param {number} cap */
export function trimOldest(collection, cap) {
  while (collection.size > cap) collection.delete(collection.keys().next().value);
}
