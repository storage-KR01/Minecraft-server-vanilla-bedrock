// The time the add-on's scripts began to run: main.js imports this module first, so it is evaluated before every other one, and the
// `loaded` line says how long they took to evaluate (the user's game, 2026-11-16: a spike of 1,102 ms when the world loaded, and nothing
// in the log to tell whose it was). Parsing the modules happens before any of them runs and is not in it.

/** Date.now() when the first module of the add-on was evaluated. */
export const LOAD_STARTED = Date.now();
