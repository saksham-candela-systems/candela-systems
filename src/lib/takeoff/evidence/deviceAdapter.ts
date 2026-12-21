/**
 * Adapter from the picture reader's reply (aiSchemas.deviceVisionSchema) to
 * the normalized observation contract shared with the text readers (pure).
 *
 *  - EA quantities must be whole counts; LF keeps its length.
 *  - A length is accepted only when it is written on the sheet ("stated").
 *    A model-"measured" length is not used (it cannot be checked against a
 *    scale and may come from an NTS view) — the quantity stays unknown.
 *  - Unknown is null, never zero.
 *  - Riser / one-line / schedule equipment becomes EquipmentObs so it merges
 *    with text-layer equipment (one physical item per building + tag).
 */
import type { DeviceVisionResponse, FeederObs } from "../aiSchemas";
import type { ItemCategory } from "../itemCategory";
import type { DeviceObservation, PictureEquipment } from "../lighting/types";
import type { EquipmentObs } from "./equipment";
import { feederMergeKey } from "./feeders";

type Reply = DeviceVisionResponse["devices"][number];

export function toDeviceObservation(
  d: Reply,
  categoryOfItemType: (t: string | null | undefined) => ItemCategory | null,
  enlarged = false,
): DeviceObservation {
  const unit = d.unit ?? "EA";
  const notes = [d.note];
  let qty = d.ambiguous ? null : d.qty;
  let basis: DeviceObservation["basis"] = d.basis ?? "counted";
  let ambiguous = d.ambiguous;
  if (qty !== null && unit === "EA" && !Number.isInteger(qty)) {
    notes.push(`non-whole count ${qty} not used`);
    qty = null;
    ambiguous = true;
  }
  if (unit === "LF" && qty !== null && basis !== "stated") {
    notes.push(
      `reader's ${basis} length ${qty} LF not used — only lengths written on the sheet are taken; measure on a scaled view`,
    );
    qty = null;
  }
  if (unit === "LF" && basis === "counted") basis = "stated";
  return {
    system: d.system,
    category:
      d.category ??
      categoryOfItemType(d.itemType) ??
      (d.system === "electrical" || d.system === "lighting"
        ? "unknown"
        : (d.system as ItemCategory)),
    itemType: d.itemType ?? null,
    symbol: d.symbol.trim().toUpperCase(),
    definition: d.definition,
    definitionSheet: d.definitionSheet,
    action: d.action,
    viewScope: d.scope?.trim().toUpperCase() || "BASE",
    qty,
    unit,
    basis,
    region: d.region ?? null,
    size: d.size ?? null,
    poles: d.poles ?? null,
    furnishedByOthers: d.furnishedByOthers ?? false,
    confidence: d.confidence ?? "medium",
    box: d.box,
    ambiguous,
    note: notes.filter(Boolean).join(" · ") || null,
    view: enlarged ? "enlarged" : "plan",
  };
}

/** Picture equipment → the shared EquipmentObs contract (removed gear skipped). */
export function pictureEquipmentObs(
  list: PictureEquipment[] | undefined,
  ctx: { building: string | null; sheet: string },
): EquipmentObs[] {
  // Every action is kept (remove / relocate / remain / new) — each is
  // priced (or reported) per its own action downstream.
  return (list ?? []).map((e) => ({
    building: ctx.building,
    tag: e.tag,
    kind: e.kind,
    amps: e.amps,
    kva: e.kva,
    existing: e.action === "remain",
    action: e.action,
    viewScope: e.scope?.trim().toUpperCase() || "BASE",
    sheet: ctx.sheet,
    text: [
      e.tag,
      e.kind,
      e.amps ? `${e.amps}A` : "",
      e.kva ? `${e.kva}KVA` : "",
      e.voltage ?? "",
      `(${e.context})`,
    ]
      .filter(Boolean)
      .join(" "),
  }));
}

export type PictureFeeder = {
  key: string | null;
  building: string | null;
  sheets: string[];
  obs: FeederObs;
  /** Stated lengths that disagree across views. */
  lengths: number[];
};

/**
 * Feeder runs merged by FULL identity (building, both endpoints, sets,
 * conductors, raceway). Unidentifiable runs (missing an endpoint) are kept
 * separately, never merged into another run.
 */
export function mergePictureFeeders(
  input: { building: string | null; sheet: string; feeders: FeederObs[] }[],
): PictureFeeder[] {
  const out: PictureFeeder[] = [];
  const by = new Map<string, PictureFeeder>();
  for (const pg of input)
    for (const f of pg.feeders) {
      const base = feederMergeKey({ ...f, building: pg.building });
      // Ground, material and raceway type are cost-distinct too.
      const key = base
        ? `${base}|${(f.groundSize ?? "?").toUpperCase()}|${f.conductorMaterial ?? "?"}|${(f.conduitType ?? "?").toUpperCase()}`
        : null;
      const hit = key ? by.get(key) : undefined;
      if (hit) {
        if (!hit.sheets.includes(pg.sheet)) hit.sheets.push(pg.sheet);
        if (
          f.statedLengthFt !== null &&
          !hit.lengths.includes(f.statedLengthFt)
        )
          hit.lengths.push(f.statedLengthFt);
        continue;
      }
      const pf: PictureFeeder = {
        key,
        building: pg.building,
        sheets: [pg.sheet],
        obs: f,
        lengths: f.statedLengthFt === null ? [] : [f.statedLengthFt],
      };
      if (key) by.set(key, pf);
      out.push(pf);
    }
  return out;
}
