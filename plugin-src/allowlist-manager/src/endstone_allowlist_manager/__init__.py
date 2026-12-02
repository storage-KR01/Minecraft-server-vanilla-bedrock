import re
import json

from pathlib import Path

from endstone import Player
from endstone.plugin import Plugin
from endstone.command import Command, CommandSender, ConsoleCommandSender


class AllowlistManager(Plugin):
    api_version = "0.11"

    commands = {
        "wl": {
            "description": "Manage server allowlist",
            "usages": [
                "/wl",
                "/wl <action: string>",
                "/wl <action: string> <gamertag: string>",
            ],
            "permissions": [
                "allowlist_manager.command.wl"
            ],
        }
    }

    permissions = {
        "allowlist_manager.command.wl": {
            "description": "Manage server allowlist",
            "default": "op",
        }
    }

    def on_enable(self):
        self.logger.info("Allowlist Manager v1.0.0 enabled")

    def show_help(self, sender):
        sender.send_message("§6===== ALLOWLIST MANAGER =====")
        sender.send_message("§e/wl add <gamertag> §7- Add player")
        sender.send_message("§e/wl remove <gamertag> §7- Remove player")
        sender.send_message("§e/wl list §7- List players")
        sender.send_message("§e/wl help §7- Show help")

    def read_allowlist(self):
        path = Path(
            "/home/mcadmin/Minecraft-server-vanilla-bedrock/"
            "allowlist.json"
        )

        data = json.loads(path.read_text(encoding="utf-8"))

        return [
            str(entry["name"])
            for entry in data
            if isinstance(entry, dict) and "name" in entry
        ]

    def on_command(
        self,
        sender: CommandSender,
        command: Command,
        args: list[str]
    ) -> bool:

        if command.name != "wl":
            return False

        # Only operators and the real server console.
        authorized = (
            isinstance(sender, ConsoleCommandSender)
            or (
                isinstance(sender, Player)
                and sender.is_op
            )
        )

        if not authorized:
            sender.send_error_message("Permission denied.")
            return True

        if not args or args[0].lower() == "help":
            self.show_help(sender)
            return True

        action = args[0].lower()

        try:
            if action == "list":
                if len(args) != 1:
                    self.show_help(sender)
                    return True

                names = self.read_allowlist()

                sender.send_message(
                    f"§6===== ALLOWLIST ({len(names)}) ====="
                )

                for index, name in enumerate(names, 1):
                    sender.send_message(f"§7{index}. §f{name}")

                return True

            if action not in ("add", "remove"):
                self.show_help(sender)
                return True

            if len(args) != 2:
                sender.send_error_message(
                    f'Usage: /wl {action} "<gamertag>"'
                )
                return True

            name = args[1].strip()

            # Reject selectors, quotes, command delimiters,
            # control characters and other unsafe input.
            if not re.fullmatch(
                r"[A-Za-z0-9][A-Za-z0-9 _-]{0,31}",
                name
            ):
                sender.send_error_message("Invalid gamertag.")
                return True

            before = {
                n.casefold() for n in self.read_allowlist()
            }

            if action == "add" and name.casefold() in before:
                sender.send_message(
                    f"§e{name} is already allowlisted."
                )
                return True

            if action == "remove" and name.casefold() not in before:
                sender.send_error_message(
                    f"{name} is not allowlisted."
                )
                return True

            # Prevent an operator from removing themselves.
            if (
                action == "remove"
                and isinstance(sender, Player)
                and sender.name.casefold() == name.casefold()
            ):
                sender.send_error_message(
                    "You cannot remove yourself."
                )
                return True

            self.logger.info(
                f"AUDIT: {sender.name} requested {action} {name}"
            )

            result = self.server.dispatch_command(
                self.server.command_sender,
                f'allowlist {action} "{name}"'
            )

            after = {
                n.casefold() for n in self.read_allowlist()
            }

            success = result and (
                (action == "add" and name.casefold() in after)
                or
                (action == "remove" and name.casefold() not in after)
            )

            if not success:
                sender.send_error_message(
                    "Change not confirmed. Check server console."
                )
                self.logger.warning(
                    f"AUDIT: Unconfirmed {action} {name}"
                )
                return True

            verb = "Added" if action == "add" else "Removed"

            sender.send_message(
                f"§a{verb} {name} successfully."
            )

            self.logger.info(
                f"AUDIT: {sender.name} successfully "
                f"executed {action} {name}"
            )

        except Exception as error:
            self.logger.error(
                f"Allowlist operation failed: {error}"
            )
            sender.send_error_message(
                "Allowlist operation failed. Check server logs."
            )

        return True
