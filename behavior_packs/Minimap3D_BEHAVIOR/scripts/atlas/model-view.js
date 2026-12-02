// The model view (`/atlas3d:model`): the game itself draws the world around the player from a raised, angled camera.
// The camera rises from the player's eyes to a point above and south of them, looking north and
// down through a narrow field of view (a far, narrow camera flattens perspective: the world reads with little perspective), with the game's own
// textures, light and shadows. The player stays where they stand: walking and looking are locked (atlas/input-recovery.js journals the
// lock, so a crash or a reload gives them back), and the controls move the model instead:
//   WASD or the stick   moves the model (up to PAN_LIMIT blocks away, the land the game has loaded)
//   the mouse wheel     zooms (any change of the hotbar slot; the slot is put back)
//   jump                turns the model a quarter (north, east, south, west at the top)
//   sneak or the book   leaves: the camera comes back down to the eyes
// Taking damage leaves too, so nobody is hurt unseen. The controls are the ones of every view that takes the inputs
// (atlas/input-session.js). Stable Script API only: Camera.setCamera with the minecraft:free preset and easing, Camera.setFov,
// InputInfo.getMovementVector.
import { InputPermissionCategory, system, world } from '@minecraft/server';
import { tell } from './chat.js';
import { createInputSessions, slotZoom } from './input-session.js';
import { guard } from './diag.js';

export { slotZoom };

// The values of the engine's EasingType enum (strings in @minecraft/server 2.9.0), named here so the module loads wherever the enum is
// not exported (the test mocks).
const EasingType = Object.freeze({ InOutSine: /** @type {import('@minecraft/server').EasingType} */ ('InOutSine'),
    Linear: /** @type {import('@minecraft/server').EasingType} */ ('Linear'), OutSine: /** @type {import('@minecraft/server').EasingType} */ ('OutSine') });

/** The camera's distance to the point it looks at, a zoom level each (blocks): closest first. */
export const MODEL_ZOOMS = Object.freeze([22, 36, 56, 84]);
export const DEFAULT_ZOOM = 1;
/** How far the camera looks down (degrees) and its field of view: steep enough to see the tops, narrow enough to keep perspective low. */
export const MODEL_PITCH = 50;
export const MODEL_FOV = 32;
/** How far the model can be moved from the player (blocks): the client draws only the land around the player. */
export const PAN_LIMIT = 72;
/** Blocks a tick at full stick, a tenth of the zoom distance: the model moves across the screen at the same pace at every zoom. */
export const PAN_RATE = 0.1;
/** The flight up and down (seconds) and the easing of every camera move after it (seconds). */
export const FLY_SECONDS = 1.4;
export const FOLLOW_SECONDS = 0.15;
const CHAT = 'map';
/** Looking north, east, south, west: the yaw of each facing (Bedrock: 0 faces south, 90 west, 180 north, -90 east). */
const YAWS = Object.freeze([180, -90, 0, 90]);
const LOCKED = Object.freeze([InputPermissionCategory.Camera, InputPermissionCategory.MoveForward, InputPermissionCategory.MoveBackward,
    InputPermissionCategory.MoveLeft, InputPermissionCategory.MoveRight]);

/** Where the camera stands and how it turns to look at `focus` from `distance` blocks, facing `facing` (0 north .. 3 west).
 *  @param {{x:number,y:number,z:number}} focus @param {number} distance @param {number} facing
 *  @returns {{location:{x:number,y:number,z:number}, rotation:{x:number,y:number}}} */
export function cameraPose(focus, distance, facing) {
    const yaw = YAWS[((facing % 4) + 4) % 4];
    const rad = yaw * Math.PI / 180, pitch = MODEL_PITCH * Math.PI / 180;
    const forwardX = -Math.sin(rad), forwardZ = Math.cos(rad);
    const back = distance * Math.cos(pitch), up = distance * Math.sin(pitch);
    return {
        location: { x: focus.x - forwardX * back, y: focus.y + up, z: focus.z - forwardZ * back },
        rotation: { x: MODEL_PITCH, y: yaw },
    };
}
/** The world move of a stick move: forward goes up the screen (the way the camera faces), the stick's x goes left.
 *  @param {{x:number,y:number}} move @param {number} facing @param {number} step blocks at full stick @returns {{x:number,z:number}} */
export function panStep(move, facing, step) {
    const rad = YAWS[((facing % 4) + 4) % 4] * Math.PI / 180;
    const forwardX = -Math.sin(rad), forwardZ = Math.cos(rad);
    // Right of the view is (-forwardZ, forwardX); the stick's x is positive to the left.
    const x = forwardX * move.y + forwardZ * move.x;
    const z = forwardZ * move.y - forwardX * move.x;
    return { x: Math.round(x * step * 1000) / 1000, z: Math.round(z * step * 1000) / 1000 };
}
/** Keeps a pan within PAN_LIMIT of the player. @param {{x:number,z:number}} pan @returns {{x:number,z:number}} */
export function clampPan(pan) {
    const length = Math.hypot(pan.x, pan.z);
    return length <= PAN_LIMIT ? pan : { x: pan.x * PAN_LIMIT / length, z: pan.z * PAN_LIMIT / length };
}
/** @param {{input:{acquire:(player:any, categories:readonly any[])=>boolean, release:(player:any)=>void}, report:(scope:string, error:unknown)=>void}} deps */
export function installModelView({ input, report }) {
    /** @typedef {{pan:{x:number,z:number}, zoom:number, facing:number, sent:string}} ModelState */
    /** Players whose camera is still flying down: they cannot open it again until it lands. @type {Set<string>} */
    const landing = new Set();
    /** @type {ReturnType<typeof createInputSessions<ModelState>>} */
    const sessions = createInputSessions({
        input, report, scope: 'model view', locked: LOCKED,
        // A respawn closes it quietly: the camera is the new life's.
        onExit: (player, _state, reason) => { close(player, reason === 'spawn'); },
        // Jump turns the model a quarter.
        onJump: (player, state) => { state.facing = (state.facing + 1) % 4; aim(player, state, 0.6, EasingType.InOutSine); },
        onZoom: (player, state, delta) => {
            const zoom = Math.max(0, Math.min(MODEL_ZOOMS.length - 1, state.zoom + delta));
            if (zoom === state.zoom) return;
            state.zoom = zoom;
            aim(player, state, 0.4, EasingType.OutSine);
        },
        onLeave: playerId => { landing.delete(playerId); },
    });

    /** @param {import('@minecraft/server').Player} player @param {ModelState} state @param {number} seconds
     *  @param {import('@minecraft/server').EasingType} easing */
    function aim(player, state, seconds, easing) {
        const at = player.location;
        const focus = { x: at.x + state.pan.x, y: at.y, z: at.z + state.pan.z };
        const pose = cameraPose(focus, MODEL_ZOOMS[state.zoom], state.facing);
        const key = `${pose.location.x.toFixed(2)},${pose.location.y.toFixed(2)},${pose.location.z.toFixed(2)},${state.facing}`;
        if (key === state.sent) return;
        state.sent = key;
        player.camera.setCamera('minecraft:free', { ...pose, easeOptions: { easeTime: seconds, easeType: easing } });
    }
    /** @param {import('@minecraft/server').Player} player */
    function open(player) {
        if (sessions.has(player.id) || landing.has(player.id)) return false;
        /** @type {ModelState} */
        const state = { pan: { x: 0, z: 0 }, zoom: DEFAULT_ZOOM, facing: 0, sent: '' };
        if (!sessions.begin(player, state)) { tell(player, 'model_busy', CHAT); return false; }
        try {
            // From the eyes, at once, then up to the model: the world turns into the map.
            player.camera.setCamera('minecraft:free', { location: player.getHeadLocation(), rotation: player.getRotation() });
            system.run(guard('model view', () => {
                if (!player.isValid || sessions.state(player.id) !== state) return;
                try {
                    aim(player, state, FLY_SECONDS, EasingType.InOutSine);
                    player.camera.setFov({ fov: MODEL_FOV, easeOptions: { easeTime: FLY_SECONDS, easeType: EasingType.InOutSine } });
                } catch (error) { report('model view', error); close(player); }
            }, report));
        } catch (error) {
            report('model view', error);
            sessions.end(player);
            return false;
        }
        tell(player, 'model_on', CHAT);
        return true;
    }
    /** @param {import('@minecraft/server').Player} player @param {boolean} [quiet] */
    function close(player, quiet = false) {
        // The lock is given back once the camera has landed (below).
        if (sessions.end(player, false) === undefined) return false;
        landing.add(player.id);
        try {
            // Back down to the eyes, then the player's own camera and field of view.
            player.camera.setCamera('minecraft:free', { location: player.getHeadLocation(), rotation: player.getRotation(),
                easeOptions: { easeTime: FLY_SECONDS * 0.6, easeType: EasingType.InOutSine } });
            player.camera.setFov();
        } catch (error) { report('model view', error); }
        system.runTimeout(guard('model view landing', () => {
            landing.delete(player.id);
            if (!player.isValid) return;
            try { player.camera.clear(); } catch (error) { report('model view', error); }
            input.release(player);
        }, report), Math.ceil(FLY_SECONDS * 0.6 * 20) + 2);
        if (!quiet) tell(player, 'model_off', CHAT);
        return true;
    }
    /** @param {import('@minecraft/server').Player} player @param {string} request on, off or nothing (switch) */
    function change(player, request) {
        if (request !== '' && request !== 'on' && request !== 'off') { tell(player, 'model_usage', CHAT); return false; }
        const want = request === '' ? !sessions.has(player.id) : request === 'on';
        return want ? open(player) : close(player);
    }

    system.runInterval(guard('model view tick', () => {
        if (sessions.size === 0) return;
        for (const [id, state] of sessions.list()) {
            const player = world.getEntity(id);
            if (!player?.isValid) { sessions.forget(id); continue; }
            try {
                const move = /** @type {import('@minecraft/server').Player} */ (player).inputInfo.getMovementVector();
                if (Math.hypot(move.x, move.y) > 0.05) {
                    const step = panStep(move, state.facing, MODEL_ZOOMS[state.zoom] * PAN_RATE);
                    state.pan = clampPan({ x: state.pan.x + step.x, z: state.pan.z + step.z });
                }
                aim(/** @type {import('@minecraft/server').Player} */ (player), state, FOLLOW_SECONDS, EasingType.Linear);
            } catch (error) { report('model view', error); }
        }
    }, report), 2);
    return { open, close, change, isActive: (/** @type {{id:string}} */ player) => sessions.has(player.id) };
}
