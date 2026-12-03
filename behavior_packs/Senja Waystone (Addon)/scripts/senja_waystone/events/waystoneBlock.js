import { GameMode, ItemStack, system, world } from "@minecraft/server";
import { apiWarn } from "../../0-lib/player/warn";
import { waystoneCache } from "../lib/cache/waystone";
import { waystoneInfo } from "../lib/waystone/info";
import { apiWaystoneSpace } from "../lib/waystone/space";
import { waystoneUICreate } from "../ui/createUI";

const WAYSTONE_TAG = "senjacraft:waystone";
const HALF_STATE = "senjacraft:waystone";
const BASE = 1;
const TOP = 2;
const freeSpace = new Set(["minecraft:air", "minecraft:lava", "minecraft:water"]);
const brokenPairs = new Set();

function waystoneId(dimension, { x, y, z }) {
  return `${dimension.id.replace("minecraft:", "")}/${x},${y},${z}`;
}

function canFitWaystone(block) {
  const { y } = block.location;
  return y + 1 < block.dimension.heightRange.max && freeSpace.has(block.above()?.typeId);
}

export function beforeWaystonePlace(event) {
  if (!canFitWaystone(event.block)) event.cancel = true;
}

world.afterEvents.playerPlaceBlock.subscribe(({ block, player }) => {
  if (!block.hasTag(WAYSTONE_TAG) || block.permutation.getState(HALF_STATE) !== 0) return;
  if (!canFitWaystone(block)) return;
  apiWaystoneSpace.setOff(player, block);
  waystoneUICreate(player, block);
});

world.beforeEvents.playerBreakBlock.subscribe(event => {
  const { block, dimension, player } = event;
  if (!block.hasTag(WAYSTONE_TAG)) return;

  const { x, y, z } = block.location;
  const baseY = block.permutation.getState(HALF_STATE) === TOP ? y - 1 : y;
  const id = waystoneId(dimension, { x, y: baseY, z });
  const record = waystoneCache.getWaystone(id);
  if (!record?.lock || player.id === record.owner || player.hasTag("admin")) return;

  event.cancel = true;
  system.run(() => apiWarn.notify(player, "block.warn.senja_waystone:waystone.locked", {
    type: "actionbar",
    sound: "warn.senjacraft:break"
  }));
});

world.afterEvents.playerBreakBlock.subscribe(({ block, brokenBlockPermutation, dimension, player }) => {
  if (!brokenBlockPermutation.hasTag(WAYSTONE_TAG)) return;

  const typeId = brokenBlockPermutation.type.id;
  const half = brokenBlockPermutation.getState(HALF_STATE);
  const { x, y, z } = block.location;
  const base = { x, y: half === TOP ? y - 1 : y, z };
  if (half === BASE || half === TOP) {
    // Both halves can be targeted by players in the same tick.
    const id = waystoneId(dimension, base);
    if (brokenPairs.has(id)) return;
    brokenPairs.add(id);
    system.run(() => brokenPairs.delete(id));

    const other = half === BASE ? block.above() : block.below();
    const otherHalf = half === BASE ? TOP : BASE;
    if (other?.typeId === typeId && other.permutation.getState(HALF_STATE) === otherHalf) {
      other.setType("minecraft:air");
    }
  }

  // The block's empty loot table also applies when the other half loses support.
  // Only a completed player break can return an item, including with Silk Touch.
  const center = { x: x + 0.5, y: y + 0.5, z: z + 0.5 };
  if (player.getGameMode() !== GameMode.Creative && world.gameRules.doTileDrops) {
    dimension.spawnItem(new ItemStack(typeId), center);
  }
  waystoneInfo.removeWaystone(base, dimension.id);
  dimension.playSound("block.senja_waystone:waystone.break", center);
});
