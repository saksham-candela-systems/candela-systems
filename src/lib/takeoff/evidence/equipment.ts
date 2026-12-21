/**
 * Electrical equipment from panel/gear schedules, one-lines and risers
 * (pure). One physical item per building + normalised tag, merged across
 * views with its rating evidence; conflicting ratings stay unresolved.
 * Theatrical relay/dimmer racks are not panelboards; a generator keeps its
 * own identity.
 */

export type EquipmentKind =
  | "panelboard"
  | "switchboard"
  | "transformer"
  | "ats"
  | "generator"
  | "disconnect"
  | "dimmer_rack"
  | "relay_rack";

export type EquipmentObs = {
  building: string | null;
  tag: string;
  kind: EquipmentKind;
  amps: number | null;
  kva: number | null;
  existing: boolean;
  sheet: string;
  text: string;
  /** Work action; absent (text path) = new, or remain when existing. */
  action?: "new" | "remove" | "relocate" | "remain";
  /** "BASE" or an alternate id. */
  viewScope?: string;
};

export type Equipment = {
  key: string;
  building: string | null;
  tag: string;
  kind: EquipmentKind;
  amps: number | null;
  kva: number | null;
  existing: boolean;
  sheets: string[];
  conflict: string | null;
  action: "new" | "remove" | "relocate" | "remain";
  viewScope: string;
};

const KIND_RULES: [EquipmentKind, RegExp][] = [
  ["dimmer_rack", /\bDIMMER RACK\b|\bDR-?\d+\b/],
  ["relay_rack", /\bRELAY (RACK|PANEL|CABINET)\b|\bRP-?\d+\b/],
  ["generator", /\bGENERATOR\b|\bGEN-?\d+\b/],
  ["ats", /\bAUTOMATIC TRANSFER SWITCH\b|\bATS-?\d*\b/],
  ["transformer", /\bTRANSFORMER\b|\bXFMR\b|\bT-?\d+\b.*\bKVA\b/],
  ["switchboard", /\bSWITCHBOARD\b|\bSWBD\b|\bMSB\b|\bMDP\b/],
  ["disconnect", /\bDISCONNECT\b|\bDS-?\d+\b/],
  ["panelboard", /\bPANEL(BOARD)?\b|\b[LDHRP]P-?[A-Z0-9]+\b/],
];

const TAG_RE =
  /\b(GEN-?\d+[A-Z]?|ATS-?\d+[A-Z]?|DR-?\d+|RP-?\d+|MDP|MSB|SWBD-?[A-Z0-9]*|XFMR-?[A-Z0-9]+|T-?\d+[A-Z]?|DS-?\d+|[LDHRP]P-?[A-Z0-9]{1,4}|PANEL\s+[A-Z0-9-]{1,6})\b/;

export function equipmentOn(
  lines: string[],
  ctx: { building: string | null; sheet: string },
): EquipmentObs[] {
  const out: EquipmentObs[] = [];
  for (const raw of lines) {
    const t = raw.toUpperCase().replace(/\s+/g, " ").trim();
    const tagM = TAG_RE.exec(t);
    if (!tagM) continue;
    const kind = KIND_RULES.find(([, re]) => re.test(t))?.[0];
    if (!kind) continue;
    const tag = tagM[1].replace(/^PANEL\s+/, "").replace(/\s+/g, "");
    const amps = /\b(\d{2,4})\s*A(?:MP)?S?\b(?!\s*IC)/.exec(t);
    const kva = /\b(\d+(?:\.\d+)?)\s*KVA\b/.exec(t);
    out.push({
      building: ctx.building,
      tag,
      kind,
      amps: amps ? Number(amps[1]) : null,
      kva: kva ? Number(kva[1]) : null,
      existing: /\(E\)|\bEXISTING\b|\bEXIST\.?\b/.test(t),
      sheet: ctx.sheet,
      text: raw.trim().slice(0, 200),
    });
  }
  return out;
}

const normTag = (t: string) => t.replace(/[-\s]/g, "");

/** Merge observations of one physical item across views (same building + tag). */
export function mergeEquipment(obs: EquipmentObs[]): Equipment[] {
  const by = new Map<string, EquipmentObs[]>();
  for (const o of obs) {
    const action = o.action ?? (o.existing ? "remain" : "new");
    const scope = o.viewScope ?? "BASE";
    // Removing old LP-1 and installing new LP-1 are two items; so are
    // the base-bid and alternate versions.
    const base = `${o.building ?? "?"}|${normTag(o.tag)}`;
    // Existing (text-path) identities keep their key; other actions and
    // alternates are distinct items.
    const k =
      (action === "new" || action === "remain") && scope === "BASE"
        ? base
        : `${base}|${action}|${scope}`;
    by.set(k, [...(by.get(k) ?? []), o]);
  }
  const out: Equipment[] = [];
  for (const [key, list] of by) {
    const kinds = [...new Set(list.map((o) => o.kind))];
    const amps = [
      ...new Set(
        list.map((o) => o.amps).filter((a): a is number => a !== null),
      ),
    ];
    const kvas = [
      ...new Set(list.map((o) => o.kva).filter((a): a is number => a !== null)),
    ];
    const conflict =
      kinds.length > 1
        ? `described as ${kinds.join(" and ")}`
        : amps.length > 1
          ? `ratings disagree (${amps.join(" / ")} A)`
          : kvas.length > 1
            ? `ratings disagree (${kvas.join(" / ")} kVA)`
            : null;
    out.push({
      key,
      building: list[0].building,
      tag: list[0].tag,
      kind: kinds[0],
      amps: amps.length === 1 ? amps[0] : null,
      kva: kvas.length === 1 ? kvas[0] : null,
      existing: list.every((o) => o.existing),
      sheets: [...new Set(list.map((o) => o.sheet))],
      conflict,
      action: list[0].action ?? (list[0].existing ? "remain" : "new"),
      viewScope: list[0].viewScope ?? "BASE",
    });
  }
  return out.sort((a, b) => a.key.localeCompare(b.key));
}
