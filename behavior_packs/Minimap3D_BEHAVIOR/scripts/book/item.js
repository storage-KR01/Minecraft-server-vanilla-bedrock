// The Atlas item: a right-click with it calls `open` once (main.js: open the book or close the active map/model view), and every player is given
// one the first time they join (a player flag remembers it). Stable @minecraft/server: world.afterEvents.itemUse, playerInteractWithBlock, playerSpawn; ItemStack;
// the inventory container.
import { ItemStack, system, world } from '@minecraft/server';
import { guard } from '../atlas/diag.js';

export const BOOK_ITEM = 'icedfox_atlas:atlas_book';
export const GIVEN_PROPERTY = 'icedfox_atlas:book_given';
/** Ticks after a join before the item is given: the inventory is not ready the moment the player spawns. */
const JOIN_DELAY_TICKS = 40;

/** @param {import('@minecraft/server').ItemStack | undefined} stack */
export const isBookItem = stack => stack?.typeId === BOOK_ITEM;

/** Puts the item in the player's inventory; with the inventory full it drops at their feet. @param {import('@minecraft/server').Player} player */
export function giveBook(player) {
  const stack = new ItemStack(BOOK_ITEM, 1);
  const leftover = player.getComponent('minecraft:inventory')?.container?.addItem(stack);
  if (leftover) player.dimension.spawnItem(leftover, player.location);
}

/** @param {{ open: (player: import('@minecraft/server').Player) => unknown, report: (scope: string, error: unknown) => void }} deps */
export function installBookItem({ open, report }) {
  /** The tick of each player's last click with the item. @type {Map<string, number>} */
  const clicked = new Map();
  /** One click is one open: a click on a block can send both a use and a block interaction in the same tick, and the second closed
   *  the live map the first had opened. @param {import('@minecraft/server').Player} player */
  const click = player => {
    const tick = system.currentTick;
    if (clicked.get(player.id) === tick) return;
    clicked.set(player.id, tick);
    open(player);
  };
  world.afterEvents.itemUse.subscribe(guard('book item use', ({ source, itemStack }) => {
    if (isBookItem(itemStack) && source?.typeId === 'minecraft:player') click(source);
  }, report));
  // Some clients send a click on a block, not a use, for the same right-click.
  world.afterEvents.playerInteractWithBlock.subscribe(guard('book item use', ({ player, itemStack, isFirstEvent }) => {
    if (isFirstEvent && isBookItem(itemStack)) click(player);
  }, report));
  world.afterEvents.playerLeave.subscribe(guard('book item leave', ({ playerId }) => { clicked.delete(playerId); }, report));
  /** @param {import('@minecraft/server').Player} player */
  const giveOnce = player => {
    try {
      if (player.isValid === false || player.getDynamicProperty(GIVEN_PROPERTY) === true) return;
      giveBook(player);
      player.setDynamicProperty(GIVEN_PROPERTY, true);
    } catch (error) { report('book item', error); }
  };
  world.afterEvents.playerSpawn.subscribe(guard('book item join', ({ player, initialSpawn }) => {
    if (initialSpawn) system.runTimeout(() => giveOnce(player), JOIN_DELAY_TICKS);
  }, report));
}
