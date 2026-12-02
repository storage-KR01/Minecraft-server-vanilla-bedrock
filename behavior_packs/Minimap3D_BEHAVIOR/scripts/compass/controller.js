// Pushes the compass to every player: the coordinates as the title text (prefix ifat:) and the bar as its subtitle
// (prefix ifac:). The strings are evaluated every second tick (100 ms) and sent only when one of them changed or 40
// ticks have passed, so a title lost on the way never leaves a stale strip behind; the bar itself is only rebuilt
// when the heading, the block position, the dimension or the markers changed (see feed.js). A disabled part is sent as its bare
// prefix, which the HUD document treats as "hide". The parts are switched per player by the commands /atlas3d:compass,
// /atlas3d:coords and /atlas3d:info (see atlas/commands.js) or by their aliases, the three script events below.
//
// The info line (biome and time, see info.js) is a third part with a title of its own (prefix ifati, see info-wire.js) that the HUD draws under the minimap. It shares the
// channel with the coordinates, so the two titles take turns: at most one title goes out in an interval, and when both are due the one that has waited longer goes first
// (the coordinates on a tie), so a player who walks, whose coordinates change every interval, still gets the line within a few ticks. The line is due when its text,
// its look, its border colour or its place changed (the clock moves a minute about every 17 ticks, the map is switched off, the player crouches), and every 40 ticks
// as a refresh; the coordinates and the bar are due exactly as they were. A player who turns the line off, or whose line has nothing to say, gets the bare prefix, which the
// HUD treats as "hide", and is refreshed like any title; a player who was never sent a line gets nothing. Whichever title goes out carries the current bar as its subtitle.
import { tell } from '../atlas/chat.js';
import { createReporter } from '../atlas/report.js';
import { createCompassFeed } from './feed.js';
import { createCompassState } from './state.js';
import { snapshot } from '../atlas/snapshot.js';
import { playersNow } from '../atlas/players-tick.js';
import { BAR_PREFIX, coordinatesText, titlePrefix } from './wire.js';
import { INFO_PREFIX, infoPlace, infoPrefix, infoTitle } from './info-wire.js';
import { textRoom } from './info-layout.js';
import { createInfoReader, infoParts } from './info.js';
import { hudStyle } from '../atlas/style.js';
import { effectiveHudColor, hudColor } from '../atlas/color.js';
import { minimapEnabled } from '../atlas/settings.js';
import { onPlayerScriptEvent } from '../atlas/script-events.js';
import { guard } from '../atlas/diag.js';

/** @typedef {import('@minecraft/server').Player} Player */
/** @typedef {import('@minecraft/server').RawMessage} RawMessage */
export const BAR_EVENT = 'icedfox_atlas:compass';
export const COORDS_EVENT = 'icedfox_atlas:coords';
export const INFO_EVENT = 'icedfox_atlas:info';
/** The switch each script event sets. @type {ReadonlyArray<[string, 'bar'|'coords'|'info']>} */
const EVENT_SWITCH = [[BAR_EVENT, 'bar'], [COORDS_EVENT, 'coords'], [INFO_EVENT, 'info']];
/** Ticks between two evaluations of the compass. */
export const COMPASS_INTERVAL = 2;
/** Ticks after which an unchanged payload is sent again: a player standing still gets one title every 2 seconds. */
export const REFRESH_TICKS = 40;
/** Minimum ticks between two log lines of the same scope for the same player. */
const REPORT_TICKS = 200;
const TITLE = Object.freeze({ fadeInDuration: 0, stayDuration: 2, fadeOutDuration: 0 });

/** @param {object} deps
 *  @param {typeof import('@minecraft/server').world} deps.world
 *  @param {typeof import('@minecraft/server').system} deps.system
 *  @param {import('./feed.js').PlaceSource} deps.places the map place store (saved places and deaths)
 *  @param {(scope:string, error:unknown)=>void} [deps.report]
 *  @param {ReturnType<typeof import('../atlas/startup.js').createStartup>} [deps.startup] the startup window shared with the minimap (atlas/startup.js): while it is open, the first
 *  updates of a player, the ones that build the bar, the title and the line for the first time, take the one heavy slot of a tick; absent: no staging */
export function installCompass({ world, system, places, startup, report = createReporter({ now: () => system.currentTick }) }) {
    const state = createCompassState({ report });
    const feed = createCompassFeed({ now: () => system.currentTick, places });
    const info = createInfoReader({ world, system });
    /** What each player last received as the coordinates title. @type {Map<string,{title:string,bar:string,tick:number}>} */
    const sent = new Map();
    /** What each player last received as the title of the line: the JSON of the message (or the bare prefix) and when. @type {Map<string,{key:string,tick:number}>} */
    const sentInfo = new Map();
    /** Last log tick per scope and player. @type {Map<string,number>} */
    const logged = new Map();
    /** @param {string} scope @param {string} playerId @param {unknown} error */
    function limited(scope, playerId, error) {
        const key = `${scope}:${playerId}`;
        if (system.currentTick - (logged.get(key) ?? -REPORT_TICKS) < REPORT_TICKS) return;
        logged.set(key, system.currentTick);
        report(scope, error);
    }
    /** The border colour the HUD wears now: `auto` follows where the player is, as the minimap's does (atlas/hud-colors.js). Only
     *  `auto` asks the world, and the dimension and the water flag come from this tick's snapshot, which the minimap has read already.
     *  @param {Player} player */
    function borderColor(player) {
        const color = hudColor(player);
        if (color !== 'auto') return color;
        let underwater = false, dimensionId;
        try { const here = snapshot(player); dimensionId = here.dimensionId; underwater = here.inWater; } catch { /* unknown: the style's own colours */ }
        return effectiveHudColor(color, { dimensionId, underwater });
    }
    /** The title of the line for a player: the message with its header, or the bare prefix when the switch is off or the line has nothing to say. The world is asked only
     *  for a player who has the line on. @param {Player} player @param {boolean} on @param {import('../atlas/style.js').HudStyle} style
     *  @param {import('../atlas/color.js').HudColor} color the border colour worn now @returns {string|RawMessage} */
    function lineFor(player, on, style, color) {
        if (!on) return INFO_PREFIX;
        const here = snapshot(player);
        const place = infoPlace(minimapEnabled(player), here.sneaking);
        // The strip is as wide as the frame of the player's map in this look, so the line is fitted to it (info-fit.js).
        const parts = infoParts(info.read(player, here.location, here.dimension), style, textRoom(style, place));
        return parts === undefined ? INFO_PREFIX : infoTitle(infoPrefix(style, color, place), parts);
    }
    /** The players the startup window has been opened for by the compass. @type {Set<string>} */
    const opened = new Set();
    /** @param {Player} player */
    function update(player) {
        // The startup window (atlas/startup.js): a player's first updates, which build the bar, the title and the line for the first time, wait for a tick no other heavy section has taken.
        const tick = system.currentTick;
        if (startup !== undefined && !opened.has(player.id)) { opened.add(player.id); startup.open(tick); }
        const cold = startup !== undefined && startup.active(tick) && (!sent.has(player.id) || (state.settingsFor(player).info && !sentInfo.has(player.id)));
        if (cold && !startup?.free(tick)) return;
        /** @type {string|RawMessage|undefined} */
        let line;
        /** @type {string|undefined} */
        let lineKey;
        let title, bar, on = false, style, color;
        try {
            const settings = state.settingsFor(player);
            on = settings.info;
            // One line for the HUD strip under the compass, with its colours in the text itself.
            // The minimap already read the location this tick: the shared snapshot answers without another native read.
            // The vanilla HUD style rides as a token after the prefix and draws plain coordinates (the atlas title is unchanged), and a chosen
            // border colour rides as one flag after it (none for the default colour: the title is as it was).
            style = hudStyle(player);
            color = borderColor(player);
            title = titlePrefix(style, color) + (settings.coords ? coordinatesText(snapshot(player).location, style) : '');
            bar = settings.bar ? feed.barFor(player) : BAR_PREFIX;
        } catch (error) {
            limited('compass', player.id, error);
            return;
        }
        // The line is the optional part: a failure to build it costs the line of this interval, never the coordinates or the bar. In the startup window the first update, which builds
        // the bar and the coordinates for the first time, leaves the line (the first biome and clock reads) to the next one.
        try {
            if (!(cold && !sent.has(player.id))) line = lineFor(player, on, style, color);
            lineKey = line === undefined ? undefined : typeof line === 'string' ? line : JSON.stringify(line);
        } catch (error) {
            limited('compass info', player.id, error);
        }
        const next = line === undefined || lineKey === undefined ? undefined : { line, key: lineKey };
        const last = sent.get(player.id), lastInfo = sentInfo.get(player.id);
        const titleDue = !last || last.title !== title || last.bar !== bar || tick - last.tick >= REFRESH_TICKS;
        // The bare prefix only clears a line the client may be showing: a player who was never sent one has nothing to clear, so is sent nothing (the title stream is the one of 0.8.2).
        const lineDue = next !== undefined && !(lastInfo === undefined && next.key === INFO_PREFIX) && (!lastInfo || lastInfo.key !== next.key || tick - lastInfo.tick >= REFRESH_TICKS);
        if (!titleDue && !lineDue) return;
        // One title an interval. Both due: the one that has waited longer goes first, the coordinates when neither was ever sent or the waits are equal.
        const sendLine = next !== undefined && lineDue && (!titleDue || (lastInfo ? tick - lastInfo.tick : Infinity) > (last ? tick - last.tick : Infinity));
        try {
            player.onScreenDisplay.setTitle(sendLine ? next.line : title, { ...TITLE, subtitle: bar });
            if (sendLine) sentInfo.set(player.id, { key: next.key, tick });
            else sent.set(player.id, { title, bar, tick });
            if (cold) startup?.spend(tick);
        } catch (error) {
            // Unsent: the coordinates forget what was sent so the next interval retries; the line keeps what the client last got, which is not what it should have (or is due for its
            // refresh), so it is due again.
            if (!sendLine) sent.delete(player.id);
            limited('compass send', player.id, error);
        }
    }
    system.runInterval(guard('compass update', () => {
        for (const player of playersNow(world, system)) update(player);
    }, report), COMPASS_INTERVAL);

    /** The one place a compass part is shown, hidden or switched, for the commands and the script events alike: `on` and `off` set
     *  it, any other request flips it, and the player is told in chat. Returns the new value.
     *  @param {Player} player @param {'bar'|'coords'|'info'} key @param {string} request */
    function change(player, key, request) {
        const next = state.set(player, key, request === 'on' ? true : request === 'off' ? false : !state.settingsFor(player)[key]);
        tell(player, `${key}_${next ? 'on' : 'off'}`, 'compass');
        return next;
    }
    for (const [event, key] of EVENT_SWITCH) onPlayerScriptEvent(event, (player, word) => change(player, key, word), report);
    world.afterEvents.playerLeave.subscribe(guard('compass leave', ({ playerId }) => {
        opened.delete(playerId);
        sent.delete(playerId);
        sentInfo.delete(playerId);
        feed.forget(playerId);
        info.forget(playerId);
        state.forget(playerId);
        for (const key of [...logged.keys()]) if (key.endsWith(`:${playerId}`)) logged.delete(key);
    }, report));
    return {
        change,
        /** The bar, coordinates and info switches of a player (read-only), for the menu to show their state. @param {Player} player */
        settings: player => state.settingsFor(player),
        /** Forgets the cached places of a player so the next bar is built from the saved lists (a death was retired). @param {Player} player */
        refresh: player => feed.forget(player.id),
        /** Work counters for diagnostics and tests: bars built (not served from the feed's memo). */
        stats: () => feed.stats(),
        /** The subtitle (prefix included) a player last received, for the development probe (dev/compass-diag.js). @param {string} playerId */
        lastBar: playerId => sent.get(playerId)?.bar,
    };
}
