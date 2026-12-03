import{BlockPermutation as a0_0x35ffba,EntityComponentTypes as a0_0x160b05,EquipmentSlot as a0_0x12e1bd,GameMode as a0_0x1d3f6f,ItemStack as a0_0x372a96}from'@minecraft/server';import{AddonConfig as a0_0x526b6c,upgradeXpDiscount as a0_0x24f438}from'../../variables';import{apiScoreboard as a0_0x524870}from'../../../0-lib/math/scoreboard';import{MessageFormData as a0_0xed4ada}from'@minecraft/server-ui';import{apiWarn as a0_0x12adac}from'../../../0-lib/player/warn';import{apiItemAmount as a0_0x279dba}from'../item/itemAmount';import{waystoneCache as a0_0x143959}from'../cache/waystone';import{waystoneInfo as a0_0x1b8dd6}from'./info';
export function hasWaystoneTop(base) {
  const top = base.above();
  return top?.typeId === base.typeId && top.permutation.getState("senjacraft:waystone") === 2;
}
export const apiWaystoneSpace=new class{['setOff'](_0x2797aa,_0x101b3a){const _0x3a4b17=_0x101b3a['above'](0x1);_0x3a4b17&&(this['setBlock'](_0x2797aa['dimension'],_0x101b3a['typeId'],_0x101b3a['location'],{'senjacraft:waystone':0x1}),this['setBlock'](_0x2797aa['dimension'],_0x101b3a['typeId'],_0x3a4b17['location'],{'senjacraft:waystone':0x2}));}['setOn'](_0x34d60a,_0x933ddc){const _0x553981=_0x933ddc['above'](0x1);_0x553981&&(this['setBlock'](_0x34d60a['dimension'],_0x933ddc['typeId'],_0x933ddc['location'],{'senjacraft:waystone':0x1,'senjacraft:waystone_on':!0x0}),this['setBlock'](_0x34d60a['dimension'],_0x933ddc['typeId'],_0x553981['location'],{'senjacraft:waystone':0x2,'senjacraft:waystone_on':!0x0}));}['setBlock'](_0x4da744,_0x87d710,_0x136516,_0x2effb2){_0x4da744['setBlockPermutation'](_0x136516,a0_0x35ffba['resolve'](_0x87d710,_0x2effb2));}['paintWaystone'](_0x4c1660,_0xb54d86){const _0x64ebcc=_0x4c1660['getComponent'](a0_0x160b05['Equippable'])?.['getEquipment'](a0_0x12e1bd['Mainhand']);if(!_0x64ebcc)return;const _0x26e9ca=dyesList['findIndex'](_0x417078=>_0x417078==_0x64ebcc['typeId']);if(-0x1==_0x26e9ca||_0xb54d86['permutation']['getState']('senjacraft:waystone_color')==_0x26e9ca)return;const _0xa59c9=''['concat'](_0xb54d86['dimension']['id']['replace']('minecraft:',''),'/')['concat'](_0xb54d86['x'],',')['concat'](_0xb54d86['y'],',')['concat'](_0xb54d86['z']);a0_0x143959['updateColor'](_0x26e9ca,_0xa59c9),a0_0x524870['setScore']('senja_waystone/w/'['concat'](_0xa59c9),'color',_0x26e9ca),_0xb54d86['setPermutation'](_0xb54d86['permutation']['withState']('senjacraft:waystone_color',_0x26e9ca)),_0x4c1660['dimension']['playSound']('block.senja_waystone:waystone.paint',_0xb54d86['bottomCenter']()),_0x4c1660['getGameMode']()!=a0_0x1d3f6f['Creative']&&(_0x64ebcc['amount']-0x1<0x1?_0x4c1660['getComponent'](a0_0x160b05['Equippable'])?.['setEquipment'](a0_0x12e1bd['Mainhand'],void 0x0):(_0x64ebcc['amount']-=0x1,_0x4c1660['getComponent'](a0_0x160b05['Equippable'])?.['setEquipment'](a0_0x12e1bd['Mainhand'],_0x64ebcc)));}['upgradeXp'](_0x453ff6,_0x167660,_0x3bae97,_0x573ff6){const _0x1354bf=''['concat'](_0x167660['dimension']['id']['replace']('minecraft:',''),'/')['concat'](_0x167660['x'],',')['concat'](_0x167660['y'],',')['concat'](_0x167660['z']),_0x1f6b1c=0x64*(a0_0x143959['getWaystone'](_0x1354bf)?.['xpDiscount']??0x1);if(_0x1f6b1c<=_0x3bae97)return;const _0x50a5f8=a0_0x24f438[_0x1f6b1c];_0x50a5f8&&_0x167660['dimension']['spawnItem'](new a0_0x372a96(_0x50a5f8),_0x453ff6['location']),a0_0x143959['updateDiscount'](_0x3bae97,_0x1354bf),a0_0x143959['updateLock'](!0x0,_0x1354bf),a0_0x524870['setScore']('senja_waystone/w/'['concat'](_0x1354bf),'lock',0x1),a0_0x524870['setScore']('senja_waystone/w/'['concat'](_0x1354bf),'xp_discount',_0x3bae97),a0_0x12adac['notify'](_0x453ff6,{'translate':'block.warn.senja_waystone:upgrades.xp_cost.success','with':[''+(0x64-_0x3bae97)]},{'sound':'warn.senjacraft:levelup'}),a0_0x279dba['decreaseHand'](_0x453ff6,_0x573ff6);}["waystoneToWarpstone"](player, block) {
  const { dimension, location, typeId } = block;
  const id = `${dimension.id.replace("minecraft:", "")}/${location.x},${location.y},${location.z}`;
  const record = a0_0x143959.getWaystone(id);
  if (!record || record.owner !== player.id) return;

  new a0_0xed4ada()
    .title("ui.senja_waystone:waystone.transform.title")
    .body("ui.senja_waystone:waystone.transform.body")
    .button1("ui.senja_waystone:waystone.yes")
    .button2("ui.senja_waystone:waystone.no")
    .show(player)
    .then(({ canceled, selection }) => {
      if (canceled || selection !== 0 || player.dimension.id !== dimension.id) return;
      if (!block.isValid || block.typeId !== typeId ||
          block.permutation.getState("senjacraft:waystone") !== 1 ||
          !hasWaystoneTop(block) || a0_0x143959.getWaystone(id) !== record) return;

      const top = block.above();
      block.setType("minecraft:air");
      if (top.typeId === typeId) top.setType("minecraft:air");
      a0_0x1b8dd6.removeWaystone(location, dimension.id);
      dimension.spawnItem(new a0_0x372a96("senjacraft:warpstone"), block.center());
      dimension.playSound("warn.senjacraft:deactive", block.bottomCenter());
    });
}
['calculateCost'](_0x1baf0f,_0x3dd71e){const _0x25115d=_0x3dd71e['x']-_0x1baf0f['x']+0.5,_0x146082=_0x3dd71e['z']-_0x1baf0f['z']+0.5,_0x373345=Math['floor'](Math['sqrt'](_0x25115d*_0x25115d+_0x146082*_0x146082)),_0x40b11f=Math['floor'](_0x373345/a0_0x526b6c['xpByDistance']);return _0x40b11f<a0_0x526b6c['xpMax']?{'cost':_0x40b11f,'distance':_0x373345}:{'cost':a0_0x526b6c['xpMax'],'distance':_0x373345};}}();export const dyesList=['minecraft:white_dye','minecraft:light_gray_dye','minecraft:gray_dye','minecraft:black_dye','minecraft:brown_dye','minecraft:red_dye','minecraft:orange_dye','minecraft:yellow_dye','minecraft:lime_dye','minecraft:green_dye','minecraft:cyan_dye','minecraft:light_blue_dye','minecraft:blue_dye','minecraft:purple_dye','minecraft:magenta_dye','minecraft:pink_dye'];