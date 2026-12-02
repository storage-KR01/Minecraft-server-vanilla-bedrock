// The map the book opens on, kept in the world's data between sessions (0.8.3.40), so the first opening after joining shows it at
// once, as a stale frame captured again in the background, instead of waiting while every explored chunk is read from disk
// (several seconds in a well explored world). One frame per player: the map round them, of the dimension and layer they were in.
// It is a world property, not one of the player's: the game kept a player's small properties across a restart and dropped the
// 250 kB of the frame (lab, 2026-11-06). Its text is split into parts, because a string property holds at most 32 767 characters.
// Pure of game imports.

// Minimap 3D & Compass keeps its frames under keys of its own (`3d`): the flat frames an earlier build saved in the same world are never shown in
// the 3D book (a player saw the old paper map on opening it, 2026-11-13).
export const FRAME_PROPERTY = 'icedfox_atlas:book_frame_3d_v1';
/** Characters of the frame's text per property, well under the 32 767 a string property holds. */
export const FRAME_PART = 8000;
/** A frame is saved at most this often per player (its text is about 83 000 characters). */
export const FRAME_SAVE_TICKS = 2400;
/** The frames kept in a world, the players who saved last: an older one is deleted (each is about 250 kB of the world's data). */
export const FRAME_OWNERS = 16;
/** The list of the players whose frame is kept, the most recent last. */
export const FRAME_INDEX = 'icedfox_atlas:book_frames_3d_v1';

/** Whose frame it is: the player's name, which stays the same from one session to the next (the entity id of the lab's player
 *  did not). @param {{ id: string, name?: string }} player */
export const frameOwner = player => encodeURIComponent(player.name ?? player.id);
/** The ids of a frame: its description, and its parts. @param {string} owner @param {number} [part] */
export const frameId = (owner, part) => `${FRAME_PROPERTY}:${owner}${part === undefined ? '' : `:${part}`}`;

/** @param {{ world: { getDynamicProperty: (id: string) => unknown, setDynamicProperty: (id: string, value?: string) => void },
 *   now: () => number, report?: (scope: string, error: unknown) => void }} deps */
export function createFrameStore({ world, now, report = () => {} }) {
  /** @param {string} id */
  const read = id => { try { return world.getDynamicProperty(id); } catch { return undefined; } };
  /** @param {string} id */
  const readMeta = id => { try { return JSON.parse(String(read(id))); } catch { return undefined; } };
  /** Deletes a kept frame's description and its parts from part `from` on, the description too when that is 0 (the default). @param {string} owner @param {number} [from] */
  const remove = (owner, from = 0) => {
    const parts = readMeta(frameId(owner))?.parts;
    for (let n = from; n < (Number.isInteger(parts) ? parts : 0); n++) world.setDynamicProperty(frameId(owner, n), undefined);
    if (from === 0) world.setDynamicProperty(frameId(owner), undefined);
  };
  /** When each player's frame was saved last. @type {Map<string, number>} */
  const saved = new Map();
  return {
    /** The kept frame of a player, when it is the one of `key`; undefined when there is none or it is damaged.
     *  @param {{ id: string }} player @param {string} key @returns {{ at: { x: number, z: number }, frame: any } | undefined} */
    load(player, key) {
      const owner = frameOwner(player), meta = readMeta(frameId(owner));
      if (!meta || meta.key !== key || !Number.isInteger(meta.parts) || meta.parts < 1 || meta.parts > 64) return undefined;
      const { bounds, at } = meta;
      if (![bounds?.originX, bounds?.originZ, bounds?.scale, bounds?.side, at?.x, at?.z].every(Number.isFinite)) return undefined;
      let text = '';
      for (let n = 0; n < meta.parts; n++) {
        const part = read(frameId(owner, n));
        if (typeof part !== 'string') return undefined;
        text += part;
      }
      const rows = text.split('\n');
      if (text.length !== meta.length || rows.length !== bounds.side || rows.some(row => row.length !== bounds.side)) return undefined;
      return { at, frame: { rows, text, bounds, knownChunks: meta.knownChunks ?? 1, requestedChunks: meta.knownChunks ?? 1, readFailures: 0 } };
    },
    /** Keeps a player's frame of `key`, captured at `at`, at most once every FRAME_SAVE_TICKS. A write that fails is left for the next.
     *  @param {{ id: string }} player @param {string} key @param {{ x: number, z: number }} at @param {any} frame */
    save(player, key, at, frame) {
      const tick = now();
      if (tick - (saved.get(player.id) ?? -Infinity) < FRAME_SAVE_TICKS) return;
      if (typeof frame?.text !== 'string' || !frame.bounds) return;
      saved.set(player.id, tick);
      const owner = frameOwner(player), parts = Math.ceil(frame.text.length / FRAME_PART);
      try {
        remove(owner, parts);
        for (let n = 0; n < parts; n++) world.setDynamicProperty(frameId(owner, n), frame.text.slice(n * FRAME_PART, (n + 1) * FRAME_PART));
        const { originX, originZ, scale, side } = frame.bounds;
        world.setDynamicProperty(frameId(owner), JSON.stringify({ key, parts, length: frame.text.length, bounds: { originX, originZ, scale, side },
          at: { x: Math.floor(at.x), z: Math.floor(at.z) }, knownChunks: frame.knownChunks }));
        // The players who saved last keep theirs; the frame of the one who saved longest ago goes. A damaged index (not a list) is
        // started again: kept, it threw on every save and no frame was ever deleted.
        const listed = readMeta(FRAME_INDEX);
        const owners = (Array.isArray(listed) ? listed : []).filter(/** @param {unknown} o */ o => typeof o === 'string' && o !== owner);
        owners.push(owner);
        while (owners.length > FRAME_OWNERS) remove(/** @type {string} */ (owners.shift()));
        world.setDynamicProperty(FRAME_INDEX, JSON.stringify(owners));
      } catch (error) { report('book frame save', error); /* the next capture saves it */ }
    },
    /** @param {string} playerId */
    forget(playerId) { saved.delete(playerId); },
  };
}
