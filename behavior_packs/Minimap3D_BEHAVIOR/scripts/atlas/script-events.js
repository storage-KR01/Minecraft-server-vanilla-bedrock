// The add-on's script events (`/scriptevent icedfox_atlas:<name> [word]`), the aliases of its slash commands, on one subscription: each
// is answered only for a player, with its message trimmed and lower-cased. An event of any other namespace costs one lookup. Every
// answer runs on its own: one that throws is reported and the others still run.
import { system } from '@minecraft/server';
import { createReporter } from './report.js';

/** @typedef {(player: import('@minecraft/server').Player, word: string) => void} ScriptEventHandler */
/** @typedef {(scope: string, error: unknown) => void} Report */
/** Where an answer that throws is told when its subscriber gave no reporter of its own: rate-limited like every log line of the add-on. */
const fallback = createReporter({ now: () => system.currentTick });
/** @type {Map<string, Array<{ answer: ScriptEventHandler, report: Report }>>} */
const handlers = new Map();
let subscribed = false;

/** Answers the script event `id` for the player who sent it. @param {string} id @param {ScriptEventHandler} handler
 *  @param {Report} [report] where a failure of the handler is told */
export function onPlayerScriptEvent(id, handler, report = fallback) {
    if (!subscribed) {
        subscribed = true;
        system.afterEvents.scriptEventReceive.subscribe(({ id: eventId, message, sourceEntity }) => {
            const answers = handlers.get(eventId);
            if (!answers || !sourceEntity || sourceEntity.typeId !== 'minecraft:player') return;
            const word = String(message ?? '').trim().toLowerCase();
            const player = /** @type {import('@minecraft/server').Player} */ (sourceEntity);
            for (const { answer, report: tell } of answers) {
                try { answer(player, word); } catch (error) { tell(`script event ${eventId}`, error); }
            }
        });
    }
    const entry = { answer: handler, report };
    const answers = handlers.get(id);
    if (answers) answers.push(entry);
    else handlers.set(id, [entry]);
}
