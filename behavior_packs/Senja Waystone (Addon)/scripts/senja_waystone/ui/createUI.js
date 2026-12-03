import { ModalFormData } from "@minecraft/server-ui";
import { apiWarn } from "../../0-lib/player/warn";
import { waystoneInfo } from "../lib/waystone/info";
import { apiWaystoneSpace, hasWaystoneTop } from "../lib/waystone/space";
import { colorDimension } from "./listUI";

export function waystoneUICreate(player, block) {
  const { dimension, typeId } = block;
  return new ModalFormData()
    .title("ui.senja_waystone:waystone.create.title")
    .textField("ui.senja_waystone:waystone.create.textField", "ui.senja_waystone:waystone.create.textFieldHold")
    .toggle("ui.senja_waystone:waystone.create.toggle")
    .submitButton("ui.senja_waystone:waystone.create.button")
    .show(player)
    .then(({ canceled, formValues }) => {
      if (canceled || !formValues || !player.isValid) return;
      const [name, access] = formValues;
      if (typeof name !== "string" || typeof access !== "boolean" || !name.replace(/§.|§/g, "")) {
        apiWarn.notify(player, "block.warn.senja_waystone:waystone.fail_create_waystone", {
          type: "actionbar",
          sound: "warn.senjacraft:break"
        });
        return;
      }

      if (player.dimension.id !== dimension.id || !block.isValid || block.typeId !== typeId ||
          block.permutation.getState("senjacraft:waystone") !== 1 ||
          block.permutation.getState("senjacraft:waystone_on") || !hasWaystoneTop(block)) return;

      const savedName = waystoneInfo.saveWaystone(player, { name, access, pos: block.location });
      apiWaystoneSpace.setOn(player, block);
      apiWarn.notify(player, {
        translate: "block.warn.senja_waystone:waystone.create_waystone",
        with: [`${colorDimension[dimension.id] ?? ""}${savedName}`]
      });
      dimension.playSound("block.senja_waystone:waystone.create", block.center());
    });
}
