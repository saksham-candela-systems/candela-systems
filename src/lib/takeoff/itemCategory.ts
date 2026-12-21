/**
 * Explicit item category of a takeoff line (pure). Rate resolution uses this,
 * never "has a definition", "has a tag" or "is on an electrical sheet".
 *
 * Evidence order: the source's own category (fixture schedule → fixture;
 * legend category field; one-line/schedule gear) → the definition text →
 * the trade. Unknown stays "unknown" (rate then stays missing).
 */

export type ItemCategory =
  | "lighting_fixture"
  | "wiring_device"
  | "lighting_control"
  | "gear"
  | "equipment_connection"
  | "fire_alarm"
  | "communications"
  | "security"
  | "av"
  | "theatrical"
  | "rigging"
  | "raceway_wire"
  | "unknown";

const RULES: [ItemCategory, RegExp][] = [
  [
    "fire_alarm",
    /\bFIRE ALARM\b|\bSMOKE DETECTOR\b|\bHEAT DETECTOR\b|\bHORN|\bSTROBE\b|\bPULL STATION\b|\bFACP\b|\bNAC\b|\bDUCT DETECTOR\b|\bANNUNCIATOR\b|\bMONITOR MODULE\b|\bCONTROL MODULE\b/,
  ],
  [
    "security",
    /\bCARD READER\b|\bDOOR CONTACT\b|\bCAMERA\b|\bREX\b|\bREQUEST TO EXIT\b|\bDOOR STRIKE\b|\bACCESS CONTROL\b|\bINTRUSION\b|\bMOTION DETECTOR\b|\bPIR\b|\bINTERCOM\b/,
  ],
  [
    "communications",
    /\bDATA\b|\bCAT ?6\b|\bTEL(EPHONE)?\b|\bWIRELESS ACCESS POINT\b|\bWAP\b|\bFIBER\b|\bIDF\b|\bMDF\b/,
  ],
  [
    "av",
    /\bPROJECTOR\b|\bSPEAKER\b|\bDISPLAY\b|\bTELEVISION\b|\bAUDIO\b|\bVIDEO\b|\bMICROPHONE\b|\bHDMI\b/,
  ],
  [
    "lighting_control",
    /\bOCCUPANCY\b|\bVACANCY\b|\bDAYLIGHT\b|\bPHOTO ?(CELL|SENSOR)\b|\bDIMMER\b|\bLIGHTING CONTROL\b|\bKEYPAD\b|\bCONTACTOR\b|\bRELAY PANEL\b/,
  ],
  [
    "wiring_device",
    /\bRECEPTACLE\b|\bOUTLET\b|\bGFCI\b|\bSWITCH\b(?!BOARD|GEAR)|\bFLOOR BOX\b|\bPOKE[- ]?THROUGH\b|\bUSB\b/,
  ],
  [
    "gear",
    /\bPANEL(BOARD)?\b|\bSWITCHBOARD\b|\bSWITCHGEAR\b|\bTRANSFORMER\b|\bDISCONNECT\b|\bTRANSFER SWITCH\b|\bGENERATOR\b|\bBREAKER\b|\bMETER\b|\bSURGE\b/,
  ],
  [
    "equipment_connection",
    /\bEQUIPMENT CONNECTION\b|\bMOTOR\b|\bVFD\b|\bSTARTER\b|\bHVAC\b|\bRTU\b|\bPUMP\b|\bFAN\b/,
  ],
  [
    "lighting_fixture",
    /\bLUMINAIRE\b|\bFIXTURE\b|\bTROFFER\b|\bDOWNLIGHT\b|\bSCONCE\b|\bEXIT SIGN\b|\bEMERGENCY (LIGHT|LIGHTING UNIT|BATTERY UNIT)\b|\bHIGH ?BAY\b|\bSTRIP\b.*\bLED\b|\bLED\b.*\b(STRIP|LINEAR|PENDANT|TRACK)\b|\bPENDANT\b|\bTRACK (LIGHT|HEAD)/,
  ],
  [
    "raceway_wire",
    /\bCONDUIT\b|\bRACEWAY\b|\bWIRE\b|\bCONDUCTOR\b|\bCABLE TRAY\b/,
  ],
];

/** From description / definition text only. */
export function categoryFromText(text: string): ItemCategory {
  const t = text.toUpperCase();
  return RULES.find(([, re]) => re.test(t))?.[0] ?? "unknown";
}

/** Legend/AI category field (free text) → category, when it is explicit. */
export function categoryFromField(
  field: string | null | undefined,
): ItemCategory | null {
  const f = (field ?? "").toLowerCase();
  if (!f) return null;
  if (/luminaire|lighting fixture|fixture|light/.test(f) && !/control/.test(f))
    return "lighting_fixture";
  if (/control/.test(f) && /light/.test(f)) return "lighting_control";
  if (/receptacle|device|switch|outlet/.test(f)) return "wiring_device";
  if (/fire/.test(f)) return "fire_alarm";
  if (/data|comm|tele/.test(f)) return "communications";
  if (/secur|access/.test(f)) return "security";
  if (/audio|video|\bav\b/.test(f)) return "av";
  if (/panel|gear|distribution|power equip/.test(f)) return "gear";
  return null;
}

/** Trade decides only for trades that are categories themselves. */
export function categoryOf(input: {
  trade: string;
  description: string;
  definitionText?: string | null;
  sourceCategory?: ItemCategory | null;
  field?: string | null;
}): ItemCategory {
  if (input.sourceCategory) return input.sourceCategory;
  if (input.trade === "theatrical") return "theatrical";
  if (input.trade === "rigging") return "rigging";
  const fromField = categoryFromField(input.field);
  if (fromField) return fromField;
  const fromText = categoryFromText(
    `${input.definitionText ?? ""} ${input.description}`,
  );
  if (fromText !== "unknown") return fromText;
  if (input.trade === "av") return "av";
  return "unknown";
}

/** Category → Price Book system. */
export function systemOfCategory(
  c: ItemCategory,
):
  | "electrical"
  | "fire_alarm"
  | "communications"
  | "security"
  | "av"
  | "theatrical"
  | "rigging" {
  if (
    c === "fire_alarm" ||
    c === "communications" ||
    c === "security" ||
    c === "av" ||
    c === "theatrical" ||
    c === "rigging"
  )
    return c;
  return "electrical";
}
