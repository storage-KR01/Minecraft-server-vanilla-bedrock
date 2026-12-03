import {
  world,
  EntityComponentTypes,
  EquipmentSlot,
  system
} from "@minecraft/server";

import {
  addItem,
  canOpenGrave,
  cleanupExpiredLoadedGraves,
  ConfigForm,
  dead_event,
  hasStorableItems,
  hasXpToStore,
  initializeWorldDefaults,
  notifyUpcomingExpirations,
  openPlayerSettings,
  openRecoveryMenu,
  processPendingDeath,
  processXpOnlyDeath,
  playerKey,
  recoverGraveFromHit,
  removeExpiredGrave,
  teleportUsingKey,
  toggleTrackingForKey,
  updateTrackingAndPreview
} from "./functions.js";

function ensureBaseScoreboards(player) {
  if (player.hasTag("addScores")) return;
  player.addTag("addScores");
  try { player.runCommand("scoreboard objectives add modelTombs dummy"); } catch {}
  try { player.runCommand("scoreboard objectives add colorNameStatus dummy"); } catch {}
  try { player.runCommand("scoreboard players set @s modelTombs 0"); } catch {}
  try { player.runCommand("scoreboard players set @s colorNameStatus 0"); } catch {}
}

function processLegacyPendingDeath(player) {
  if (!player.hasTag("dead")) return false;
  let cords;
  let dim;
  for (const tag of player.getTags()) {
    if (tag.startsWith("cords:")) cords = tag.replace("cords:", "");
    if (tag.startsWith("dim:")) dim = tag.replace("dim:", "");
  }
  if (!cords || !dim) {
    player.removeTag("dead");
    return false;
  }
  // Old V1.8 deaths are converted to a legacy key so updating mid-world cannot permanently lock the player in the dead state.
  playerKey(player, cords, dim);
  player.removeTag("dead");
  player.removeTag(`cords:${cords}`);
  player.removeTag(`dim:${dim}`);
  return true;
}

world.afterEvents.playerSpawn.subscribe(spawn => {
  const player = spawn.player;
  // Intentionally preserved: StoneTombs currently relies on keepInventory to capture the inventory safely.
  player.runCommand(`gamerule sendCommandFeedback false`);
  player.runCommand(`gamerule keepInventory true`);
  player.runCommand(`gamerule showTags false`);

  initializeWorldDefaults();
  ensureBaseScoreboards(player);

  const processedV2Death = processPendingDeath(player);
  if (!processedV2Death) processLegacyPendingDeath(player);

  // Remove obsolete StoneTombs keys on spawn.
  const keyIds = new Set([
    "new:key", "new:key2", "new:config_key", "new:key_multi"
  ]);

  try {
    const inv = player.getComponent(EntityComponentTypes.Inventory)?.container;
    if (inv) {
      for (let i = 0; i < inv.size; i++) {
        const item = inv.getItem(i);
        if (item && keyIds.has(item.typeId)) inv.setItem(i);
      }
    }

    const eq = player.getComponent(EntityComponentTypes.Equippable);
    const offhand = eq?.getEquipment(EquipmentSlot.Offhand);
    if (offhand && keyIds.has(offhand.typeId)) {
      eq.setEquipment(EquipmentSlot.Offhand, undefined);
    }
  } catch {}


});

world.afterEvents.entityDie.subscribe(event => {
  const player = event.deadEntity;
  if (!player || player.typeId !== "minecraft:player") return;
  if (player.hasTag("dead")) return;

  const emptyInvEnabled = Boolean(world.getDynamicProperty("empty_inv"));
  if (!emptyInvEnabled && !hasStorableItems(player) && !hasXpToStore(player)) {
    // keepInventory also preserves XP. When no grave is needed, emulate a normal
    // XP death separately so a 0%/very-low storage setting cannot preserve XP.
    processXpOnlyDeath(player);
    player.sendMessage({ translate: "action.graves.empty" });
    return;
  }

  dead_event(player, event.damageSource);
});

// Physical key interactions disabled.

world.afterEvents.entityHitEntity.subscribe(event => {
  const grave = event.hitEntity;
  const player = event.damagingEntity;

  if (!grave || !player) return;
  if (grave.typeId !== "new:tumba") return;
  if (player.typeId !== "minecraft:player") return;

  if (!canOpenGrave(player, grave, undefined)) {
    player.sendMessage("This grave is not yours or has expired.");
    return;
  }

  recoverGraveFromHit(grave, player, undefined, false);
});

// Tracking / nearby grave preview. Kept at 10 ticks for responsiveness without a per-tick scan.
system.runInterval(updateTrackingAndPreview, 10);

world.afterEvents.entityLoad.subscribe(({ entity }) => removeExpiredGrave(entity));
system.runInterval(cleanupExpiredLoadedGraves, 20);
system.runInterval(notifyUpcomingExpirations, 100);
