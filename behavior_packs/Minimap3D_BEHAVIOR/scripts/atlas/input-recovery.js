// @ts-check
// Camera and movement are switched off while a window of this add-on holds the player (the Atlas book, book/book-session.js), and the
// permissions switched off are journaled first (`icedfox_atlas:input_v1`), so a crash or a reload can never leave a player stuck:
// the same journal gives them back when the window ends and when the player joins (with the camera, the field of view and the HUD a
// view may have changed).
//
// A lock takes only the permissions that are on, writes the journal BEFORE the first switch-off, and refuses to start while a
// journal is still there (an active lock, or one that has not been given back yet), so nothing is ever journaled twice and a
// permission someone else switched off is never switched on by us. A release gives back exactly what the journal names.
import { HudVisibility, InputPermissionCategory as Permission } from '@minecraft/server';
import { guard } from './diag.js';

export const INPUT_JOURNAL = 'icedfox_atlas:input_v1';
// The journal never names the Movement/LateralMovement aggregates or Sneak, so a journal naming one is not ours: it is
// reported and left alone, like any other malformed value, instead of authorising a guessed permission change. A lock may
// ask only for these categories, for the same reason.
export const RECOVERABLE_CATEGORIES = Object.freeze([
    Permission.Camera, Permission.Jump, Permission.Mount, Permission.Dismount,
    Permission.MoveForward, Permission.MoveBackward, Permission.MoveLeft, Permission.MoveRight,
]);
/** Ticks between two attempts to finish a recovery that failed, and how many attempts follow the first one at the join. */
export const RETRY_TICKS = 20;
export const RETRY_ATTEMPTS = 5;

/** @typedef {import('@minecraft/server').Player} Player */
/** @typedef {{v:1,owned:import('@minecraft/server').InputPermissionCategory[]}} Journal */
/** What a window needs to hold a player: `acquire` returns true when it switched something off (then the window calls `release`
 *  when it ends, and only then), `release` gives back what the journal names, retrying when it cannot.
 *  @typedef {{acquire:(player:Player, categories:readonly import('@minecraft/server').InputPermissionCategory[])=>boolean, release:(player:Player)=>void}} InputLock */
/**
 * No subscriptions or timers: the caller retries a false result of `recover` on its bounded cadence (installInputRecovery). The
 * journal stays the durable intent until every permission it names is back.
 * @param {(scope:string,error:unknown)=>void} report
 */
export function createInputRecovery(report) {
    /** Progress after a failed persistence write, weakly held so disconnected handles do not leak. A reload still recovers from
     * the durable journal.
     * @type {WeakMap<Player,{raw:string,journal:Journal}>} */
    const pending = new WeakMap();
    /** Protects against synchronous permission-change callbacks re-entering.
     * @type {WeakSet<Player>} */
    const busy = new WeakSet();

    /** @param {unknown} raw @returns {Journal} */
    function parse(raw) {
        if (typeof raw !== 'string' || raw.length > 2048) throw new Error('Invalid input journal type/size');
        const data = JSON.parse(raw);
        if (!data || typeof data !== 'object' || Array.isArray(data) || data.v !== 1
            || !Array.isArray(data.owned) || data.owned.length > RECOVERABLE_CATEGORIES.length
            || data.owned.some((/** @type {unknown} */ category) => !RECOVERABLE_CATEGORIES.includes(/** @type {import('@minecraft/server').InputPermissionCategory} */ (category)))
            || new Set(data.owned).size !== data.owned.length) {
            throw new Error('Invalid input journal contents');
        }
        return { v: 1, owned: [...data.owned] };
    }

    /** @param {Player} player @returns {boolean} whether nothing is left to give back */
    function restore(player) {
        const raw = player.getDynamicProperty(INPUT_JOURNAL);
        if (raw === undefined) { pending.delete(player); return true; }
        // Parse even when memory has a retry: corrupted or foreign durable values may never authorize guessed permission
        // changes or be silently erased.
        const stored = parse(raw);
        const retry = pending.get(player);
        const journal = retry?.raw === raw ? retry.journal : stored;
        /** @type {Journal['owned']} */
        const remaining = [];
        for (const category of journal.owned) {
            try {
                if (!player.inputPermissions.isPermissionCategoryEnabled(category)) {
                    player.inputPermissions.setPermissionCategory(category, true);
                }
            } catch (error) {
                remaining.push(category);
                report(`input recovery ${player.id}`, error);
            }
        }
        const rest = /** @type {Journal} */ ({ v: 1, owned: remaining });
        // Remember only unfinished flags if saving fails. A same-session retry must not enable flags already restored and
        // locked again by someone else since.
        pending.set(player, { raw: /** @type {string} */ (raw), journal: rest });
        player.setDynamicProperty(INPUT_JOURNAL, remaining.length ? JSON.stringify(rest) : undefined);
        pending.delete(player);
        return remaining.length === 0;
    }

    /** Gives back the permissions the journal of this player names. Writes nothing for a player without a journal.
     *  @param {Player} player @returns {boolean} false while something is left to do: retry later */
    function recover(player) {
        if (!player?.isValid || player.typeId !== 'minecraft:player' || busy.has(player)) return false;
        busy.add(player);
        try { return restore(player); }
        catch (error) { report(`input recovery ${player.id}`, error); return false; }
        finally { busy.delete(player); }
    }

    /** Switches off the given permissions of a player, those that are on, after journaling them. The caller owns the lock only when
     *  this returns true, and then gives it back with `recover`; on false nothing is held (a failure halfway has already given back
     *  what it switched off), so the caller must not recover, which could free a lock that is not its own.
     *  @param {Player} player @param {readonly import('@minecraft/server').InputPermissionCategory[]} categories
     *  @returns {boolean} whether at least one permission was switched off and journaled */
    function acquire(player, categories) {
        if (!player?.isValid || player.typeId !== 'minecraft:player' || busy.has(player)) return false;
        busy.add(player);
        let committed = false;
        try {
            if (categories.some(category => !RECOVERABLE_CATEGORIES.includes(category))) {
                throw new Error('A category without a recovery cannot be locked');
            }
            // A journal that is still there is a lock that is active or has not been given back: its own release or the recovery settles
            // it before another lock samples the permissions, which would take the ones it switched off for permissions that were never on.
            if (player.getDynamicProperty(INPUT_JOURNAL) !== undefined || pending.has(player)) {
                throw new Error('An earlier lock has not been given back yet');
            }
            const owned = [...new Set(categories)].filter(category => player.inputPermissions.isPermissionCategoryEnabled(category));
            if (owned.length === 0) return false;
            player.setDynamicProperty(INPUT_JOURNAL, JSON.stringify({ v: 1, owned }));
            committed = true; // Write-ahead: an input is never switched off without the intent to give it back.
            for (const category of owned) player.inputPermissions.setPermissionCategory(category, false);
            return true;
        } catch (error) {
            report(`input lock ${player.id}`, error);
            if (committed) {
                try { restore(player); }
                catch (rollback) { report(`input lock rollback ${player.id}`, rollback); }
            }
            return false;
        } finally {
            busy.delete(player);
        }
    }

    return { acquire, recover };
}

/** Recovers the players that are online when the world loads and every player that joins, retrying a failed recovery every
 *  RETRY_TICKS for at most RETRY_ATTEMPTS more attempts (a later join starts over). A player who leaves drops the retry.
 *  It hands out the lock for a window (`acquire`) and its release (`release`), which gives the permissions back at once and
 *  retries on the same bounded cadence, so a window that ends never has its own timers.
 *  @param {object} deps
 *  @param {typeof import('@minecraft/server').world} deps.world
 *  @param {typeof import('@minecraft/server').system} deps.system
 *  @param {(scope:string,error:unknown)=>void} deps.report
 *  @returns {InputLock} */
export function installInputRecovery({ world, system, report }) {
    const input = createInputRecovery(report);
    /** The retry timer of each player whose recovery is unfinished. @type {Map<string,number>} */
    const timers = new Map();
    /** @param {Player} player @param {number} retries how many retries came before this attempt */
    function attempt(player, retries) {
        timers.delete(player.id);
        if (input.recover(player) || retries >= RETRY_ATTEMPTS) return;
        timers.set(player.id, system.runTimeout(() => attempt(player, retries + 1), RETRY_TICKS));
    }
    /** @param {Player} player */
    function join(player) {
        const timer = timers.get(player.id);
        if (timer !== undefined) system.clearRun(timer);
        attempt(player, 0);
    }
    /** A player who joins (or is online when the script loads) with a journal was held by a view when the game or the script stopped:
     *  besides the inputs, that view may have left its camera, its field of view or a hidden HUD on them (the model view, the live map).
     *  @param {Player} player */
    function recoverOnJoin(player) {
        let held = false;
        try { held = player.getDynamicProperty(INPUT_JOURNAL) !== undefined; } catch { /* unreadable: nothing to settle */ }
        if (held) {
            try { player.camera.clear(); } catch (error) { report('input recovery camera', error); }
            try { player.camera.setFov(); } catch (error) { report('input recovery camera', error); }
            try { player.onScreenDisplay.setHudVisibility(HudVisibility.Reset); } catch (error) { report('input recovery hud', error); }
        }
        join(player);
    }
    world.afterEvents.worldLoad.subscribe(guard('input recovery load', () => { for (const player of world.getAllPlayers()) recoverOnJoin(player); }, report));
    world.afterEvents.playerSpawn.subscribe(guard('input recovery join', ({ player, initialSpawn }) => { if (initialSpawn) recoverOnJoin(player); }, report));
    world.afterEvents.playerLeave.subscribe(guard('input recovery leave', ({ playerId }) => {
        const timer = timers.get(playerId);
        if (timer !== undefined) system.clearRun(timer);
        timers.delete(playerId);
    }, report));
    return { acquire: input.acquire, release: join };
}
