// Showing a server form to a player and talking to them, shared by the book, its cards and its Settings page. Pure of game imports:
// the scheduler is injected, so the retries are tested without the game.
import { send } from '../atlas/chat.js';

/** How long a form waits for a free screen (the chat closing, the old form still closing): one tick per attempt, so the next form
 *  comes the first tick the game takes it, for about fifteen seconds. */
export const SHOW_ATTEMPTS = 300;

/**
 * @param {{ system: { runTimeout: (fn: () => void, ticks: number) => unknown } }} deps
 * @returns {{ valid: (player: any) => boolean, tell: (player: any, message: any) => void, show: (form: any, player: any) => Promise<any> }}
 */
export function createFormTools({ system }) {
  const wait = () => new Promise(resolve => system.runTimeout(resolve, 1));
  /** @param {any} player */
  const valid = player => { try { return player.isValid !== false; } catch { return false; } };
  /** A message in the player's chat, as it is (the book's lines carry no prefix); nothing for a player who left. */
  const tell = send;
  /** The form's answer, or undefined when the player left or the screen never came free. @param {any} form @param {any} player */
  async function show(form, player) {
    for (let attempt = 0; attempt < SHOW_ATTEMPTS; attempt++) {
      if (!valid(player)) return undefined;
      const result = await form.show(player);
      if (result.cancelationReason !== 'UserBusy') return result;
      await wait();
    }
    return undefined;
  }
  return { valid, tell, show };
}
