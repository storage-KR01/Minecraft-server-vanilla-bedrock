// The slash commands. Every setting has a custom command registered at startup through the stable registry:
//   /atlas3d:minimap [on|off]    /atlas3d:compass [on|off]    /atlas3d:coords [on|off]    /atlas3d:info [on|off]    /atlas3d:style [vanilla|vanilla_round|minimap]
//   /atlas3d:color <default|white|red|orange|yellow|lime|green|aqua|blue|purple|pink>
//   /atlas3d:marks_reset         /atlas3d:tint [on|off]       /atlas3d:menu      /atlas3d:model [on|off] (atlas/model-view.js)
//   /atlas3d:map [on|off] (the live map, atlas/live-map.js)    /atlas3d:diag (the health report, atlas/diag.js)
// The map is always drawn in 3D: there is no command for a flat one.
// The descriptions the game lists are lang keys (icedfox_atlas.command.<name>), so they read in English or Spanish.
// The first six, marks_reset and menu are per player, open to anyone and need no cheats, so they work on a survival world or a Realm. The
// tint changes the biome colours of the world for everybody, so it asks for a game director (still without cheats). The menu opens the Atlas
// book, whose Settings page holds all of them (book/settings-page.js), and what it runs is the shared function of each command. The
// `/scriptevent icedfox_atlas:<setting>` forms stay as aliases of the same functions; they need cheats and an operator.
//
// A command callback runs in a restricted context that may not write, so it only checks who ran the command and hands the work to
// system.run. The work is the shared function of each setting (settings.js, compass/controller.js, style.js, color.js, tint.js, runtime.js),
// which also answers in chat, so a command and its script event cannot drift apart.
import { CommandPermissionLevel, CustomCommandParamType, CustomCommandSource, CustomCommandStatus, system } from '@minecraft/server';
import { changeMinimap } from './settings.js';
import { STYLE_WORDS, changeHudStyle } from './style.js';
import { HUD_COLORS, changeHudColor } from './color.js';
import { changeTint } from './tint.js';
import { resetMarks } from './runtime.js';
import { tellReport } from './diag.js';

/** All the commands of an add-on share one namespace (the registry refuses a second one), enums included. */
export const COMMAND_NAMESPACE = 'atlas3d';
const SWITCH_ENUM = `${COMMAND_NAMESPACE}:switch`;
const LOOK_ENUM = `${COMMAND_NAMESPACE}:look`;
const HUE_ENUM = `${COMMAND_NAMESPACE}:hue`;
const PLAYER_ONLY = 'This command needs a player: run it in chat.';

/** @typedef {import('@minecraft/server').Player} Player */
/** @typedef {{change:(player:Player, key:'bar'|'coords'|'info', request:string)=>unknown}} CompassSwitches */
/** @typedef {{open:(player:Player)=>unknown}} BookMenu the Atlas book (book/install.js) */
/** @typedef {{change:(player:Player, request:string)=>unknown}} ModelSwitch the model view (atlas/model-view.js), the live map (atlas/live-map.js) */
/** @typedef {{compass:CompassSwitches, menu:BookMenu, report:(scope:string, error:unknown)=>void, model?:ModelSwitch, live?:ModelSwitch,
 *  diag?:{report:()=>{verdicts:import('./diag.js').AreaVerdict[], detail:string[]}}}} CommandDeps `diag`: /atlas3d:diag prints it (none: no command) */

/** The player who typed the command, or undefined for a command block, the server console or a non-player entity.
 *  @param {import('@minecraft/server').CustomCommandOrigin} origin @returns {Player|undefined} */
function playerOf(origin) {
    const source = origin.sourceType === CustomCommandSource.Entity ? origin.sourceEntity : undefined;
    return source?.typeId === 'minecraft:player' ? /** @type {Player} */ (source) : undefined;
}

/** @param {import('@minecraft/server').CustomCommandRegistry} registry @param {CommandDeps} deps */
export function registerCommands(registry, { compass, menu, report, model, live, diag }) {
    /** Wraps a setting's shared function as a command callback: the optional word goes in as an empty request when it is missing.
     *  @param {string} name @param {(player:Player, request:string)=>unknown} work
     *  @returns {(origin:import('@minecraft/server').CustomCommandOrigin, word?:string)=>import('@minecraft/server').CustomCommandResult} */
    const callback = (name, work) => (origin, word) => {
        const player = playerOf(origin);
        if (!player) return { status: CustomCommandStatus.Failure, message: PLAYER_ONLY };
        system.run(() => {
            try {
                work(player, word ?? '');
            } catch (error) {
                report(`command ${name}`, error);
            }
        });
        return { status: CustomCommandStatus.Success };
    };
    /** The description is a lang key (RP/texts/*.lang, `icedfox_atlas.command.<name>`): the game lists it in the player's language.
     *  @param {string} name @param {string} [word] the enum of the word; optional unless `required`
     *  @param {CommandPermissionLevel} [permissionLevel] @param {boolean} [required] the player must give the word
     *  @returns {import('@minecraft/server').CustomCommand} */
    const definition = (name, word, permissionLevel = CommandPermissionLevel.Any, required = false) => ({
        name: `${COMMAND_NAMESPACE}:${name}`,
        description: `icedfox_atlas.command.${name}`,
        permissionLevel,
        cheatsRequired: false,
        ...(word === undefined ? {} : { [required ? 'mandatoryParameters' : 'optionalParameters']: [{ name: word, type: CustomCommandParamType.Enum }] }),
    });
    /** @param {import('@minecraft/server').CustomCommand} command @param {(player:Player, request:string)=>unknown} work */
    const add = (command, work) => registry.registerCommand(command, callback(command.name, work));

    registry.registerEnum(SWITCH_ENUM, ['on', 'off']);
    registry.registerEnum(LOOK_ENUM, [...STYLE_WORDS]);
    registry.registerEnum(HUE_ENUM, [...HUD_COLORS]);
    add(definition('minimap', SWITCH_ENUM),
        (player, request) => changeMinimap(player, request, report));
    add(definition('compass', SWITCH_ENUM),
        (player, request) => compass.change(player, 'bar', request));
    add(definition('coords', SWITCH_ENUM),
        (player, request) => compass.change(player, 'coords', request));
    add(definition('info', SWITCH_ENUM),
        (player, request) => compass.change(player, 'info', request));
    add(definition('style', LOOK_ENUM),
        (player, request) => changeHudStyle(player, request, report));
    add(definition('color', HUE_ENUM, CommandPermissionLevel.Any, true),
        (player, request) => changeHudColor(player, request, report));
    add(definition('model', SWITCH_ENUM),
        (player, request) => model?.change(player, request));
    add(definition('map', SWITCH_ENUM),
        (player, request) => live?.change(player, request));
    add(definition('marks_reset'),
        player => resetMarks(player));
    add(definition('tint', SWITCH_ENUM, CommandPermissionLevel.GameDirectors),
        (player, request) => changeTint(player, request, report));
    add(definition('menu'),
        player => menu.open(player));
    // The health report (any player, release too): a few lines in chat, all of it in the Content Log.
    if (diag !== undefined) add(definition('diag'), player => tellReport(player, diag.report()));
}

/** Registers the commands when the engine opens the registry (once, at startup). A refusal is reported, never thrown: the add-on
 *  keeps working through the script events.
 *  @param {CommandDeps} deps */
export function installCommands(deps) {
    system.beforeEvents.startup.subscribe(({ customCommandRegistry }) => {
        try {
            registerCommands(customCommandRegistry, deps);
        } catch (error) {
            deps.report('commands', error);
        }
    });
}
