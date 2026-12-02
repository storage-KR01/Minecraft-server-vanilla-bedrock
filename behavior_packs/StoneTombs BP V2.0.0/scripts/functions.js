import {
  world,
  EquipmentSlot,
  ItemStack,
  system,
  BlockPermutation,
  EntityComponentTypes,
  ItemEnchantableComponent,
  PlayerPermissionLevel,
  CommandPermissionLevel
} from "@minecraft/server";
import { ModalFormData, ActionFormData } from "@minecraft/server-ui";

const GRAVE_TYPE = "new:tumba";
const XP_DROPPER_TYPE = "new:stonetombs_xp_dropper";
const XP_DROPPER_MAX = 12000;
const GRAVE_LAYOUT_VERSION = 2;
const INVENTORY_SLOTS = 36;
const EQUIPMENT_TOMB_SLOTS = {
  [EquipmentSlot.Head]: 36,
  [EquipmentSlot.Chest]: 37,
  [EquipmentSlot.Legs]: 38,
  [EquipmentSlot.Feet]: 39,
  [EquipmentSlot.Offhand]: 40
};
const EQUIPMENT_SLOTS = [
  EquipmentSlot.Head,
  EquipmentSlot.Chest,
  EquipmentSlot.Legs,
  EquipmentSlot.Feet,
  EquipmentSlot.Offhand
];
const DIMENSION_IDS = ["overworld", "nether", "the_end"];
const PLAYER_GRAVES_PROPERTY = "stonetombs_graves_v2";
const PLAYER_PENDING_PROPERTY = "stonetombs_pending_v2";
const PLAYER_TRACKING_PROPERTY = "stonetombs_tracking_v2";
const PLAYER_RECOVERY_MODE = "stonetombs_recovery_mode";
const PLAYER_PREVIEW = "stonetombs_preview";
const REMOVED_GRAVES_PROPERTY = "stonetombs_removed_v2";
const PLAYER_MODEL_SCORE = "modelTombs";
const PLAYER_COLOR_SCORE = "colorNameStatus";
const PENDING_DEATH_PROCESSING = new Set();

const DEFAULT_WORLD_PROPERTIES = {
  key_status: 0,
  owner_restriction: true,
  show_cords_item: true,
  show_cords_chat: true,
  lose_key: false,
  tombs_name: true,
  empty_inv: true,
  spawn_zombie: false,
  spawn_bones: false,
  st_safe_placement: true,
  st_store_xp_percent: 100,
  st_teleport_keys: true,
  st_teleport_level_cost: 0,
  st_tracking_enabled: true,
  st_grave_preview: true,
  st_access_mode: 0,
  st_public_after_minutes: 5,
  st_expiration_minutes: 0,
  st_expiration_action: 0,
  st_max_graves: 0,
  stonetombs_removed_v2: "[]"
};

const COLOR_CODES = [
  "§f", "§c", "§e", "§7", "§b", "§d", "§9", "§a", "§6",
  "§4", "§3", "§5", "§1", "§2", "§8"
];

const COLOR_NAME_CHOICES = [
  { translate: "stonetombs.color.default" },
  { translate: "stonetombs.color.red" },
  { translate: "stonetombs.color.yellow" },
  { translate: "stonetombs.color.grey" },
  { translate: "stonetombs.color.cyan" },
  { translate: "stonetombs.color.purple" },
  { translate: "stonetombs.color.blue" },
  { translate: "stonetombs.color.green" },
  { translate: "stonetombs.color.orange" },
  { translate: "stonetombs.color.dark_red" },
  { translate: "stonetombs.color.dark_cyan" },
  { translate: "stonetombs.color.dark_purple" },
  { translate: "stonetombs.color.dark_blue" },
  { translate: "stonetombs.color.dark_green" },
  { translate: "stonetombs.color.dark_grey" }
];

function boolProp(id, fallback) {
  const value = world.getDynamicProperty(id);
  return value === undefined ? fallback : Boolean(value);
}

function numberProp(id, fallback) {
  const value = Number(world.getDynamicProperty(id));
  return Number.isFinite(value) ? value : fallback;
}

function translate(key, withArgs) {
  const msg = { translate: key };
  if (withArgs) msg.with = withArgs;
  return msg;
}

export function initializeWorldDefaults() {
  // Preserve the V1.8 access choice when an existing world is upgraded.
  if (world.getDynamicProperty("st_access_mode") === undefined && world.getDynamicProperty("owner_restriction") === false) {
    world.setDynamicProperty("st_access_mode", 3);
  }
  for (const [key, value] of Object.entries(DEFAULT_WORLD_PROPERTIES)) {
    if (world.getDynamicProperty(key) === undefined) {
      world.setDynamicProperty(key, value);
    }
  }

  // Smart Safe Grave Placement is a permanent core safety feature.
  // Old worlds may still contain the retired toggles; force them to the safe state.
  if (world.getDynamicProperty("st_safe_placement") !== true) {
    world.setDynamicProperty("st_safe_placement", true);
  }
  if (world.getDynamicProperty("st_void_platform") !== true) {
    world.setDynamicProperty("st_void_platform", true);
  }

  // The removed legacy access mode is migrated to Owner Only
  // so no grave becomes more permissive by accident.
  if (Number(world.getDynamicProperty("st_access_mode")) === 1) {
    world.setDynamicProperty("st_access_mode", 0);
    world.setDynamicProperty("owner_restriction", true);
  }

  // The temporary 30-second Grave Expire testing option was removed.
  // Existing worlds that still have 0.5 minutes saved are migrated to
  // the shortest production expiration time: 15 minutes.
  if (Number(world.getDynamicProperty("st_expiration_minutes")) === 0.5) {
    world.setDynamicProperty("st_expiration_minutes", 15);
  }
}

export function canConfigure(player) {
  if (!player) return false;

  // API 2.1+ exposes Minecraft's real permission levels.
  // This works for local worlds, Realms and dedicated servers.
  try {
    if (player.playerPermissionLevel === PlayerPermissionLevel.Operator) return true;
    return player.commandPermissionLevel >= CommandPermissionLevel.GameDirectors;
  } catch {
    return false;
  }
}

function safeJsonParse(value, fallback) {
  if (typeof value !== "string" || value.length === 0) return fallback;
  try {
    return JSON.parse(value);
  } catch {
    return fallback;
  }
}

function getRemovedGraveIds() {
  const data = safeJsonParse(world.getDynamicProperty(REMOVED_GRAVES_PROPERTY), []);
  return Array.isArray(data) ? data : [];
}

function markGraveRemoved(graveId) {
  if (!graveId) return;
  const ids = getRemovedGraveIds().filter(id => id !== graveId);
  ids.push(graveId);
  try { world.setDynamicProperty(REMOVED_GRAVES_PROPERTY, JSON.stringify(ids.slice(-200))); } catch {}
}

export function getPlayerGraves(player) {
  const data = safeJsonParse(player.getDynamicProperty(PLAYER_GRAVES_PROPERTY), []);
  if (!Array.isArray(data)) return [];
  const removed = new Set(getRemovedGraveIds());
  return removed.size ? data.filter(record => !removed.has(record?.id)) : data;
}

function savePlayerGraves(player, records) {
  try {
    player.setDynamicProperty(PLAYER_GRAVES_PROPERTY, JSON.stringify(records.slice(-100)));
  } catch {}
}

function addGraveRecord(player, record) {
  const records = getPlayerGraves(player);
  records.push(record);
  savePlayerGraves(player, records);
}

export function removeGraveRecord(player, graveId) {
  if (!player || !graveId) return;
  const records = getPlayerGraves(player);
  const next = records.filter(record => record.id !== graveId);
  savePlayerGraves(player, next);
}

function nextGraveNumber(player) {
  const current = Number(player.getDynamicProperty("stonetombs_grave_number")) || 0;
  const next = current + 1;
  player.setDynamicProperty("stonetombs_grave_number", next);
  return next;
}

function makeGraveId(player) {
  const ownerPart = String(player.id).replace(/[^a-zA-Z0-9]/g, "").slice(-4);
  const timePart = Date.now().toString(36).slice(-7);
  const randomPart = Math.floor(Math.random() * 46656).toString(36).padStart(3, "0");
  return `${ownerPart}${timePart}${randomPart}`;
}

export function getScore(player, objective) {
  try {
    const obj = world.scoreboard.getObjective(objective);
    return obj ? (obj.getScore(player) ?? 0) : 0;
  } catch {
    return 0;
  }
}

function blockIsAir(block) {
  if (!block) return false;
  try {
    const value = block.isAir;
    return typeof value === "function" ? Boolean(value.call(block)) : Boolean(value);
  } catch {
    return false;
  }
}

function blockIsLiquid(block) {
  if (!block) return false;
  try {
    const value = block.isLiquid;
    return typeof value === "function" ? Boolean(value.call(block)) : Boolean(value);
  } catch {
    return false;
  }
}

function blockIsSolidEnough(block) {
  if (!block) return false;
  try {
    // isSolid is newer than the API version used by this pack, so only use it when available.
    const value = block.isSolid;
    if (typeof value === "function") return Boolean(value.call(block));
    if (typeof value === "boolean") return value;
  } catch {}
  return !blockIsAir(block) && !blockIsLiquid(block);
}

function isAirOrWater(block) {
  if (!block) return false;
  try {
    return blockIsAir(block) || block.typeId === "minecraft:water" || block.typeId === "minecraft:flowing_water";
  } catch {
    return false;
  }
}

function isLava(block) {
  if (!block) return false;
  return block.typeId === "minecraft:lava" || block.typeId === "minecraft:flowing_lava";
}

function getBlock(dimension, x, y, z) {
  try {
    return dimension.getBlock({ x: Math.floor(x), y: Math.floor(y), z: Math.floor(z) });
  } catch {
    return undefined;
  }
}

function isSafeStandingPosition(dimension, x, y, z) {
  const feet = getBlock(dimension, x, y, z);
  const head = getBlock(dimension, x, y + 1, z);
  const floor = getBlock(dimension, x, y - 1, z);
  if (!feet || !head || !floor) return false;
  if (isLava(feet) || isLava(head) || isLava(floor)) return false;
  try {
    if (!(isAirOrWater(feet) && isAirOrWater(head) && blockIsSolidEnough(floor))) return false;
    const nearby = dimension.getEntities({
      type: GRAVE_TYPE,
      location: { x: x + 0.5, y, z: z + 0.5 },
      maxDistance: 1.25
    });
    return nearby.length === 0;
  } catch {
    return false;
  }
}

function dimensionYBounds(dimensionId) {
  if (String(dimensionId).includes("nether")) return { min: 2, max: 126 };
  if (String(dimensionId).includes("the_end")) return { min: 2, max: 254 };
  return { min: -62, max: 318 };
}

function findSafeGraveLocation(player) {
  const dimension = player.dimension;
  const original = {
    x: Math.floor(player.location.x),
    y: Math.floor(player.location.y),
    z: Math.floor(player.location.z)
  };
  const bounds = dimensionYBounds(dimension.id);
  const startY = Math.min(bounds.max, Math.max(bounds.min, original.y));
  const horizontalRadii = [0, 1, 2, 3, 4, 6, 8, 10];
  const verticalOffsets = [0, -1, 1, -2, 2, -3, 3, -4, 4, -6, 6, -8, 8, -12, 12, -16, 16, -24, 24];

  for (const radius of horizontalRadii) {
    const points = [];
    if (radius === 0) {
      points.push([0, 0]);
    } else {
      for (let dx = -radius; dx <= radius; dx++) {
        points.push([dx, -radius], [dx, radius]);
      }
      for (let dz = -radius + 1; dz <= radius - 1; dz++) {
        points.push([-radius, dz], [radius, dz]);
      }
    }
    for (const [dx, dz] of points) {
      for (const dy of verticalOffsets) {
        const y = startY + dy;
        if (y < bounds.min || y > bounds.max) continue;
        const x = original.x + dx;
        const z = original.z + dz;
        if (isSafeStandingPosition(dimension, x, y, z)) {
          return { location: { x, y, z }, generatedPlatform: false };
        }
      }
    }
  }

  // Secondary column scan is especially useful when the player died while falling or in the End void.
  const scanTop = String(dimension.id).includes("the_end") ? 96 : Math.min(bounds.max, startY + 48);
  const scanBottom = String(dimension.id).includes("the_end") ? 1 : Math.max(bounds.min, startY - 64);
  for (let radius = 0; radius <= 8; radius += 2) {
    for (let dx = -radius; dx <= radius; dx += Math.max(1, radius || 1)) {
      for (let dz = -radius; dz <= radius; dz += Math.max(1, radius || 1)) {
        const x = original.x + dx;
        const z = original.z + dz;
        for (let y = scanTop; y >= scanBottom; y -= 2) {
          if (isSafeStandingPosition(dimension, x, y, z)) {
            return { location: { x, y, z }, generatedPlatform: false };
          }
        }
      }
    }
  }

  const fallbackY = String(dimension.id).includes("the_end")
    ? Math.max(4, Math.min(80, startY))
    : Math.max(bounds.min + 2, Math.min(bounds.max - 2, startY));

  // Find two non-solid blocks before generating a support platform, so existing solid terrain is never cleared.
  let fallback = { x: original.x, y: fallbackY, z: original.z };
  outerFallback:
  for (let radius = 0; radius <= 6; radius++) {
    for (let dx = -radius; dx <= radius; dx++) {
      for (let dz = -radius; dz <= radius; dz++) {
        const x = original.x + dx;
        const z = original.z + dz;
        const feet = getBlock(dimension, x, fallbackY, z);
        const head = getBlock(dimension, x, fallbackY + 1, z);
        if (!feet || !head) continue;
        try {
          if (!blockIsSolidEnough(feet) && !blockIsSolidEnough(head) && !isLava(feet) && !isLava(head)) {
            fallback = { x, y: fallbackY, z };
            break outerFallback;
          }
        } catch {}
      }
    }
  }

  // No natural safe position was found. The emergency platform is automatic and
  // cannot be disabled: safety takes priority over exposing a risky fallback.
  placeSafetyPlatform(dimension, fallback);
  return { location: fallback, generatedPlatform: true };
}

function placeSafetyPlatform(dimension, location) {
  const blockId = String(dimension.id).includes("the_end")
    ? "minecraft:end_stone"
    : String(dimension.id).includes("nether")
      ? "minecraft:blackstone"
      : "minecraft:cobblestone";
  try {
    const permutation = BlockPermutation.resolve(blockId);
    const air = BlockPermutation.resolve("minecraft:air");
    // 4x4 emergency platform. Existing solid terrain is preserved; missing/liquid
    // floor blocks are filled so the grave always has a stable landing area.
    for (let x = -1; x <= 2; x++) {
      for (let z = -1; z <= 2; z++) {
        const floor = dimension.getBlock({ x: location.x + x, y: location.y - 1, z: location.z + z });
        if (floor && !blockIsSolidEnough(floor)) floor.setPermutation(permutation);
      }
    }
    const feet = dimension.getBlock(location);
    const head = dimension.getBlock({ x: location.x, y: location.y + 1, z: location.z });
    if (feet && blockIsLiquid(feet)) feet.setPermutation(air);
    if (head && blockIsLiquid(head)) head.setPermutation(air);
  } catch {}
}

function mustBeOmitted(item) {
  if (!item) return true;
  if (item.keepOnDeath) return true;
  try {
    const enchantable = item.getComponent(ItemEnchantableComponent.componentId);
    if (enchantable?.getEnchantment("vanishing")) return true;
  } catch {}
  return false;
}

export function hasStorableItems(player) {
  try {
    const inv = player.getComponent(EntityComponentTypes.Inventory)?.container;
    if (inv) {
      for (let i = 0; i < inv.size; i++) {
        const item = inv.getItem(i);
        if (item && !mustBeOmitted(item)) return true;
      }
    }
    const eq = player.getComponent(EntityComponentTypes.Equippable);
    if (eq) {
      for (const slot of EQUIPMENT_SLOTS) {
        const item = eq.getEquipment(slot);
        if (item && !mustBeOmitted(item)) return true;
      }
    }
  } catch {}
  return false;
}

function transferPlayerToGraveExact(player, grave) {
  const playerInv = player.getComponent(EntityComponentTypes.Inventory)?.container;
  const graveInv = grave.getComponent(EntityComponentTypes.Inventory)?.container;
  if (!playerInv || !graveInv) return 0;
  let moved = 0;

  for (let i = 0; i < Math.min(INVENTORY_SLOTS, playerInv.size); i++) {
    const item = playerInv.getItem(i);
    if (!item || mustBeOmitted(item)) continue;
    try {
      graveInv.setItem(i, item);
      playerInv.setItem(i);
      moved++;
    } catch {}
  }

  const eq = player.getComponent(EntityComponentTypes.Equippable);
  if (eq) {
    for (const slot of EQUIPMENT_SLOTS) {
      const tombSlot = EQUIPMENT_TOMB_SLOTS[slot];
      try {
        const equipmentSlot = eq.getEquipmentSlot(slot);
        const item = equipmentSlot?.getItem();
        if (!item || mustBeOmitted(item)) continue;
        graveInv.setItem(tombSlot, item);
        equipmentSlot.setItem();
        moved++;
      } catch {}
    }
  }
  return moved;
}

function getStoredXp(player) {
  const percent = Math.max(0, Math.min(100, numberProp("st_store_xp_percent", 100)));
  try {
    const total = Math.max(0, player.getTotalXp());
    const stored = Math.floor(total * (percent / 100));
    return { stored, dropped: Math.max(0, total - stored), total };
  } catch {
    return { stored: 0, dropped: 0, total: 0 };
  }
}

function spawnDroppedExperience(dimension, location, amount) {
  let remaining = Math.max(0, Math.floor(Number(amount) || 0));
  if (!dimension || !location || remaining <= 0) return 0;

  let prepared = 0;
  while (remaining > 0) {
    const chunk = Math.min(XP_DROPPER_MAX, remaining);
    try {
      const helper = dimension.spawnEntity(XP_DROPPER_TYPE, {
        x: Number(location.x) || 0,
        y: Number(location.y) || 0,
        z: Number(location.z) || 0
      });

      helper.setProperty("new:xp_amount", chunk);
      try { helper.addEffect("invisibility", 20, { amplifier: 0, showParticles: false }); } catch {}

      // Entity Property changes are applied on a later tick. Kill the invisible helper
      // after two ticks so minecraft:experience_reward reads the configured XP amount
      // and creates real vanilla experience orbs at the death location.
      system.runTimeout(() => {
        try {
          if (helper?.isValid) helper.runCommand("kill @s");
        } catch {}
      }, 2);

      prepared += chunk;
      remaining -= chunk;
    } catch {
      break;
    }
  }
  return prepared;
}

export function processXpOnlyDeath(player) {
  if (!player) return false;
  const xp = getStoredXp(player);
  if (xp.total <= 0) return false;

  const deathLocation = { ...player.location };
  const deathDimension = player.dimension;

  // No grave is being created, so none of the XP can be protected by StoneTombs.
  // Drop all of it and clear the keepInventory-restored XP after respawn.
  spawnDroppedExperience(deathDimension, deathLocation, xp.total);

  const pendingId = `xp_${Date.now().toString(36)}_${Math.floor(Math.random() * 46656).toString(36)}`;
  player.setDynamicProperty(PLAYER_PENDING_PROPERTY, JSON.stringify({
    id: pendingId,
    xpOnly: true,
    xp: 0,
    totalXp: xp.total,
    droppedXp: xp.total
  }));
  player.addTag("dead");
  return true;
}

export function hasXpToStore(player) {
  return getStoredXp(player).stored > 0;
}

function graveRecordFromEntity(grave) {
  return {
    id: String(grave.getDynamicProperty("st_id") || ""),
    n: Number(grave.getDynamicProperty("st_number")) || 0,
    d: String(grave.getDynamicProperty("st_dim") || grave.dimension.id),
    x: Math.floor(Number(grave.getDynamicProperty("st_x")) || grave.location.x),
    y: Math.floor(Number(grave.getDynamicProperty("st_y")) || grave.location.y),
    z: Math.floor(Number(grave.getDynamicProperty("st_z")) || grave.location.z),
    t: Number(grave.getDynamicProperty("st_created")) || Date.now(),
    c: String(grave.getDynamicProperty("st_cause") || "unknown"),
    xp: Number(grave.getDynamicProperty("st_xp")) || 0
  };
}

export function dead_event(player, damageSource) {
  const deathLocation = { ...player.location };
  const deathDimension = player.dimension;
  const maxGraves = Math.max(0, numberProp("st_max_graves", 0));
  if (maxGraves > 0 && getPlayerGraves(player).length >= maxGraves) {
    player.sendMessage(translate("stonetombs.message.max_graves"));
    return false;
  }

  const safe = findSafeGraveLocation(player);
  let grave;
  try {
    grave = player.dimension.spawnEntity(GRAVE_TYPE, safe.location);
  } catch {
    player.sendMessage(translate("stonetombs.message.create_failed"));
    return false;
  }

  const graveId = makeGraveId(player);
  const graveNumber = nextGraveNumber(player);
  const created = Date.now();
  const cause = String(damageSource?.cause || "unknown");
  const xp = getStoredXp(player);

  try {
    grave.setDynamicProperty("st_layout", GRAVE_LAYOUT_VERSION);
    grave.setDynamicProperty("st_id", graveId);
    grave.setDynamicProperty("st_owner", player.id);
    grave.setDynamicProperty("st_owner_name", player.name);
    grave.setDynamicProperty("st_number", graveNumber);
    grave.setDynamicProperty("st_dim", player.dimension.id);
    grave.setDynamicProperty("st_x", safe.location.x);
    grave.setDynamicProperty("st_y", safe.location.y);
    grave.setDynamicProperty("st_z", safe.location.z);
    grave.setDynamicProperty("st_created", created);
    grave.setDynamicProperty("st_cause", cause);
    grave.setDynamicProperty("st_xp", xp.stored);
    grave.setDynamicProperty("st_xp_recovered", false);
    grave.setDynamicProperty("st_platform", safe.generatedPlatform);
  } catch {}

  transferPlayerToGraveExact(player, grave);

  const modelTombsScore = getScore(player, PLAYER_MODEL_SCORE);
  try {
    if (modelTombsScore === 0) {
      grave.triggerEvent("minecraft:entity_spawned");
    } else {
      grave.triggerEvent("tombs_event");
      grave.triggerEvent(`set_var${modelTombsScore - 1}`);
    }
  } catch {}

  if (boolProp("show_cords_chat", true)) {
    player.sendMessage({
      rawtext: [
        { translate: "action.players.death" },
        { text: `§bX: §6${safe.location.x} §bY: §6${safe.location.y} §bZ: §6${safe.location.z} §7` },
        { translate: dimensionTranslationKey(player.dimension.id) }
      ]
    });
  }

  const color = getColorCode(player);
  if (boolProp("tombs_name", true)) {
    grave.nameTag = `${color}${player.name}`;
  } else {
    grave.addTag(player.name);
  }

  // The configured percentage is protected inside the grave. Everything else is
  // physically dropped as vanilla XP orbs at the actual death position.
  if (xp.dropped > 0) {
    spawnDroppedExperience(deathDimension, deathLocation, xp.dropped);
  }

  const record = graveRecordFromEntity(grave);
  addGraveRecord(player, record);
  player.setDynamicProperty(PLAYER_PENDING_PROPERTY, JSON.stringify({
    ...record,
    totalXp: xp.total,
    droppedXp: xp.dropped
  }));
  player.addTag("dead");
  return true;
}

export function processPendingDeath(player) {
  const pending = safeJsonParse(player.getDynamicProperty(PLAYER_PENDING_PROPERTY), undefined);
  if (!pending || !pending.id) return false;

  // playerSpawn can fire before keepInventory has completely restored XP.
  // Normalize it a couple of ticks later so keepInventory can remain enabled for
  // StoneTombs' inventory capture without also preserving experience.
  const playerId = String(player.id);
  if (PENDING_DEATH_PROCESSING.has(playerId)) return true;
  PENDING_DEATH_PROCESSING.add(playerId);

  system.runTimeout(() => {
    try {
      const currentPending = safeJsonParse(player.getDynamicProperty(PLAYER_PENDING_PROPERTY), undefined);
      if (!currentPending || String(currentPending.id || "") !== String(pending.id)) return;

      const totalAtDeath = Math.max(
        0,
        Number(pending.totalXp) ||
        ((Number(pending.xp) || 0) + (Number(pending.droppedXp) || 0) + (Number(pending.retainedXp) || 0))
      );

      if (totalAtDeath > 0) {
        try {
          // keepInventory preserves XP too. Remove that restored XP completely.
          // The protected percentage lives in the grave and the unprotected
          // percentage was already spawned as XP orbs at the death location.
          player.resetLevel();
          const leftoverXp = Math.max(0, player.getTotalXp());
          if (leftoverXp > 0) player.addExperience(-leftoverXp);
        } catch {
          try {
            const currentXp = Math.max(0, player.getTotalXp());
            if (currentXp > 0) player.addExperience(-currentXp);
          } catch {}
        }
      }

      if (!pending.xpOnly) playerKey(player, pending);
      player.setDynamicProperty(PLAYER_PENDING_PROPERTY, "");
      player.removeTag("dead");
    } finally {
      PENDING_DEATH_PROCESSING.delete(playerId);
    }
  }, 2);

  return true;
}

function dimensionTranslationKey(id) {
  const value = String(id || "");
  if (value.includes("nether")) return "stonetombs.dimension.nether";
  if (value.includes("the_end") || value.endsWith(":end") || value === "end") return "stonetombs.dimension.end";
  return "stonetombs.dimension.overworld";
}

function compactDimensionId(id) {
  const value = String(id || "overworld");
  if (value.includes("nether")) return "[N]";
  if (value.includes("the_end") || value.endsWith(":end") || value === "end") return "[E]";
  return "[O]";
}

function graveAgeRaw(record) {
  const elapsedSeconds = Math.max(0, Math.floor((Date.now() - (Number(record?.t) || Date.now())) / 1000));
  if (elapsedSeconds < 60) return [{ text: String(elapsedSeconds) }, { text: " " }, { translate: "stonetombs.time.seconds" }];
  const minutes = Math.floor(elapsedSeconds / 60);
  if (minutes < 60) return [{ text: String(minutes) }, { text: " " }, { translate: "stonetombs.time.minutes" }];
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return [{ text: String(hours) }, { text: " " }, { translate: "stonetombs.time.hours" }];
  const days = Math.floor(hours / 24);
  return [{ text: String(days) }, { text: " " }, { translate: "stonetombs.time.days" }];
}

function keyLore(player, record) {
  const cords = `${record.x} ${record.y} ${record.z}`;
  if (boolProp("show_cords_item", true)) {
    return [
      `§r§6☠ ${player.name}`,
      `§r§b⌖ §6${cords}`,
      `§r§d◇ §6${compactDimensionId(record.d)}`,
      `§8[#ST:${record.id}]`
    ];
  }
  return [`§8[#ST:${record.id}]`];
}

export function playerKey(player, recordOrCords, legacyDim) {
  try {
    let record = recordOrCords;
    if (typeof recordOrCords === "string") {
      const parts = recordOrCords.replace(/§./g, "").trim().split(/\s+/).map(Number);
      record = {
        id: "",
        x: parts[0] || 0,
        y: parts[1] || 0,
        z: parts[2] || 0,
        d: legacyDim || player.dimension.id
      };
    }

    let itemId = "new:key";
    if (numberProp("key_status", 0) === 1) {
      itemId = Math.floor(Math.random() * 100) + 1 < 90 ? "new:key2" : "new:key";
    }

    const keepOnDeath = !boolProp("lose_key", false);
    const item = new ItemStack(itemId);
    item.keepOnDeath = keepOnDeath;
    item.lockMode = "none";
    item.setLore(keyLore(player, record));
    const container = player.getComponent(EntityComponentTypes.Inventory)?.container;
    if (!container) return;
    const spare = container.addItem(item);
    if (spare) player.dimension.spawnItem(spare, player.location);
  } catch {}
}

export function addItem(player, itemStack, keepOnDeath, lockMode, lore) {
  try {
    const container = player.getComponent(EntityComponentTypes.Inventory)?.container;
    if (!container) return;
    const item = new ItemStack(itemStack);
    item.keepOnDeath = keepOnDeath;
    item.lockMode = lockMode;
    item.setLore(lore || []);
    const spare = container.addItem(item);
    if (spare) player.dimension.spawnItem(spare, player.location);
  } catch {}
}

export function parseGraveIdFromKey(itemStack) {
  if (!itemStack) return "";
  try {
    for (const line of itemStack.getLore() || []) {
      const match = line.match(/\[#ST:([^\]]+)\]/);
      if (match) return match[1];
    }
  } catch {}
  return "";
}

export function getGraveKeyLocation(itemStack) {
  if (!itemStack) return undefined;
  const id = parseGraveIdFromKey(itemStack);
  if (!id) return undefined;
  return { id };
}

export function findGraveRecord(player, graveId) {
  return getPlayerGraves(player).find(record => record.id === graveId);
}

export function findLoadedGraveById(graveId) {
  if (!graveId) return undefined;
  for (const id of DIMENSION_IDS) {
    try {
      const dimension = world.getDimension(id);
      const graves = dimension.getEntities({ type: GRAVE_TYPE });
      for (const grave of graves) {
        if (String(grave.getDynamicProperty("st_id") || "") === graveId) return grave;
      }
    } catch {}
  }
  return undefined;
}

function isLegacyOwner(grave, player) {
  if (grave.nameTag && grave.nameTag.includes(player.name)) return true;
  try {
    if (grave.getTags().includes(player.name)) return true;
  } catch {}
  return false;
}

export function isGraveOwner(grave, player) {
  const owner = String(grave.getDynamicProperty("st_owner") || "");
  if (owner) return owner === player.id;
  return isLegacyOwner(grave, player);
}

function isGravePublic(grave) {
  // Legacy worlds that disabled owner restriction are treated as public.
  if (!boolProp("owner_restriction", true)) return true;

  const accessMode = Math.floor(numberProp("st_access_mode", 0));

  // Everyone: public immediately.
  if (accessMode === 3) return true;

  // Owner Then Public: private until the configured delay has elapsed.
  if (accessMode !== 2) return false;
  const created = Number(grave.getDynamicProperty("st_created")) || Date.now();
  const minutes = Math.max(0, numberProp("st_public_after_minutes", 5));
  return Date.now() - created >= minutes * 60000;
}

function nonOwnerHasAccess(grave) {
  return isGravePublic(grave);
}

export function canOpenGrave(player, grave, itemStack) {
  // The Config Key is a master grave key only for world/server administrators.
  if (itemStack?.typeId === "new:config_key") return canConfigure(player);

  const publicNow = isGravePublic(grave);

  // An empty hand is valid ONLY when the grave is currently public.
  // This makes Owner Then Public and Everyone genuinely keyless once public.
  if (!itemStack) return publicNow;

  const isGraveKey = itemStack.typeId === "new:key" || itemStack.typeId === "new:key2";
  if (!isGraveKey) return false;

  const owner = isGraveOwner(grave, player);
  const keyId = parseGraveIdFromKey(itemStack);
  const graveId = String(grave.getDynamicProperty("st_id") || "");

  // Non-owners cannot use an unrelated Grave Key as a universal public key.
  // Once public they can simply empty their hand. A matching transferred key
  // is also accepted, but never before the grave becomes public.
  if (!owner) {
    if (!nonOwnerHasAccess(grave)) return false;
    if (!graveId) return true;
    return Boolean(keyId) && keyId === graveId;
  }

  // The owner can always use the correct Grave Key, even if the grave is public.
  // Legacy owner keys/graves without V2 IDs remain compatible.
  if (!graveId) return true;
  if (!keyId) return true;
  return keyId === graveId;
}

function graveInventory(grave) {
  try {
    return grave.getComponent(EntityComponentTypes.Inventory)?.container;
  } catch {
    return undefined;
  }
}

export function countGraveItems(grave) {
  const inv = graveInventory(grave);
  if (!inv) return 0;
  let count = 0;
  for (let i = 0; i < inv.size; i++) {
    if (inv.getItem(i)) count++;
  }
  return count;
}

function addToPlayerInventory(player, item) {
  const inv = player.getComponent(EntityComponentTypes.Inventory)?.container;
  if (!inv) return { complete: false, spare: item, moved: false };
  try {
    const spare = inv.addItem(item);
    if (!spare) return { complete: true, spare: undefined, moved: true };
    return {
      complete: false,
      spare,
      moved: spare.amount < item.amount
    };
  } catch {
    return { complete: false, spare: item, moved: false };
  }
}

function moveGraveSlotToPlayer(graveInv, graveSlot, player) {
  const item = graveInv.getItem(graveSlot);
  if (!item) return { moved: false, complete: true };
  const result = addToPlayerInventory(player, item);
  if (result.complete) {
    graveInv.setItem(graveSlot);
  } else if (result.moved && result.spare) {
    graveInv.setItem(graveSlot, result.spare);
  }
  return result;
}

/**
 * Inserts an item using Fill Inventory rules.
 *
 * IMPORTANT: this function has no knowledge of the grave slot the item came
 * from. That is intentional: Fill Inventory must never use the old slot index.
 */
function insertFillInventoryItem(playerInv, item) {
  if (!playerInv || !item) return { moved: false, complete: !item, remainder: item };

  let remaining;
  try {
    remaining = item.clone();
  } catch {
    remaining = item;
  }

  let movedAny = false;

  // First top up compatible stacks already in the player's inventory.
  for (let i = 0; i < playerInv.size && remaining; i++) {
    const current = playerInv.getItem(i);
    if (!current) continue;

    try {
      if (!current.isStackableWith(remaining)) continue;
      const space = Math.max(0, current.maxAmount - current.amount);
      if (space <= 0) continue;

      const transfer = Math.min(space, remaining.amount);
      if (transfer <= 0) continue;

      const merged = current.clone();
      merged.amount = current.amount + transfer;
      playerInv.setItem(i, merged);
      movedAny = true;

      if (transfer >= remaining.amount) {
        remaining = undefined;
        break;
      }

      const next = remaining.clone();
      next.amount = remaining.amount - transfer;
      remaining = next;
    } catch {}
  }

  if (!remaining) return { moved: true, complete: true, remainder: undefined };

  // Then use the FIRST free inventory slot, regardless of where the item was
  // before death. This is what makes Fill Inventory different from Original Slots.
  for (let i = 0; i < playerInv.size; i++) {
    if (playerInv.getItem(i)) continue;
    try {
      playerInv.setItem(i, remaining);
      return { moved: true, complete: true, remainder: undefined };
    } catch {}
  }

  return { moved: movedAny, complete: false, remainder: remaining };
}

/**
 * Drops an item near the grave, on the side AWAY from the player.
 * Spawning directly at player.location caused Minecraft to immediately
 * pick the item back up, making Drop mode look like Fill Inventory mode.
 */
function dropItemNearGrave(grave, player, item, index = 0) {
  const gx = grave.location.x;
  const gy = grave.location.y;
  const gz = grave.location.z;

  let awayX = gx - player.location.x;
  let awayZ = gz - player.location.z;
  let length = Math.hypot(awayX, awayZ);

  if (length < 0.05) {
    // Deterministic fallback direction if player and grave centers overlap.
    const fallbackAngle = (index * 2.399963229728653) % (Math.PI * 2);
    awayX = Math.cos(fallbackAngle);
    awayZ = Math.sin(fallbackAngle);
    length = 1;
  }

  const baseAngle = Math.atan2(awayZ / length, awayX / length);
  const spread = ((index % 7) - 3) * 0.16;
  const distance = 2.15 + ((Math.floor(index / 7) % 2) * 0.25);
  const angle = baseAngle + spread;

  const location = {
    x: gx + Math.cos(angle) * distance,
    y: gy + 0.65,
    z: gz + Math.sin(angle) * distance
  };

  try {
    grave.dimension.spawnItem(item, location);
    return true;
  } catch {
    return false;
  }
}

function restoreEquipmentFromReservedSlots(grave, player, fallbackMode = "inventory", dropState = undefined) {
  const graveInv = graveInventory(grave);
  const eq = player.getComponent(EntityComponentTypes.Equippable);
  if (!graveInv || !eq) return 0;
  let restored = 0;

  for (const slot of EQUIPMENT_SLOTS) {
    const graveSlot = EQUIPMENT_TOMB_SLOTS[slot];
    const item = graveInv.getItem(graveSlot);
    if (!item) continue;

    try {
      const target = eq.getEquipmentSlot(slot);

      // Normal Auto Equip behavior.
      if (target?.isValid && !target.hasItem()) {
        target.setItem(item);
        graveInv.setItem(graveSlot);
        restored++;
        continue;
      }

      // In Drop mode, occupied equipment slots must NOT send the recovered
      // equipment into the inventory. It is part of the "remaining items".
      if (fallbackMode === "drop") {
        const index = dropState ? dropState.index++ : restored;
        if (dropItemNearGrave(grave, player, item, index)) {
          graveInv.setItem(graveSlot);
          restored++;
        }
        continue;
      }

      // Fill Inventory also ignores the previous location of equipment that
      // could not be auto-equipped. Put it into the first available inventory slot.
      if (fallbackMode === "fill") {
        const playerInv = player.getComponent(EntityComponentTypes.Inventory)?.container;
        const moved = insertFillInventoryItem(playerInv, item);
        if (moved.complete) {
          graveInv.setItem(graveSlot);
        } else if (moved.moved && moved.remainder) {
          graveInv.setItem(graveSlot, moved.remainder);
        }
        if (moved.moved) restored++;
        continue;
      }

      // Original Slots keeps the normal inventory fallback if an equipment slot
      // was already occupied.
      const moved = moveGraveSlotToPlayer(graveInv, graveSlot, player);
      if (moved.moved) restored++;
    } catch {}
  }

  return restored;
}

function restoreOriginalSlots(grave, player, equipmentOnly = false) {
  const graveInv = graveInventory(grave);
  const playerInv = player.getComponent(EntityComponentTypes.Inventory)?.container;
  if (!graveInv || !playerInv) return 0;

  let restored = restoreEquipmentFromReservedSlots(grave, player, "inventory");
  if (equipmentOnly) return restored;

  for (let i = 0; i < Math.min(INVENTORY_SLOTS, playerInv.size); i++) {
    const item = graveInv.getItem(i);
    if (!item) continue;

    try {
      if (!playerInv.getItem(i)) {
        // ORIGINAL mode: preserve the exact pre-death slot whenever possible.
        playerInv.setItem(i, item);
        graveInv.setItem(i);
        restored++;
      } else {
        // Never overwrite what the player collected after respawning.
        const moved = moveGraveSlotToPlayer(graveInv, i, player);
        if (moved.moved) restored++;
      }
    } catch {}
  }

  return restored;
}

function restoreFillInventory(grave, player, equipmentOnly = false) {
  const graveInv = graveInventory(grave);
  const playerInv = player.getComponent(EntityComponentTypes.Inventory)?.container;
  if (!graveInv || !playerInv) return 0;

  // Auto-equip first. If an equipment slot is occupied, its recovered item also
  // follows Fill Inventory rules instead of the Original Slots fallback.
  let restored = restoreEquipmentFromReservedSlots(grave, player, "fill");
  if (equipmentOnly) return restored;

  // Snapshot every normal inventory item BEFORE placing anything back. Clearing
  // these source slots first completely breaks the link between old grave slot
  // and new player slot. The original slot number is only kept so a remainder can
  // safely stay in the grave if the player's inventory becomes full.
  const pending = [];
  for (let graveSlot = 0; graveSlot < Math.min(INVENTORY_SLOTS, graveInv.size); graveSlot++) {
    const item = graveInv.getItem(graveSlot);
    if (!item) continue;

    let copy;
    try {
      copy = item.clone();
    } catch {
      copy = item;
    }

    pending.push({ graveSlot, item: copy });
    try { graveInv.setItem(graveSlot); } catch {}
  }

  // Refill from slot 0 upward (or stack into compatible items), completely
  // independent from each item's pre-death slot.
  for (const entry of pending) {
    const result = insertFillInventoryItem(playerInv, entry.item);
    if (result.moved) restored++;

    // If there was not enough room, preserve only the uninserted remainder in
    // the grave so the player never loses items.
    if (!result.complete && result.remainder) {
      try { graveInv.setItem(entry.graveSlot, result.remainder); } catch {}
    }
  }

  return restored;
}

function restoreDropAtPlayer(grave, player, equipmentOnly = false) {
  const graveInv = graveInventory(grave);
  if (!graveInv) return 0;

  const dropState = { index: 0 };

  // Auto-equip what can be equipped. If an equipment slot is already occupied,
  // that recovered item is dropped too instead of silently entering inventory.
  let restored = restoreEquipmentFromReservedSlots(grave, player, "drop", dropState);
  if (equipmentOnly) return restored;

  // DROP mode: every non-equipment item is spawned around the grave,
  // away from the player, so it does not get instantly auto-picked up.
  for (let i = 0; i < graveInv.size; i++) {
    if (Object.values(EQUIPMENT_TOMB_SLOTS).includes(i)) continue;

    const item = graveInv.getItem(i);
    if (!item) continue;

    if (dropItemNearGrave(grave, player, item, dropState.index++)) {
      graveInv.setItem(i);
      restored++;
    }
  }

  return restored;
}

function restoreLegacyGrave(grave, player, equipmentOnly = false) {
  const graveInv = graveInventory(grave);
  if (!graveInv) return 0;
  let restored = 0;
  for (let i = 0; i < graveInv.size; i++) {
    const item = graveInv.getItem(i);
    if (!item) continue;
    if (equipmentOnly) continue;
    const moved = moveGraveSlotToPlayer(graveInv, i, player);
    if (moved.moved) restored++;
  }
  return restored;
}

function removeGraveKeysById(player, graveId) {
  if (!player || !graveId) return 0;
  let removed = 0;

  try {
    const inv = player.getComponent(EntityComponentTypes.Inventory)?.container;
    if (inv) {
      for (let i = 0; i < inv.size; i++) {
        const item = inv.getItem(i);
        if (!item) continue;
        if (item.typeId !== "new:key" && item.typeId !== "new:key2") continue;
        if (parseGraveIdFromKey(item) !== graveId) continue;
        inv.setItem(i);
        removed++;
      }
    }
  } catch {}

  // Offhand is outside the normal inventory container.
  try {
    const eq = player.getComponent(EntityComponentTypes.Equippable);
    const offhand = eq?.getEquipment(EquipmentSlot.Offhand);
    if (offhand && (offhand.typeId === "new:key" || offhand.typeId === "new:key2") && parseGraveIdFromKey(offhand) === graveId) {
      eq.setEquipment(EquipmentSlot.Offhand, undefined);
      removed++;
    }
  } catch {}

  return removed;
}

function finishGraveRecovery(grave, player) {
  const remaining = countGraveItems(grave);
  if (remaining > 0) {
    player.sendMessage({
      rawtext: [
        { translate: "stonetombs.message.partial_restore" },
        { text: ` ${remaining}` }
      ]
    });
    return false;
  }

  const xpRecovered = Boolean(grave.getDynamicProperty("st_xp_recovered"));
  const xp = Number(grave.getDynamicProperty("st_xp")) || 0;
  if (!xpRecovered && xp > 0) {
    try {
      player.addExperience(xp);
      grave.setDynamicProperty("st_xp_recovered", true);
      player.sendMessage({ rawtext: [{ translate: "stonetombs.message.xp_restored" }, { text: ` ${xp}` }] });
    } catch {}
  }

  const graveId = String(grave.getDynamicProperty("st_id") || "");
  const ownerId = String(grave.getDynamicProperty("st_owner") || "");
  if (graveId) {
    markGraveRemoved(graveId);

    // Remove the grave record and matching key from the actual owner, not from
    // whichever player happened to recover a public grave.
    let ownerFound = false;
    for (const onlinePlayer of world.getPlayers()) {
      if (ownerId && onlinePlayer.id !== ownerId) continue;
      if (!ownerId && onlinePlayer.id !== player.id) continue;
      ownerFound = true;
      removeGraveRecord(onlinePlayer, graveId);
      removeGraveKeysById(onlinePlayer, graveId);

      if (ownerId && player.id !== ownerId) {
        onlinePlayer.sendMessage({
          rawtext: [
            { translate: "stonetombs.message.grave_recovered_by_other" },
            { text: ` ${player.name}` }
          ]
        });
      }
      break;
    }

    // Legacy fallback when the grave has no stored owner id.
    if (!ownerFound && !ownerId) removeGraveRecord(player, graveId);
  }
  hitEvent(grave);
  return true;
}

export function restoreGrave(grave, player, mode, equipmentOnly = false) {
  const layout = Number(grave.getDynamicProperty("st_layout")) || 0;
  let restored = 0;
  if (layout < GRAVE_LAYOUT_VERSION) {
    restored = restoreLegacyGrave(grave, player, equipmentOnly);
  } else if (mode === 1) {
    restored = restoreFillInventory(grave, player, equipmentOnly);
  } else if (mode === 2) {
    restored = restoreDropAtPlayer(grave, player, equipmentOnly);
  } else {
    restored = restoreOriginalSlots(grave, player, equipmentOnly);
  }

  const finished = finishGraveRecovery(grave, player);
  return { restored, finished, remaining: finished ? 0 : countGraveItems(grave) };
}

export function getPlayerRecoveryMode(player) {
  const value = Math.floor(Number(player.getDynamicProperty(PLAYER_RECOVERY_MODE)));
  return Number.isFinite(value) && value >= 0 && value <= 2 ? value : 0;
}

function consumeHeldKey(player, itemStack) {
  if (!itemStack || itemStack.typeId === "new:config_key") return;
  try {
    const eq = player.getComponent(EntityComponentTypes.Equippable);
    const main = eq?.getEquipment(EquipmentSlot.Mainhand);
    if (!main || main.typeId !== itemStack.typeId) return;
    eq.setEquipment(EquipmentSlot.Mainhand, undefined);
  } catch {}
}

export function recoverGraveFromHit(grave, player, itemStack, equipmentOnly = false) {
  const mode = getPlayerRecoveryMode(player);
  const result = restoreGrave(grave, player, mode, equipmentOnly);
  if (result.finished) consumeHeldKey(player, itemStack);
  return result;
}

export function hitEvent(grave) {
  if (boolProp("spawn_bones", false)) {
    grave.runCommand("loot spawn ~~1~ loot tumba_loot");
  }
  try {
    grave.addEffect("invisibility", 999999, { amplifier: 255, showParticles: false });
  } catch {}
  try {
    grave.triggerEvent("new:entity_death");
  } catch {}
  const random = Math.floor(Math.random() * 100) + 1;
  if (boolProp("spawn_zombie", false) && random > 50) {
    grave.runCommand("summon zombie ~~1~");
  }
}

export function openRecoveryMenu(player, grave, itemStack) {
  const graveNumber = Number(grave.getDynamicProperty("st_number")) || 0;
  const items = countGraveItems(grave);
  const form = new ActionFormData()
    .title("§l§0")
    .body({
      rawtext: [
        { translate: "stonetombs.ui.recovery.body" },
        { text: `\n§7#${graveNumber}  §f${items}` }
      ]
    })
    .button(translate("stonetombs.ui.recovery.all"))
    .button(translate("stonetombs.ui.recovery.equipment"))
    .button(translate("stonetombs.ui.recovery.info"))
    .button(translate("stonetombs.ui.back"));

  form.show(player).then(response => {
    if (response.canceled) return;
    if (response.selection === 0) recoverGraveFromHit(grave, player, itemStack, false);
    if (response.selection === 1) recoverGraveFromHit(grave, player, itemStack, true);
    if (response.selection === 2) showGraveInfo(player, graveRecordFromEntity(grave));
  }).catch(() => {});
}

export function showGraveInfo(player, record) {
  const causeKey = `stonetombs.cause.${String(record.c || "unknown").replace(/[^a-zA-Z0-9_]/g, "_")}`;
  const loaded = record.id ? findLoadedGraveById(record.id) : undefined;
  const itemCount = loaded ? countGraveItems(loaded) : undefined;
  const infoRaw = [
    { translate: "stonetombs.ui.info.number" }, { text: ` #${record.n || 0}\n` },
    { translate: "stonetombs.ui.info.dimension" }, { text: " " }, { translate: dimensionTranslationKey(record.d) }, { text: "\n" },
    { translate: "stonetombs.ui.info.coords" }, { text: ` ${record.x} ${record.y} ${record.z}\n` },
    { translate: "stonetombs.ui.info.age" }, { text: " " }, ...graveAgeRaw(record), { text: "\n" },
    { translate: "stonetombs.ui.info.cause" }, { text: " " }, { translate: causeKey }, { text: "\n" },
    { translate: "stonetombs.ui.info.xp" }, { text: ` ${record.xp || 0}` }
  ];
  if (itemCount !== undefined) {
    infoRaw.push({ text: "\n" }, { translate: "stonetombs.ui.info.items" }, { text: ` ${itemCount}` });
  }
  const form = new ActionFormData()
    .title("§l§0")
    .body({ rawtext: infoRaw })
    .button(translate("stonetombs.ui.back"));
  form.show(player).catch(() => {});
}

export function setTracking(player, record) {
  if (!boolProp("st_tracking_enabled", true)) {
    player.sendMessage(translate("stonetombs.message.tracking_disabled"));
    return;
  }
  player.setDynamicProperty(PLAYER_TRACKING_PROPERTY, record?.id || "");
  if (record?.id) player.sendMessage(translate("stonetombs.message.tracking_started"));
  else player.sendMessage(translate("stonetombs.message.tracking_stopped"));
}

export function toggleTrackingForKey(player, itemStack) {
  const id = parseGraveIdFromKey(itemStack);
  if (!id) return false;
  const current = String(player.getDynamicProperty(PLAYER_TRACKING_PROPERTY) || "");
  if (current === id) {
    setTracking(player, undefined);
    return true;
  }
  const record = findGraveRecord(player, id);
  if (!record) {
    player.sendMessage(translate("stonetombs.message.grave_not_found"));
    return true;
  }
  setTracking(player, record);
  return true;
}

function directionArrow(player, record) {
  const dx = record.x + 0.5 - player.location.x;
  const dz = record.z + 0.5 - player.location.z;
  const targetYaw = Math.atan2(-dx, dz) * 180 / Math.PI;
  const playerYaw = player.getRotation().y;
  let delta = targetYaw - playerYaw;
  while (delta <= -180) delta += 360;
  while (delta > 180) delta -= 360;
  const dirs = ["↑", "↗", "→", "↘", "↓", "↙", "←", "↖"];
  const index = Math.round(delta / 45);
  return dirs[(index + 8) % 8];
}

function notifyNewlyPublicGraves(player) {
  // Only Owner Then Public has a transition from private -> public.
  if (Math.floor(numberProp("st_access_mode", 0)) !== 2) return;

  const delayMs = Math.max(0, numberProp("st_public_after_minutes", 5)) * 60000;
  const records = getPlayerGraves(player);
  if (!records.length) return;

  const now = Date.now();
  let changed = false;

  for (const record of records) {
    if (!record?.id || record.publicNotified) continue;
    const created = Number(record.t) || 0;
    if (!created || now - created < delayMs) continue;

    // Persist the flag before the next interval so the message/sound only happens once.
    record.publicNotified = true;
    changed = true;

    player.sendMessage({
      rawtext: [
        { translate: "stonetombs.message.grave_became_public" },
        { text: ` §e#${record.n || 0} §7| §f${record.x} ${record.y} ${record.z} §7| ` },
        { translate: dimensionTranslationKey(record.d) }
      ]
    });

    // Audible confirmation so the owner notices even when not watching chat.
    try { player.runCommand("playsound random.levelup @s ~~~ 0.8 1.15"); } catch {}
  }

  if (changed) savePlayerGraves(player, records);
}

function notifyUpcomingExpiration(player) {
  const expirationMinutes = Math.max(0, numberProp("st_expiration_minutes", 0));
  const action = Math.max(0, Math.min(2, numberProp("st_expiration_action", 0)));

  // Never / Keep Grave means there is no actual expiration to warn about.
  if (expirationMinutes <= 0 || action === 0) return;

  const records = getPlayerGraves(player);
  if (!records.length) return;

  const now = Date.now();
  const expirationMs = expirationMinutes * 60000;
  // Warn the online owner once, approximately 5 minutes before expiration.
  const warningLeadMs = 5 * 60000;
  let changed = false;

  for (const record of records) {
    if (!record?.id) continue;

    const created = Number(record.t) || 0;
    if (!created) continue;

    const expiresAt = created + expirationMs;
    const remaining = expiresAt - now;

    // Notify once while the owner is online during the final 5 minutes.
    // If the expiration setting later changes, the new timer can warn again.
    if (remaining <= 0 || remaining > warningLeadMs) continue;
    if (Number(record.expirationWarnedFor) === expirationMinutes) continue;

    record.expirationWarnedFor = expirationMinutes;
    changed = true;

    player.sendMessage({
      rawtext: [
        { translate: "stonetombs.message.grave_expiration_warning" },
        { text: ` §e#${record.n || 0} §7| §f${record.x} ${record.y} ${record.z} §7| ` },
        { translate: dimensionTranslationKey(record.d) }
      ]
    });

    try { player.runCommand("playsound random.orb @s ~~~ 0.9 0.9"); } catch {}
  }

  if (changed) savePlayerGraves(player, records);
}

export function updateTrackingAndPreview() {
  for (const player of world.getPlayers()) {
    // Time-based grave notifications are checked before tracking/preview can early-return.
    notifyNewlyPublicGraves(player);
    notifyUpcomingExpiration(player);
    const trackingId = String(player.getDynamicProperty(PLAYER_TRACKING_PROPERTY) || "");
    if (trackingId) {
      const record = findGraveRecord(player, trackingId);
      if (!record) {
        player.setDynamicProperty(PLAYER_TRACKING_PROPERTY, "");
        continue;
      }
      if (String(player.dimension.id) !== String(record.d)) {
        player.runCommand(`titleraw @s actionbar {"rawtext":[{"translate":"stonetombs.actionbar.tracking_other_dimension"},{"text":" §6"},{"translate":"${dimensionTranslationKey(record.d)}"},{"text":" §7| §f${record.x} ${record.y} ${record.z}"}]}`);
        continue;
      }
      const dx = record.x + 0.5 - player.location.x;
      const dy = record.y - player.location.y;
      const dz = record.z + 0.5 - player.location.z;
      const distance = Math.floor(Math.sqrt(dx * dx + dy * dy + dz * dz));
      const arrow = directionArrow(player, record);
      player.runCommand(`titleraw @s actionbar {"rawtext":[{"translate":"stonetombs.actionbar.tracking"},{"text":" §6${distance}"},{"translate":"stonetombs.unit.meter_short"},{"text":" §f${arrow}"}]}`);
      continue;
    }

    const previewPlayerSetting = player.getDynamicProperty(PLAYER_PREVIEW);
    const previewEnabled = previewPlayerSetting === undefined
      ? boolProp("st_grave_preview", true)
      : Boolean(previewPlayerSetting);
    if (!previewEnabled) continue;

    try {
      const nearby = player.dimension.getEntities({
        type: GRAVE_TYPE,
        location: player.location,
        maxDistance: 4
      });
      const owned = nearby.find(grave => isGraveOwner(grave, player));
      if (!owned) continue;
      const count = countGraveItems(owned);
      const xp = Number(owned.getDynamicProperty("st_xp")) || 0;
      const number = Number(owned.getDynamicProperty("st_number")) || 0;
      player.runCommand(`titleraw @s actionbar {"rawtext":[{"translate":"stonetombs.actionbar.preview"},{"text":" §7#${number} §f| §6${count} §f| §a${xp} "},{"translate":"stonetombs.unit.xp_short"}]}`);
    } catch {}
  }
}

function legacyRecordFromKeyLore(itemStack) {
  try {
    const clean = (itemStack.getLore() || []).map(line => line.replace(/§./g, ""));
    const coordLine = clean.find(line => /Cords:/i.test(line));
    const dimLine = clean.find(line => /Dimension:/i.test(line));
    if (!coordLine) return undefined;
    const nums = coordLine.replace(/^.*Cords:\s*/i, "").trim().split(/\s+/).map(Number);
    if (nums.length < 3 || nums.some(Number.isNaN)) return undefined;
    let dimension = dimLine ? dimLine.replace(/^.*Dimension:\s*/i, "").trim() : "overworld";
    if (/nether/i.test(dimension)) dimension = "nether";
    else if (/end/i.test(dimension)) dimension = "the_end";
    else dimension = "overworld";
    return { id: "", n: 0, d: dimension, x: nums[0], y: nums[1], z: nums[2], c: "unknown", xp: 0 };
  } catch {
    return undefined;
  }
}

function isEnchantedGraveKey(itemStack) {
  return itemStack?.typeId === "new:key";
}

function canTeleportFromPersonalConfig(player) {
  if (!boolProp("st_teleport_keys", true)) {
    player.sendMessage(translate("stonetombs.message.teleport_disabled"));
    return false;
  }

  // In Random Enchanted Key mode, Personal Config must not bypass the
  // intended chance of receiving a teleport-capable key.
  if (Math.floor(numberProp("key_status", 0)) === 1) {
    player.sendMessage(translate("stonetombs.message.manager_teleport_random"));
    return false;
  }

  return true;
}

export function teleportUsingKey(player, itemStack) {
  const id = parseGraveIdFromKey(itemStack);

  // Teleportation can be disabled globally regardless of the key type.
  if (!boolProp("st_teleport_keys", true)) {
    player.sendMessage(translate("stonetombs.message.teleport_disabled"));
    if (id) {
      const record = findGraveRecord(player, id);
      if (record) setTracking(player, record);
    }
    return true;
  }

  // new:key is the enchanted/teleport key. new:key2 is the normal key.
  // This preserves the purpose of the Random Enchanted Key setting.
  if (!isEnchantedGraveKey(itemStack)) {
    player.sendMessage(translate("stonetombs.message.key_not_enchanted"));
    return true;
  }

  if (!id) {
    const legacy = legacyRecordFromKeyLore(itemStack);
    if (!legacy) return false;
    teleportToRecord(player, legacy);
    return true;
  }

  const record = findGraveRecord(player, id);
  if (!record) {
    player.sendMessage(translate("stonetombs.message.grave_not_found"));
    return true;
  }

  teleportToRecord(player, record);
  return true;
}

function getDimensionForRecord(record) {
  try {
    return world.getDimension(record.d);
  } catch {}
  const id = String(record.d || "");
  if (id.includes("nether")) return world.getDimension("nether");
  if (id.includes("the_end") || id.includes("end")) return world.getDimension("the_end");
  return world.getDimension("overworld");
}

export function teleportToRecord(player, record) {
  const levelCost = Math.max(0, Math.floor(numberProp("st_teleport_level_cost", 0)));
  if (levelCost > 0) {
    try {
      if (player.level < levelCost) {
        player.sendMessage({ rawtext: [{ translate: "stonetombs.message.teleport_cost_missing" }, { text: ` ${levelCost}` }] });
        return false;
      }
    } catch {}
  }
  try {
    const dimension = getDimensionForRecord(record);
    player.teleport({ x: record.x + 0.5, y: record.y + 1, z: record.z + 0.5 }, { dimension });
    if (levelCost > 0) {
      try { player.addLevels(-levelCost); } catch {}
    }
    system.runTimeout(() => {
      const loaded = findLoadedGraveById(record.id);
      if (!loaded) player.sendMessage(translate("stonetombs.message.grave_may_be_missing"));
    }, 30);
    return true;
  } catch {
    player.sendMessage(translate("stonetombs.message.teleport_failed"));
    return false;
  }
}

export function openGraveManager(player) {
  const records = getPlayerGraves(player).slice().reverse();
  const form = new ActionFormData()
    .title("§l§0")
    .body(translate(records.length ? "stonetombs.ui.manager.body" : "stonetombs.ui.manager.empty"));

  for (const record of records.slice(0, 20)) {
    form.button({
      rawtext: [
        { text: `§l#${record.n || 0}§r\n§7` },
        { translate: dimensionTranslationKey(record.d) },
        { text: ` §8| ${record.x} ${record.y} ${record.z}` }
      ]
    });
  }
  // Grave Manager now lives inside Personal Config.
  form.button(translate("stonetombs.ui.back"));

  form.show(player).then(response => {
    if (response.canceled) return;
    const shown = records.slice(0, 20);
    if (response.selection < shown.length) {
      openGraveDetails(player, shown[response.selection]);
      return;
    }
    if (response.selection === shown.length) openPlayerSettings(player);
  }).catch(() => {});
}

function openGraveDetails(player, record) {
  const form = new ActionFormData()
    .title({ rawtext: [ { text: `§l§0` }] })
    .body({
      rawtext: [
        { translate: "stonetombs.ui.info.tomb_nro" }, {text: ` #${record.n || 0}\n`},
        { translate: "stonetombs.ui.info.dimension" }, { text: " " }, { translate: dimensionTranslationKey(record.d) }, { text: "\n" },
        { translate: "stonetombs.ui.info.coords" }, { text: ` ${record.x} ${record.y} ${record.z}` }
      ]
    })
    .button(translate("stonetombs.ui.details.track"))
    .button(translate("stonetombs.ui.details.teleport"))
    .button(translate("stonetombs.ui.details.info"))
    .button(translate("stonetombs.ui.details.delete"))
    .button(translate("stonetombs.ui.back"));

  form.show(player).then(response => {
    if (response.canceled) return;
    if (response.selection === 0) setTracking(player, record);
    if (response.selection === 1) {
      if (canTeleportFromPersonalConfig(player)) teleportToRecord(player, record);
    }
    if (response.selection === 2) showGraveInfo(player, record);
    if (response.selection === 3) confirmDeleteGrave(player, record);
    if (response.selection === 4) openGraveManager(player);
  }).catch(() => {});
}

function confirmDeleteGrave(player, record) {
  const form = new ActionFormData()
    .title("§l§0")
    .body(translate("stonetombs.ui.delete.warning"))
    .button(translate("stonetombs.ui.delete.confirm"))
    .button(translate("stonetombs.ui.delete.cancel"));
  form.show(player).then(response => {
    if (response.canceled || response.selection !== 0) return;
    const grave = findLoadedGraveById(record.id);
    if (!grave) {
      player.sendMessage(translate("stonetombs.message.delete_load_first"));
      return;
    }
    const inv = graveInventory(grave);
    if (inv) {
      for (let i = 0; i < inv.size; i++) inv.setItem(i);
    }
    markGraveRemoved(record.id);
    removeGraveRecord(player, record.id);
    removeGraveKeysById(player, record.id);
    try { grave.triggerEvent("new:entity_death"); } catch {}
    player.sendMessage(translate("stonetombs.message.grave_deleted"));
  }).catch(() => {});
}

export function openPlayerSettings(player) {
  const form = new ActionFormData()
    .title("§l§0")
    .body(translate("stonetombs.ui.personal_config.body"))
    .button(translate("stonetombs.ui.personal.grave_manager"))
    .button(translate("stonetombs.ui.player_settings.recovery"))
    .button({ translate: "button.grave.visual_config" })
    .button(translate("stonetombs.ui.back"));
  form.show(player).then(response => {
    if (response.canceled) return;
    if (response.selection === 0) openGraveManager(player);
    if (response.selection === 1) openRecoveryPlayerSettings(player);
    if (response.selection === 2) visualTombsConfig(player, true);
    if (response.selection === 3) ConfigForm(player);
  }).catch(() => {});
}

function openRecoveryPlayerSettings(player) {
  const currentMode = getPlayerRecoveryMode(player);
  const previewValue = player.getDynamicProperty(PLAYER_PREVIEW);
  const preview = previewValue === undefined ? boolProp("st_grave_preview", true) : Boolean(previewValue);
  const form = new ModalFormData()
    .title("§l§0")
    .dropdown(
      translate("stonetombs.ui.settings.recovery_mode"),
      [
        translate("stonetombs.mode.original_slots"),
        translate("stonetombs.mode.fill_inventory"),
        translate("stonetombs.mode.drop_items")
      ],
      { defaultValueIndex: currentMode }
    )
    .toggle(translate("stonetombs.ui.settings.preview"), { defaultValue: preview });

  form.show(player).then(response => {
    if (response.canceled) return;
    const selectedMode = Math.max(0, Math.min(2, Math.floor(Number(response.formValues?.[0]) || 0)));
    player.setDynamicProperty(PLAYER_RECOVERY_MODE, selectedMode);
    player.setDynamicProperty(PLAYER_PREVIEW, Boolean(response.formValues?.[1]));
    player.sendMessage(translate("stonetombs.message.player_settings_saved"));
  }).catch(() => {});
}

export function colorName(player) {
  const current = Math.max(0, Math.min(COLOR_NAME_CHOICES.length - 1, getScore(player, PLAYER_COLOR_SCORE)));
  const form = new ModalFormData()
    .title("§l§0")
    .dropdown({ translate: "dropdown.grave.color_name" }, COLOR_NAME_CHOICES, { defaultValueIndex: current });
  form.show(player).then(response => {
    if (response.canceled) return;
    const selected = Number(response.formValues[0]) || 0;
    player.runCommand(`scoreboard players set @s ${PLAYER_COLOR_SCORE} ${selected}`);
    player.sendMessage({ rawtext: [{ translate: "responce.grave.color_name" }] });
  }).catch(() => {});
}

export function visualTombsConfig(player, backToPlayerSettings = false) {
  const form = new ActionFormData()
    .title("§l§0")
    .body({ translate: "body.grave.visual_config" })
    .button({ translate: "button.grave.model_config" })
    .button({ translate: "button.grave.color_name" })
    .button(translate("stonetombs.ui.back"));
  form.show(player).then(response => {
    if (response.canceled) return;
    if (response.selection === 0) modelTombsConfig(player, backToPlayerSettings);
    if (response.selection === 1) colorName(player);
    if (response.selection === 2) {
      if (backToPlayerSettings) openPlayerSettings(player);
      else ConfigForm(player);
    }
  }).catch(() => {});
}

export function modelTombsConfig(player, backToPlayerSettings = false) {
  const form = new ActionFormData()
    .title("§l§0")
    .body({ translate: "body.grave.model_config" })
    .button({ translate: "button.grave.random_model" });
  for (let i = 1; i <= 17; i++) {
    form.button({ rawtext: [{ translate: "button.grave.model_select" }, { text: ` ${i}` }] }, `textures/models_img/tomb_${i}`);
  }
  form.button(translate("stonetombs.ui.back"));
  form.show(player).then(response => {
    if (response.canceled) return;
    if (response.selection === 0) {
      player.runCommand(`scoreboard players set @s ${PLAYER_MODEL_SCORE} 0`);
      player.sendMessage({ translate: "responce.grave.random_model" });
      return;
    }
    if (response.selection >= 1 && response.selection <= 17) {
      player.runCommand(`scoreboard players set @s ${PLAYER_MODEL_SCORE} ${response.selection}`);
      player.sendMessage({ rawtext: [{ translate: "responce.grave.model" }, { text: ` ${response.selection}` }] });
      return;
    }
    if (response.selection === 18) visualTombsConfig(player, backToPlayerSettings);
  }).catch(() => {});
}

export function ConfigForm(player) {
  // This menu is intentionally available to every player.
  // Permission checks happen only when Admin Config is selected.
  const form = new ActionFormData()
    .title("§l§0")
    .body(translate("stonetombs.ui.config_hub.body"))
    .button(translate("stonetombs.ui.config_hub.admin"))
    .button(translate("stonetombs.ui.config_hub.personal"))
    .button(translate("stonetombs.ui.guide.button"));

  form.show(player).then(response => {
    if (response.canceled) return;
    if (response.selection === 0) {
      if (!canConfigure(player)) {
        player.sendMessage(translate("stonetombs.message.config_denied"));
        return;
      }
      openAdminConfig(player);
      return;
    }
    if (response.selection === 1) openPlayerSettings(player);
    if (response.selection === 2) openConfigGuide(player);
  }).catch(() => {});
}

function openConfigGuide(player) {
  const form = new ActionFormData()
    .title("§l§0")
    .body(translate("stonetombs.ui.guide.body"))
    .button(translate("stonetombs.ui.guide.basics"))
    .button(translate("stonetombs.ui.config_hub.personal"))
    .button(translate("stonetombs.ui.config_hub.admin"))
    .button(translate("stonetombs.ui.settings.recovery_mode"))
    .button(translate("stonetombs.ui.guide.safe_placement"))
    .button(translate("stonetombs.ui.guide.keys"))
    .button(translate("stonetombs.ui.guide.public_graves"))
    .button(translate("stonetombs.ui.server.access"))
    .button(translate("stonetombs.ui.back"));

  form.show(player).then(response => {
    if (response.canceled) return;
    const pages = [
      "stonetombs.ui.guide.basics_body",
      "stonetombs.ui.guide.personal_body",
      "stonetombs.ui.guide.admin_body",
      "stonetombs.ui.guide.recovery_body",
      "stonetombs.ui.guide.safe_placement_body",
      "stonetombs.ui.guide.keys_body",
      "stonetombs.ui.guide.public_graves_body",
      "stonetombs.ui.guide.access_body"
    ];
    if (response.selection >= 0 && response.selection < pages.length) {
      openConfigGuidePage(player, pages[response.selection]);
      return;
    }
    if (response.selection === pages.length) ConfigForm(player);
  }).catch(() => {});
}

function openConfigGuidePage(player, bodyKey) {
  const form = new ActionFormData()
    .title("§l§0")
    .body(translate(bodyKey))
    .button(translate("stonetombs.ui.back"));

  form.show(player).then(response => {
    if (response.canceled) return;
    openConfigGuide(player);
  }).catch(() => {});
}

function openAdminConfig(player) {
  if (!canConfigure(player)) {
    player.sendMessage(translate("stonetombs.message.config_denied"));
    return;
  }

  const form = new ActionFormData()
    .title("§l§0")
    .body(translate("stonetombs.ui.admin.body"))
    .button(translate("stonetombs.ui.server.general"))
    .button(translate("stonetombs.ui.server.recovery"))
    .button(translate("stonetombs.ui.server.access"))
    .button(translate("stonetombs.ui.back"));

  form.show(player).then(response => {
    if (response.canceled) return;
    if (response.selection === 0) configGeneral(player);
    if (response.selection === 1) configRecovery(player);
    if (response.selection === 2) configAccess(player);
    if (response.selection === 3) ConfigForm(player);
  }).catch(() => {});
}

function configGeneral(player) {
  if (!canConfigure(player)) return;
  const form = new ModalFormData()
    .title("§l§0")
    .dropdown(
      { translate: "dropdown.grave.key_mode" },
      [translate("stonetombs.key.always_enchanted"), translate("stonetombs.key.random_enchanted")],
      { defaultValueIndex: numberProp("key_status", 0) }
    )
    .toggle({ translate: "options.config.name" }, { defaultValue: boolProp("tombs_name", true) })
    .toggle({ translate: "options.config.show_chat" }, { defaultValue: boolProp("show_cords_chat", true) })
    .toggle({ translate: "options.config.show_key" }, { defaultValue: boolProp("show_cords_item", true) })
    .toggle({ translate: "options.config.lose" }, { defaultValue: boolProp("lose_key", false) })
    .toggle({ translate: "options.config.inv" }, { defaultValue: boolProp("empty_inv", false) })
    .toggle({ translate: "options.config.zombie" }, { defaultValue: boolProp("spawn_zombie", false) })
    .toggle({ translate: "options.config.bones" }, { defaultValue: boolProp("spawn_bones", false) });

  form.show(player).then(response => {
    if (response.canceled) return;
    world.setDynamicProperty("key_status", Number(response.formValues[0]) || 0);
    world.setDynamicProperty("tombs_name", Boolean(response.formValues[1]));
    world.setDynamicProperty("show_cords_chat", Boolean(response.formValues[2]));
    world.setDynamicProperty("show_cords_item", Boolean(response.formValues[3]));
    world.setDynamicProperty("lose_key", Boolean(response.formValues[4]));
    world.setDynamicProperty("empty_inv", Boolean(response.formValues[5]));
    world.setDynamicProperty("spawn_zombie", Boolean(response.formValues[6]));
    world.setDynamicProperty("spawn_bones", Boolean(response.formValues[7]));
    player.sendMessage(translate("stonetombs.message.config_saved"));
  }).catch(() => {});
}

function configRecovery(player) {
  if (!canConfigure(player)) return;
  const xpIndex = [0, 25, 50, 75, 100].indexOf(numberProp("st_store_xp_percent", 100));
  const form = new ModalFormData()
    .title("§l§0")
    .dropdown(
      translate("stonetombs.ui.settings.store_xp"),
      ["0%", "25%", "50%", "75%", "100%"],
      { defaultValueIndex: xpIndex < 0 ? 4 : xpIndex }
    )
    .toggle(translate("stonetombs.ui.settings.teleport_keys"), { defaultValue: boolProp("st_teleport_keys", true) })
    .dropdown(
      translate("stonetombs.ui.settings.teleport_cost"),
      [
        translate("stonetombs.teleport_cost.free"),
        translate("stonetombs.teleport_cost.1"),
        translate("stonetombs.teleport_cost.3"),
        translate("stonetombs.teleport_cost.5"),
        translate("stonetombs.teleport_cost.10")
      ],
      { defaultValueIndex: Math.max(0, [0, 1, 3, 5, 10].indexOf(numberProp("st_teleport_level_cost", 0))) }
    )
    .toggle(translate("stonetombs.ui.settings.tracking"), { defaultValue: boolProp("st_tracking_enabled", true) })
    .toggle(translate("stonetombs.ui.settings.preview_global"), { defaultValue: boolProp("st_grave_preview", true) });

  form.show(player).then(response => {
    if (response.canceled) return;
    const xpValues = [0, 25, 50, 75, 100];

    // Safe placement + emergency 4x4 platform are permanent core behavior.
    world.setDynamicProperty("st_safe_placement", true);
    world.setDynamicProperty("st_void_platform", true);

    world.setDynamicProperty("st_store_xp_percent", xpValues[Number(response.formValues[0]) || 0]);
    world.setDynamicProperty("st_teleport_keys", Boolean(response.formValues[1]));
    world.setDynamicProperty("st_teleport_level_cost", [0, 1, 3, 5, 10][Number(response.formValues[2]) || 0]);
    world.setDynamicProperty("st_tracking_enabled", Boolean(response.formValues[3]));
    world.setDynamicProperty("st_grave_preview", Boolean(response.formValues[4]));
    player.sendMessage(translate("stonetombs.message.config_saved"));
  }).catch(() => {});
}

function configAccess(player) {
  if (!canConfigure(player)) return;
  const expirationValues = [0, 15, 30, 60, 360, 720, 1440, 4320, 10080];
  const maxValues = [0, 3, 5, 10, 20];
  const expIndex = Math.max(0, expirationValues.indexOf(numberProp("st_expiration_minutes", 0)));
  const maxIndex = Math.max(0, maxValues.indexOf(numberProp("st_max_graves", 0)));
  const accessValues = [0, 2, 3]; // Owner Only, Owner Then Public, Everyone
  const currentAccess = Math.floor(numberProp("st_access_mode", 0));
  const accessIndexRaw = accessValues.indexOf(currentAccess);
  const accessIndex = accessIndexRaw >= 0 ? accessIndexRaw : 0;
  const form = new ModalFormData()
    .title("§l§0")
    .dropdown(
      translate("stonetombs.ui.settings.access_mode"),
      [
        translate("stonetombs.access.owner"),
        translate("stonetombs.access.public_timer"),
        translate("stonetombs.access.everyone")
      ],
      { defaultValueIndex: accessIndex }
    )
    .dropdown(
      translate("stonetombs.ui.settings.public_after"),
      [
        translate("stonetombs.time.30s"),
        translate("stonetombs.time.1m"),
        translate("stonetombs.time.5m"),
        translate("stonetombs.time.15m"),
        translate("stonetombs.time.30m"),
        translate("stonetombs.time.60m")
      ],
      { defaultValueIndex: Math.max(0, [0.5, 1, 5, 15, 30, 60].indexOf(numberProp("st_public_after_minutes", 5))) }
    )
    .dropdown(
      translate("stonetombs.ui.settings.expiration"),
      [
        translate("stonetombs.expiration.never"),
        translate("stonetombs.expiration.15m"),
        translate("stonetombs.expiration.30m"),
        translate("stonetombs.expiration.1h"),
        translate("stonetombs.expiration.6h"),
        translate("stonetombs.expiration.12h"),
        translate("stonetombs.expiration.24h"),
        translate("stonetombs.expiration.3d"),
        translate("stonetombs.expiration.7d")
      ],
      { defaultValueIndex: expIndex }
    )
    .dropdown(
      translate("stonetombs.ui.settings.expiration_action"),
      [
        translate("stonetombs.expiration.keep"),
        translate("stonetombs.expiration.drop"),
        translate("stonetombs.expiration.delete")
      ],
      { defaultValueIndex: numberProp("st_expiration_action", 0) }
    )
    .dropdown(
      translate("stonetombs.ui.settings.max_graves"),
      [
        translate("stonetombs.max.unlimited"), "3", "5", "10", "20"
      ],
      { defaultValueIndex: maxIndex }
    );

  form.show(player).then(response => {
    if (response.canceled) return;
    const access = accessValues[Number(response.formValues[0]) || 0] ?? 0;
    const publicMinutes = [0.5, 1, 5, 15, 30, 60][Number(response.formValues[1]) || 0];
    world.setDynamicProperty("st_access_mode", access);
    world.setDynamicProperty("owner_restriction", access !== 3);
    world.setDynamicProperty("st_public_after_minutes", publicMinutes);
    world.setDynamicProperty("st_expiration_minutes", expirationValues[Number(response.formValues[2]) || 0]);
    world.setDynamicProperty("st_expiration_action", Number(response.formValues[3]) || 0);
    world.setDynamicProperty("st_max_graves", maxValues[Number(response.formValues[4]) || 0]);
    player.sendMessage(translate("stonetombs.message.config_saved"));
  }).catch(() => {});
}

export function cleanupExpiredLoadedGraves() {
  const expirationMinutes = Math.max(0, numberProp("st_expiration_minutes", 0));
  if (expirationMinutes <= 0) return;
  const action = Math.max(0, Math.min(2, numberProp("st_expiration_action", 0)));
  if (action === 0) return;
  const cutoff = Date.now() - expirationMinutes * 60000;

  for (const dimensionId of DIMENSION_IDS) {
    let graves = [];
    try {
      graves = world.getDimension(dimensionId).getEntities({ type: GRAVE_TYPE });
    } catch {
      continue;
    }

    for (const grave of graves) {
      const created = Number(grave.getDynamicProperty("st_created")) || 0;
      if (!created || created > cutoff) continue;

      const graveId = String(grave.getDynamicProperty("st_id") || "");
      const ownerId = String(grave.getDynamicProperty("st_owner") || "");
      const record = graveRecordFromEntity(grave);
      const inv = graveInventory(grave);

      if (action === 1 && inv) {
        // Remove the grave but leave all stored items at its location.
        for (let i = 0; i < inv.size; i++) {
          const item = inv.getItem(i);
          if (!item) continue;
          try {
            grave.dimension.spawnItem(item, grave.location);
            inv.setItem(i);
          } catch {}
        }
      } else if (action === 2 && inv) {
        // Remove the grave and permanently remove every stored item.
        for (let i = 0; i < inv.size; i++) inv.setItem(i);
      }

      if (graveId) markGraveRemoved(graveId);

      // The expiration alert is intentionally online-only. Offline owners do not
      // receive a delayed notification when they return.
      for (const player of world.getPlayers()) {
        if (player.id !== ownerId) continue;

        player.sendMessage({
          rawtext: [
            { translate: action === 1
              ? "stonetombs.message.grave_expired_drop"
              : "stonetombs.message.grave_expired_delete" },
            { text: ` §e#${record.n || 0} §7| §f${record.x} ${record.y} ${record.z} §7| ` },
            { translate: dimensionTranslationKey(record.d) }
          ]
        });
        try { player.runCommand("playsound random.levelup @s ~~~ 0.9 0.65"); } catch {}

        if (graveId) {
          removeGraveRecord(player, graveId);
          removeGraveKeysById(player, graveId);
        }
        break;
      }

      try {
        grave.triggerEvent("new:entity_death");
      } catch {}
    }
  }
}

export function getColorCode(player) {
  const index = Math.max(0, Math.min(COLOR_CODES.length - 1, getScore(player, PLAYER_COLOR_SCORE)));
  return COLOR_CODES[index] || "§f";
}

// Compatibility exports retained for older imports / future patches.
export function config_default() {
  initializeWorldDefaults();
}
export function getEquip() {}
export function allTransf(origin, destiny) {
  return transferPlayerToGraveExact(origin, destiny);
}
export function setScore(player, objective, score) {
  const obj = world.scoreboard.getObjective(objective);
  return obj ? obj.setScore(player, score) : 0;
}
export function addScore(player, objective, score) {
  const obj = world.scoreboard.getObjective(objective);
  return obj ? obj.addScore(player, score) : 0;
}
export function addEffect(entity, effectType, duration, level, particles) {
  return entity.addEffect(effectType, duration * 2, { amplifier: level, showParticles: particles });
}
export function removeEffect(entity, effectType) {
  return entity.removeEffect(effectType);
}
