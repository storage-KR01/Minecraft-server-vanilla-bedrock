// chest-sort/src/config.ts
/*! ======================================================================
 *  Chest Sort and Quick Stack - settings
 *
 *  Edit the values below, save, and restart the world. Operators can also
 *  change any of them in game without editing this file:
 *      /sortconfig                        lists the settings
 *      /sortconfig quickStackRadius 12    changes one (saved in the world)
 *
 *  Commands for everyone: /sort (the chest you look at), /sortinv (your
 *  inventory), /quickstack (matching items into nearby chests, also /qs).
 *
 *  sneakTap               Sneak and tap a chest: quick-stack your matching
 *                         items into it, then sort it. Works on chests,
 *                         trapped chests, barrels and shulker boxes.
 *  sneakTapIgnoresBlocks  While holding a block, sneak-tapping places the block
 *                         as usual instead of sorting.
 *  sortOnClose            Sort a chest every time someone closes it.
 *  quickStackRadius       How far /quickstack looks for chests, in blocks.
 *  quickStackHotbar       /quickstack also empties matching hotbar items.
 *  quickStackIntoEmpty    Also fill chests that are completely empty.
 *                         false: only chests that already hold that item.
 *  sortInventoryHotbar    /sortinv also sorts the hotbar.
 *  sortBy                 "category" (tools, weapons, armor, food, blocks,
 *                         the rest, then by name) or "name" (alphabetical).
 *  ====================================================================== */
var CONFIG = {
  sneakTap: true,
  sneakTapIgnoresBlocks: true,
  sortOnClose: false,
  quickStackRadius: 8,
  quickStackHotbar: false,
  quickStackIntoEmpty: false,
  sortInventoryHotbar: false,
  sortBy: "category"
};

// chest-sort/src/main.ts
import { BlockTypes as BlockTypes2, system as system2, world as world2 } from "@minecraft/server";

// shared/commands.ts
import {
  CommandPermissionLevel,
  CustomCommandStatus,
  Player,
  system
} from "@minecraft/server";
function originPlayer(origin) {
  const source = origin.sourceEntity;
  return source instanceof Player ? source : void 0;
}
function register(registry, namespace, command) {
  const params = command.params ?? [];
  const toParam = (p) => ({ name: p.name, type: p.type });
  registry.registerCommand(
    {
      name: `${namespace}:${command.name}`,
      description: command.description,
      permissionLevel: command.op ? CommandPermissionLevel.GameDirectors : CommandPermissionLevel.Any,
      cheatsRequired: false,
      mandatoryParameters: params.filter((p) => !p.optional).map(toParam),
      optionalParameters: params.filter((p) => p.optional).map(toParam)
    },
    (origin, ...args) => {
      const player = originPlayer(origin);
      if (!player && !command.consoleOk) {
        return { status: CustomCommandStatus.Failure, message: "Only a player can use this command." };
      }
      system.run(() => {
        const ctx = {
          player,
          reply: (message) => player?.isValid ? player.sendMessage(message) : console.log(message)
        };
        try {
          command.run(ctx, ...args);
        } catch (error) {
          console.error(`/${command.name} failed: ${String(error)}`);
          ctx.reply("§cThat command failed. The error is in the content log.");
        }
      });
      return { status: CustomCommandStatus.Success };
    }
  );
}

// shared/settings.ts
import { CustomCommandParamType as CustomCommandParamType2 } from "@minecraft/server";

// shared/store.ts
import { world } from "@minecraft/server";
var MAX_VALUE = 32e3;
function getJson(key, fallback) {
  const raw = world.getDynamicProperty(key);
  if (typeof raw !== "string") return fallback;
  try {
    return JSON.parse(raw);
  } catch {
    console.warn(`Could not read saved data for ${key}; using defaults.`);
    return fallback;
  }
}
function setJson(key, value) {
  const raw = JSON.stringify(value);
  if (raw.length > MAX_VALUE) {
    console.warn(`Saved data for ${key} is too large (${raw.length} characters).`);
    return false;
  }
  world.setDynamicProperty(key, raw);
  return true;
}

// shared/settings.ts
function applySaved(config, storeKey) {
  const saved = getJson(storeKey, {});
  for (const [key, value] of Object.entries(saved)) {
    if (key in config && typeof config[key] === typeof value) config[key] = value;
  }
}
function parse(current, raw) {
  const text = raw.trim();
  if (typeof current === "boolean") {
    if (/^(true|on|yes|1)$/i.test(text)) return true;
    if (/^(false|off|no|0)$/i.test(text)) return false;
    return void 0;
  }
  if (typeof current === "number") {
    const n = Number(text);
    return Number.isFinite(n) ? n : void 0;
  }
  return text;
}
function apply(name, config, storeKey, onChange, reply, key, value) {
  if (!key) {
    reply(`§7${name}: ` + Object.entries(config).map(([k, v]) => `${k}=${JSON.stringify(v)}`).join(", "));
    reply(`§7Change one with /${name} setting number (booleans as 1 or 0), or /${name}text setting words. Defaults are at the top of the script.`);
    return;
  }
  if (!(key in config)) {
    reply(`§cNo setting called ${key}. Settings: ${Object.keys(config).join(", ")}`);
    return;
  }
  if (value === void 0) {
    reply(`§7${key} = ${JSON.stringify(config[key])}`);
    return;
  }
  const parsed = parse(config[key], value);
  if (parsed === void 0) {
    reply(`§c${key} needs a ${typeof config[key]} value.`);
    return;
  }
  config[key] = parsed;
  const saved = getJson(storeKey, {});
  saved[key] = parsed;
  setJson(storeKey, saved);
  onChange?.(key);
  reply(`§a${key} is now ${JSON.stringify(parsed)}.`);
}
function configCommands(name, config, storeKey, onChange) {
  return [
    {
      name,
      description: "List the settings, or change one to a number (operators). Saved in the world.",
      op: true,
      consoleOk: true,
      params: [
        { name: "setting", type: CustomCommandParamType2.String, optional: true },
        { name: "number", type: CustomCommandParamType2.Float, optional: true }
      ],
      run({ reply }, key, number) {
        apply(name, config, storeKey, onChange, reply, key, typeof number === "number" ? String(number) : void 0);
      }
    },
    {
      name: `${name}text`,
      description: "Change a setting to a word or text, like on, off or a block name (operators). Saved in the world.",
      op: true,
      consoleOk: true,
      params: [
        { name: "setting", type: CustomCommandParamType2.String },
        { name: "text", type: CustomCommandParamType2.String }
      ],
      run({ reply }, key, text) {
        apply(name, config, storeKey, onChange, reply, key, text);
      }
    }
  ];
}

// chest-sort/src/sorting.ts
import { BlockTypes, BlockVolume, ItemLockMode } from "@minecraft/server";
var CONTAINER_TYPES = [
  "minecraft:chest",
  "minecraft:trapped_chest",
  "minecraft:barrel",
  "minecraft:undyed_shulker_box",
  ...["white", "orange", "magenta", "light_blue", "yellow", "lime", "pink", "gray", "light_gray", "cyan", "purple", "blue", "brown", "green", "red", "black"].map((c) => `minecraft:${c}_shulker_box`)
];
var CONTAINER_SET = new Set(CONTAINER_TYPES);
function isStorage(block) {
  return Boolean(block && CONTAINER_SET.has(block.typeId));
}
function containerOf(block) {
  if (!isStorage(block)) return void 0;
  return block.getComponent("minecraft:inventory")?.container;
}
var WEAPONS = /^minecraft:(.*_sword|bow|crossbow|trident|mace|arrow|spectral_arrow|tipped_arrow)$/;
function category(item) {
  if (item.hasTag("minecraft:is_tool")) return 0;
  if (WEAPONS.test(item.typeId) || item.hasTag("minecraft:is_sword") || item.hasTag("minecraft:arrow")) return 1;
  if (item.hasTag("minecraft:is_armor") || /^minecraft:(shield|elytra)$/.test(item.typeId)) return 2;
  if (item.hasTag("minecraft:is_food")) return 3;
  if (BlockTypes.get(item.typeId)) return 4;
  return 5;
}
function compare(a, b) {
  if (CONFIG.sortBy === "category") {
    const c = category(a) - category(b);
    if (c) return c;
  }
  const name = a.typeId.localeCompare(b.typeId);
  if (name) return name;
  const tag = (a.nameTag ?? "").localeCompare(b.nameTag ?? "");
  if (tag) return tag;
  return b.amount - a.amount;
}
function arrange(items) {
  const merged = [];
  for (const item of items) {
    const left = item.clone();
    let amount = left.amount;
    for (const target of merged) {
      if (amount <= 0) break;
      if (!target.isStackable || target.amount >= target.maxAmount || !target.isStackableWith(left)) continue;
      const move = Math.min(target.maxAmount - target.amount, amount);
      target.amount += move;
      amount -= move;
    }
    if (amount > 0) {
      left.amount = amount;
      merged.push(left);
    }
  }
  return merged.sort(compare);
}
function sortSlots(container, from, to) {
  const movable = [];
  const free = [];
  for (let i = from; i < to; i++) {
    const item = container.getItem(i);
    if (!item) {
      free.push(i);
      continue;
    }
    if (item.lockMode !== ItemLockMode.none) continue;
    movable.push(item);
    free.push(i);
  }
  const arranged = arrange(movable);
  free.forEach((slot, n) => container.setItem(slot, arranged[n]));
  return arranged.length;
}
function sortContainer(container) {
  return sortSlots(container, 0, container.size);
}
function sortInventory(player, includeHotbar) {
  const container = player.getComponent("inventory")?.container;
  if (!container) return 0;
  return sortSlots(container, includeHotbar ? 0 : 9, container.size);
}
function findStorage(dimension, center, radius) {
  const r = Math.max(1, Math.min(32, Math.floor(radius)));
  const { min, max } = dimension.heightRange;
  const from = { x: Math.floor(center.x) - r, y: Math.max(min, Math.floor(center.y) - r), z: Math.floor(center.z) - r };
  const to = { x: Math.floor(center.x) + r, y: Math.min(max, Math.floor(center.y) + r), z: Math.floor(center.z) + r };
  const found = [];
  const skip = /* @__PURE__ */ new Set();
  let locations = [];
  try {
    const volume = dimension.getBlocks(new BlockVolume(from, to), { includeTypes: CONTAINER_TYPES });
    for (const l of volume.getBlockLocationIterator()) locations.push({ x: l.x, y: l.y, z: l.z });
  } catch {
    return found;
  }
  locations.sort((a, b) => dist(a, center) - dist(b, center));
  for (const l of locations) {
    const k = `${l.x},${l.y},${l.z}`;
    if (skip.has(k)) continue;
    const block = dimension.getBlock(l);
    if (!isStorage(block)) continue;
    const container = containerOf(block);
    if (!container) continue;
    found.push(block);
    if (container.size > 27) {
      for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const n = dimension.getBlock({ x: l.x + dx, y: l.y, z: l.z + dz });
        if (n && n.typeId === block.typeId && (n.getComponent("minecraft:inventory")?.container?.size ?? 0) > 27) skip.add(`${n.x},${n.y},${n.z}`);
      }
    }
  }
  return found;
}
function dist(a, b) {
  return (a.x + 0.5 - b.x) ** 2 + (a.y + 0.5 - b.y) ** 2 + (a.z + 0.5 - b.z) ** 2;
}
function typesIn(container) {
  const set = /* @__PURE__ */ new Set();
  for (let i = 0; i < container.size; i++) {
    const item = container.getItem(i);
    if (item) set.add(item.typeId);
  }
  return set;
}
function quickStack(player, targets, includeHotbar) {
  const inventory = player.getComponent("inventory")?.container;
  const result = { stacks: 0, items: 0, containers: 0 };
  if (!inventory || !targets.length) return result;
  const known = targets.map((c) => ({ container: c, types: typesIn(c), used: false }));
  for (let slot = includeHotbar ? 0 : 9; slot < inventory.size; slot++) {
    const item = inventory.getItem(slot);
    if (!item || item.lockMode !== ItemLockMode.none || item.keepOnDeath) continue;
    const original = item.amount;
    let remaining = item;
    for (const target of known) {
      if (!remaining) break;
      const wants = target.types.has(remaining.typeId) || CONFIG.quickStackIntoEmpty && target.types.size === 0;
      if (!wants) continue;
      const rest = target.container.addItem(remaining);
      if (rest && rest.amount === remaining.amount) continue;
      target.used = true;
      target.types.add(remaining.typeId);
      remaining = rest;
    }
    const left = remaining?.amount ?? 0;
    if (left !== original) {
      result.stacks++;
      result.items += original - left;
      inventory.setItem(slot, remaining);
    }
  }
  result.containers = known.filter((k) => k.used).length;
  return result;
}

// chest-sort/src/main.ts
var SETTINGS_KEY = "cs:settings";
var lastTap = /* @__PURE__ */ new Map();
function label(block) {
  return block.typeId.replace(/^(minecraft|lic):/, "").replace(/_/g, " ");
}
// Lilium stores each upgraded chest in a separate entity. Match only the
// entity at the selected block, and leave ambiguous or unready chests alone.
const liliumChestSizes = new Map([
  ["lic:dirt_chest", 1],
  ["lic:copper_chest", 45],
  ["lic:iron_chest", 54],
  ["lic:gold_chest", 81],
  ["lic:diamond_chest", 108],
  ["lic:obsidian_chest", 108]
]);
function liliumContainerOf(block) {
  const size = liliumChestSizes.get(block?.typeId);
  if (!size) return;
  const { x, y, z } = block.location;
  const matches = block.dimension.getEntities({
    type: "lic:chest_inventory",
    location: block.center(),
    maxDistance: 0.9
  }).filter(({ location }) =>
    Math.floor(location.x) === x && Math.floor(location.y) === y && Math.floor(location.z) === z
  );
  if (matches.length !== 1) return;
  const container = matches[0].getComponent("minecraft:inventory")?.container;
  if (container?.size === size) return container;
}
function sortLookedAt(player, reply) {
  const block = player.getBlockFromViewDirection({ maxDistance: 6 })?.block;
  const container = containerOf(block) ?? liliumContainerOf(block);
  if (!block || !container) {
    reply("§cLook at a chest, barrel or shulker box and try again.");
    return;
  }
  const stacks = sortContainer(container);
  reply(`§aSorted the ${label(block)}: ${stacks} stacks.`);
}
function quickStackNearby(player, reply) {
  const blocks = findStorage(player.dimension, player.location, CONFIG.quickStackRadius);
  const targets = blocks.map(containerOf).filter((c) => Boolean(c));
  if (!targets.length) {
    reply(`§cNo chests within ${CONFIG.quickStackRadius} blocks.`);
    return;
  }
  const r = quickStack(player, targets, CONFIG.quickStackHotbar);
  if (!r.items) {
    reply(`§7Nothing to stack: none of the ${targets.length} chests nearby holds what you carry.`);
    return;
  }
  reply(`§aQuick stacked ${r.items} items (${r.stacks} stacks) into ${r.containers} chest${r.containers === 1 ? "" : "s"}.`);
}
var commands = [
  {
    name: "sort",
    description: "Sort the chest, barrel or shulker box you are looking at.",
    run({ player, reply }) {
      if (player) sortLookedAt(player, reply);
    }
  },
  {
    name: "sortinv",
    description: "Sort your inventory.",
    run({ player, reply }) {
      if (!player) return;
      const stacks = sortInventory(player, CONFIG.sortInventoryHotbar);
      reply(`§aSorted your inventory: ${stacks} stacks${CONFIG.sortInventoryHotbar ? "" : " (hotbar left alone)"}.`);
    }
  },
  {
    name: "quickstack",
    description: "Move matching items from your inventory into nearby chests that already hold them.",
    run({ player, reply }) {
      if (player) quickStackNearby(player, reply);
    }
  },
  {
    name: "qs",
    description: "Same as /quickstack.",
    run({ player, reply }) {
      if (player) quickStackNearby(player, reply);
    }
  },
  ...configCommands("sortconfig", CONFIG, SETTINGS_KEY)
];
system2.beforeEvents.startup.subscribe(({ customCommandRegistry }) => {
  for (const command of commands) register(customCommandRegistry, "cs", command);
});
world2.beforeEvents.playerInteractWithBlock.subscribe((event) => {
  if (!CONFIG.sneakTap) return;
  const { player, block, itemStack } = event;
  if (!player.isSneaking || !isStorage(block)) return;
  if (CONFIG.sneakTapIgnoresBlocks && itemStack && BlockTypes2.get(itemStack.typeId)) return;
  event.cancel = true;
  if (!event.isFirstEvent) return;
  const now = system2.currentTick;
  if ((lastTap.get(player.id) ?? -100) > now - 10) return;
  lastTap.set(player.id, now);
  system2.run(() => {
    if (!player.isValid) return;
    const container = containerOf(block);
    if (!container) return;
    const r = quickStack(player, [container], CONFIG.quickStackHotbar);
    const stacks = sortContainer(container);
    const moved = r.items ? `put ${r.items} items in and ` : "";
    player.sendMessage(`§aSneak-tap: ${moved}sorted the ${label(block)} (${stacks} stacks).`);
  });
});
world2.afterEvents.blockContainerClosed.subscribe((event) => {
  if (!CONFIG.sortOnClose) return;
  const block = event.block;
  if (!isStorage(block)) return;
  const container = containerOf(block);
  if (container) sortContainer(container);
});
world2.afterEvents.playerLeave.subscribe(({ playerId }) => lastTap.delete(playerId));
world2.afterEvents.worldLoad.subscribe(() => {
  applySaved(CONFIG, SETTINGS_KEY);
});
