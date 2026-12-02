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
  openPlayerSettings,
  openRecoveryMenu,
  processPendingDeath,
  processXpOnlyDeath,
  playerKey,
  recoverGraveFromHit,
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

  // Every player receives the StoneTombs Config Key once.
  // The key opens both Personal Config and the protected Admin Config section.
  if (spawn.initialSpawn && !player.hasTag("key_config")) {
    addItem(player, "new:config_key", true, "none", []);
    player.addTag("key_config");
  }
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

world.afterEvents.itemUse.subscribe(data => {
  const player = data.source;
  const itemStack = data.itemStack;
  if (!player || !itemStack) return;

  if (itemStack.typeId === "new:config_key") {
    ConfigForm(player);
    return;
  }

  // Legacy compatibility: existing Multi Keys still work, but new players no longer receive one.
  // They now open Personal Config, where the Grave Manager lives.
  if (itemStack.typeId === "new:key_multi") {
    openPlayerSettings(player);
    return;
  }

  if (itemStack.typeId === "new:key" || itemStack.typeId === "new:key2") {
    if (player.isSneaking) {
      toggleTrackingForKey(player, itemStack);
      return;
    }
    teleportUsingKey(player, itemStack);
  }
});

world.afterEvents.entityHitEntity.subscribe(event => {
  const grave = event.hitEntity;
  const player = event.damagingEntity;
  if (!grave || !player) return;
  if (grave.typeId !== "new:tumba") return;
  if (player.typeId !== "minecraft:player") return;

  const equip = player.getComponent(EntityComponentTypes.Equippable);
  if (!equip) return;
  const hand = equip.getEquipment(EquipmentSlot.Mainhand);
  const canUseEmptyHand = canOpenGrave(player, grave, undefined);

  // Public graves can be recovered with an EMPTY hand. This applies to
  // Everyone immediately and Owner Then Public after its timer expires.
  if (!hand) {
    if (!canUseEmptyHand) {
      player.sendMessage({ translate: "action.players.no_key" });
      return;
    }

    if (player.isSneaking) {
      openRecoveryMenu(player, grave, undefined);
      return;
    }

    recoverGraveFromHit(grave, player, undefined, false);
    return;
  }

  const validKey = hand.typeId === "new:key" || hand.typeId === "new:key2" || hand.typeId === "new:config_key";
  if (!validKey) {
    if (canUseEmptyHand) {
      player.sendMessage({ translate: "stonetombs.message.public_empty_hand" });
    } else {
      player.sendMessage({ translate: "action.players.no_key" });
    }
    return;
  }

  if (!canOpenGrave(player, grave, hand)) {
    // A public grave does not turn unrelated keys (or a normal player's Config
    // Key) into master keys. Empty the hand instead.
    if (canUseEmptyHand) {
      player.sendMessage({ translate: "stonetombs.message.public_empty_hand" });
    } else {
      player.sendMessage({ translate: "stonetombs.message.wrong_grave_key" });
    }
    return;
  }

  if (player.isSneaking) {
    openRecoveryMenu(player, grave, hand);
    return;
  }

  recoverGraveFromHit(grave, player, hand, false);
});

// Tracking / nearby grave preview. Kept at 10 ticks for responsiveness without a per-tick scan.
system.runInterval(updateTrackingAndPreview, 10);

// Expiration only checks loaded grave entities; unloaded chunks are not force-loaded.
system.runInterval(cleanupExpiredLoadedGraves, 200);
