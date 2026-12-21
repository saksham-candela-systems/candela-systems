/**
 * Item-type glossary shared by the picture readers and the Price Book
 * resolver. A reader reports one of these keys; the crosswalk turns it into
 * the Candela item category and, where the Price Book has one, the rate
 * family. Types without a direct rate stay as unpriced lines with evidence.
 */
import type { ItemCategory } from "./itemCategory";

export const ITEM_TYPES = {
  demo_light_fixture: "remove existing lighting fixture",
  demo_linear_fixture_lf: "remove existing linear lighting (quantity in LF)",
  demo_wiring_device: "remove existing receptacle/switch/wiring device",
  demo_lighting_control: "remove existing lighting control device/sensor",
  demo_fa_device: "remove existing fire alarm device",
  demo_comm_device: "remove existing data/telephone/communication device",
  demo_equipment_connection: "remove/disconnect existing equipment connection",
  demo_disconnect: "remove existing disconnect switch",
  demo_panel: "remove existing panelboard",
  demo_transformer: "remove existing transformer",
  demo_junction_box: "remove existing junction box",
  demo_raceway_lf: "remove existing raceway/circuit/feeder (LF)",
  demo_av_device: "remove existing AV device",
  demo_security_device: "remove existing camera/access control/security device",
  remove_reinstall_fixture: "remove and reinstall existing lighting fixture",
  remove_reinstall_device: "remove and reinstall existing device",
  relocate_device: "relocate existing device/fixture",
  receptacle_duplex: "duplex receptacle",
  receptacle_gfci: "GFCI receptacle",
  receptacle_wp_gfci: "weatherproof GFCI receptacle",
  receptacle_quad: "quad receptacle",
  receptacle_simplex: "simplex receptacle",
  receptacle_special: "special purpose receptacle",
  receptacle_usb: "USB receptacle",
  floor_box: "floor box or poke-through",
  switch_single_pole: "single pole switch",
  switch_3way: "3-way switch",
  switch_4way: "4-way switch",
  switch_dimmer: "dimmer switch",
  switch_keyed: "key, pilot light, weatherproof or special switch",
  occupancy_sensor_ceiling: "ceiling occupancy/vacancy sensor",
  occupancy_sensor_wall: "wall occupancy sensor",
  daylight_sensor: "daylight/photo sensor",
  lighting_control_station: "lighting control station/keypad",
  lighting_relay_panel: "lighting relay/control panel",
  lighting_contactor: "lighting contactor",
  photocell: "exterior photocell",
  lighting_inverter: "emergency lighting inverter",
  junction_box: "junction box",
  pull_box: "pull box",
  wireway_lf: "wireway (LF)",
  disconnect: "disconnect / safety switch",
  motor_rated_switch: "motor rated switch / manual starter",
  breaker: "circuit breaker",
  equipment_connection: "equipment connection",
  control_device: "relay, pushbutton, E-stop, control interface",
  motor_starter: "motor starter / VFD",
  generator: "generator",
  ats: "automatic transfer switch",
  surge_protector: "surge protective device",
  meter: "meter / meter socket",
  data_outlet: "wall data/telephone outlet",
  data_outlet_ceiling: "ceiling data outlet / wireless access point",
  data_floor: "floor data outlet",
  conduit_sleeve: "conduit sleeve",
  comm_rack: "communications rack",
  cable_tray_lf: "cable tray (LF)",
  access_control_device: "card reader, door contact, REX, strike",
  access_control_panel: "access control panel",
  camera: "security camera",
  intercom_device: "intercom, clock, paging speaker, bell",
  fa_device: "fire alarm device",
  fa_device_heavy: "duct smoke or beam detector",
  fa_panel: "fire alarm panel / NAC / annunciator",
  av_device: "AV equipment item",
  av_box: "AV floor/wall box or plate",
  av_rack: "AV rack",
  av_speaker: "loudspeaker, display, projector or screen",
  theatrical_fixture: "theatrical lighting fixture",
  theatrical_device: "theatrical outlet box / DMX box",
  theatrical_control: "theatrical control station",
  theatrical_rack: "dimmer/relay rack",
  rigging_item: "rigging, curtain, track, batten, hoist",
  trenching_lf: "trenching (LF)",
  concrete_pad: "concrete pad / pole base",
  handhole: "handhole",
  site_light_pole: "site/pole light",
  other: "anything else",
} as const;

export type ItemType = keyof typeof ITEM_TYPES;
export const ITEM_TYPE_KEYS = Object.keys(ITEM_TYPES) as [
  ItemType,
  ...ItemType[],
];

const CAT_BY_PREFIX: [RegExp, ItemCategory][] = [
  [/^(receptacle_|floor_box|switch_(single|3way|4way|keyed))/, "wiring_device"],
  [
    /^(switch_dimmer|occupancy_|daylight_|lighting_(control|relay|contactor|inverter)|photocell)/,
    "lighting_control",
  ],
  [
    /^(disconnect|breaker|generator|ats|surge_|meter|motor_rated|motor_starter)/,
    "gear",
  ],
  [/^(equipment_connection|control_device)/, "equipment_connection"],
  [
    /^(junction_box|pull_box|wireway|conduit_sleeve|cable_tray|trenching|handhole|concrete_pad)/,
    "raceway_wire",
  ],
  [/^(data_|comm_)/, "communications"],
  [/^(access_control|camera|intercom)/, "security"],
  [/^fa_/, "fire_alarm"],
  [/^av_/, "av"],
  [/^theatrical_/, "theatrical"],
  [/^rigging_/, "rigging"],
  [/^site_light_pole/, "lighting_fixture"],
];

/** Category of a glossary type; demolition/relocate types need the reader's category. */
export function categoryOfItemType(
  t: string | null | undefined,
): ItemCategory | null {
  if (!t) return null;
  for (const [re, c] of CAT_BY_PREFIX) if (re.test(t)) return c;
  return null;
}

/**
 * Price Book install family for a glossary type. Only types whose key is a
 * real Book family; removals/relocations use the action resolver instead.
 */
const DIRECT_FAMILY = new Set<string>([
  "receptacle_duplex",
  "receptacle_gfci",
  "receptacle_wp_gfci",
  "receptacle_quad",
  "receptacle_simplex",
  "receptacle_usb",
  "floor_box",
  "switch_single_pole",
  "switch_3way",
  "switch_4way",
  "switch_dimmer",
  "switch_keyed",
  "occupancy_sensor_ceiling",
  "occupancy_sensor_wall",
  "daylight_sensor",
  "photocell",
  "lighting_control_station",
  "lighting_contactor",
  "lighting_relay_panel",
  "data_outlet",
  "data_outlet_ceiling",
  "data_floor",
  "camera",
  "access_control_device",
  "intercom_device",
  "fa_device",
  "fa_device_heavy",
  "fa_panel",
  "av_speaker",
  "av_rack",
  "junction_box",
  "disconnect",
  "breaker",
  "ats",
  "generator",
  "surge_protector",
  "meter",
  "equipment_connection",
]);

export function familyOfItemType(t: string | null | undefined): string | null {
  return t && DIRECT_FAMILY.has(t) ? t : null;
}

export function systemOfItemType(
  t: string | null | undefined,
):
  | "electrical"
  | "fire_alarm"
  | "communications"
  | "security"
  | "av"
  | "theatrical"
  | "rigging"
  | null {
  const c = categoryOfItemType(t);
  if (!c) return null;
  if (
    [
      "fire_alarm",
      "communications",
      "security",
      "av",
      "theatrical",
      "rigging",
    ].includes(c)
  )
    return c as "fire_alarm";
  return "electrical";
}
