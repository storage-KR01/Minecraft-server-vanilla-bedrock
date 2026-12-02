// The controls of a view that takes over the player's inputs while it is open: the model view (atlas/model-view.js) and the live map
// (atlas/live-map.js). One module, so the two read the controls the same way and cannot drift apart:
//   the input lock      walking (and what else the view names) is switched off through atlas/input-recovery.js, which journals it, so a
//                       crash or a reload gives it back
//   the mouse wheel     any change of the hotbar slot is a zoom step (the next slot zooms out, the previous in); the slot is put back
//   sneak               leaves, unless the view reads it itself (the live map: held, it drags the map)
//   jump                the view's own (the model turns, the live map closes)
//   damage, a respawn   leave too, so nobody is hurt unseen; leaving the world drops the session
// The input events are optional: an engine (or a test world) without them keeps the commands, the book and the damage exit.
import { world } from '@minecraft/server';
import { guard } from './diag.js';

// The values of the engine's ButtonState and InputButton enums (strings in @minecraft/server 2.9.0), named here so the module loads
// wherever those enums are not exported (the test mocks).
const PRESSED = 'Pressed', JUMP = 'Jump', SNEAK = 'Sneak';

/** The zoom a change of hotbar slot asks for: the next slot (the wheel down) zooms out, the previous zooms in; a jump across the bar
 *  (slot 8 to 0) is one step. @param {number} previous @param {number} next @returns {-1|0|1} */
export function slotZoom(previous, next) {
    let delta = next - previous;
    if (delta > 4) delta -= 9;
    if (delta < -4) delta += 9;
    return delta > 0 ? 1 : delta < 0 ? -1 : 0;
}

/** @typedef {import('@minecraft/server').Player} Player */
/** @typedef {'sneak'|'hurt'|'spawn'} ExitReason */

/**
 * @template S the view's own state of a player
 * @param {object} deps
 * @param {{acquire:(player:Player, categories:readonly any[])=>boolean, release:(player:Player)=>void}} deps.input the input lock
 * @param {(scope:string, error:unknown)=>void} deps.report
 * @param {string} deps.scope the name errors are reported under
 * @param {readonly any[]} deps.locked the input permission categories the view switches off
 * @param {(player:Player, state:S, reason:ExitReason)=>void} deps.onExit sneak, damage or a respawn
 * @param {(player:Player, state:S, delta:-1|1)=>void} [deps.onZoom] the wheel
 * @param {(player:Player, state:S)=>void} [deps.onJump]
 * @param {(player:Player, state:S, pressed:boolean)=>void} [deps.onSneak] sneak pressed and released, read by the view instead of
 *  leaving (sneak then is no way out: the view gives another)
 * @param {(playerId:string, state:S)=>void} [deps.onLeave] the player left the world (the session is already gone)
 */
export function createInputSessions({ input, report, scope, locked, onExit, onZoom, onJump, onSneak, onLeave }) {
    /** `home`: the hotbar slot when the session began, where every wheel step puts it back. A change to it is the session's own (or the
     *  player coming back to it), never a zoom: with a flag for "the next change is ours", two quick notches were taken for one, then the
     *  way back read as a zoom the other way.
     *  @type {Map<string, {state:S, home:number|undefined}>} */
    const active = new Map();
    /** @param {() => void} work */
    const guarded = work => { try { work(); } catch (error) { report(scope, error); } };

    /** Starts a session: false when the player already has one or the lock cannot be taken (another view holds it).
     *  @param {Player} player @param {S} state @returns {boolean} */
    function begin(player, state) {
        if (active.has(player.id)) return false;
        if (!input.acquire(player, locked)) return false;
        let home;
        try { home = player.selectedSlotIndex; } catch { home = undefined; }
        active.set(player.id, { state, home });
        return true;
    }
    /** Ends a session and returns its state (undefined when there was none). With `release` false the caller gives the lock back itself,
     *  later (the model view: once its camera has landed). @param {Player} player @param {boolean} [release] @returns {S|undefined} */
    function end(player, release = true) {
        const entry = active.get(player.id);
        if (!entry) return undefined;
        active.delete(player.id);
        if (release) guarded(() => input.release(player));
        return entry.state;
    }
    /** Drops a session whose player is gone, without touching them. @param {string} playerId */
    function forget(playerId) { active.delete(playerId); }

    world.afterEvents.playerButtonInput?.subscribe(guard(`${scope} button`, ({ player, button, newButtonState }) => {
        const entry = active.get(player.id);
        if (!entry) return;
        const pressed = String(newButtonState) === PRESSED;
        if (String(button) === SNEAK && onSneak) guarded(() => onSneak(player, entry.state, pressed));
        else if (!pressed) return;
        else if (String(button) === SNEAK) guarded(() => onExit(player, entry.state, 'sneak'));
        else if (String(button) === JUMP && onJump) guarded(() => onJump(player, entry.state));
    }, report));
    world.afterEvents.playerHotbarSelectedSlotChange?.subscribe(guard(`${scope} wheel`, ({ player, previousSlotSelected, newSlotSelected }) => {
        const entry = active.get(player.id);
        if (!entry) return;
        entry.home ??= previousSlotSelected;
        if (newSlotSelected === entry.home) return;
        const delta = slotZoom(previousSlotSelected, newSlotSelected);
        if (delta !== 0 && onZoom) guarded(() => onZoom(player, entry.state, delta));
        // The wheel is the zoom here: the hand keeps its item.
        try { player.selectedSlotIndex = entry.home; } catch { /* the slot stays where the wheel left it */ }
    }, report));
    world.afterEvents.entityHurt?.subscribe(guard(`${scope} hurt`, ({ hurtEntity }) => {
        const entry = active.get(hurtEntity.id);
        if (entry) guarded(() => onExit(/** @type {Player} */ (hurtEntity), entry.state, 'hurt'));
    }, report), { entityTypes: ['minecraft:player'] });
    world.afterEvents.playerSpawn?.subscribe(guard(`${scope} spawn`, ({ player }) => {
        const entry = active.get(player.id);
        if (entry) guarded(() => onExit(player, entry.state, 'spawn'));
    }, report));
    world.afterEvents.playerLeave.subscribe(guard(`${scope} leave`, ({ playerId }) => {
        const entry = active.get(playerId);
        active.delete(playerId);
        if (entry && onLeave) guarded(() => onLeave(playerId, entry.state));
    }, report));
    return {
        begin, end, forget,
        /** @param {string} playerId */
        has: playerId => active.has(playerId),
        /** @param {string} playerId @returns {S|undefined} */
        state: playerId => active.get(playerId)?.state,
        /** Every open session, as [player id, state]. @returns {Array<[string, S]>} */
        list: () => [...active].map(([id, entry]) => /** @type {[string, S]} */ ([id, entry.state])),
        get size() { return active.size; },
    };
}
