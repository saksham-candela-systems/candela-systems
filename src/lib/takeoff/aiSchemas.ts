/**
 * Strict contracts for every model response in the takeoff pipeline.
 * A reply that does not parse is a FAILURE of that unit of work — it is
 * retried a bounded number of times and otherwise recorded as failed. It is
 * never patched up with defaults that would look like real data.
 */
import { z } from "zod";
import { ITEM_TYPE_KEYS } from "./itemTypes";

const str = z.string().trim().max(2000);
const nstr = str.nullable();
const discipline = z.enum(["electrical", "fire_alarm", "communications"]);
const condition = z.enum(["new", "existing", "relocated", "demolish"]);

export const indexPageSchema = z.object({
  pageNumber: z.number().int().positive(),
  sheetLabel: nstr,
  title: nstr,
  discipline: z
    .enum([
      "electrical",
      "fire_alarm",
      "communications",
      "architectural",
      "mechanical",
      "plumbing",
      "general",
      "other",
    ])
    .nullable(),
  kind: z.enum([
    "cover",
    "legend",
    "schedule",
    "plan",
    "riser",
    "detail",
    "notes",
    "other",
  ]),
  floor: nstr,
  drawingNumberField: nstr
    .optional()
    .describe(
      'Verbatim text of the title-block DRAWING NO. / SHEET NO. cell only (e.g. "AMS E-101"), never the shared project title.',
    ),
  issueBlockText: nstr
    .optional()
    .describe(
      "Verbatim lines of the revision / issue block, one per line (date + description). Exclude seal, licence, plot and print text.",
    ),
  revision: nstr,
  revisionDate: nstr.describe(
    "Date of the latest entry in the sheet's revision/issue block only. Never a seal or licence expiration date, plot date or print timestamp; null if no issue date is printed.",
  ),
  scaleText: nstr,
  scaleNone: z.boolean(),
  contents: z.array(str).max(60),
  references: z.array(str).max(200),
  readable: z.boolean(),
  note: nstr,
});
export const indexResponseSchema = z.object({
  pages: z.array(indexPageSchema).max(100),
});
export type IndexPage = z.infer<typeof indexPageSchema>;

const nonNegInt = z.number().int().nonnegative();

export const feederObsSchema = z.object({
  from: nstr,
  to: nstr,
  sets: nonNegInt.nullable(),
  conductorsPerSet: nonNegInt.nullable(),
  conductorSize: nstr,
  conductorMaterial: z.enum(["CU", "AL"]).nullable(),
  groundSize: nstr,
  groundsPerSet: nonNegInt.nullable(),
  conduitSize: nstr,
  conduitType: nstr,
  statedLengthFt: z.number().nonnegative().nullable(),
  note: nstr,
});
export type FeederObs = z.infer<typeof feederObsSchema>;

export const legendResponseSchema = z.object({
  symbols: z
    .array(
      z.object({
        tag: str.min(1),
        variant: nstr,
        description: str.min(1),
        discipline,
        category: nstr,
        manufacturer: nstr,
        model: nstr,
        rating: nstr,
        mounting: nstr,
        condition,
        notes: nstr,
        sourceKind: z.enum([
          "legend",
          "fixture_schedule",
          "panel_schedule",
          "riser",
          "note",
          "detail",
        ]),
      }),
    )
    .max(400),
  scopeNotes: z.array(z.object({ text: str, effect: str })).max(100),
  feeders: z.array(feederObsSchema).max(200),
  references: z.array(str).max(200),
});
export type LegendResponse = z.infer<typeof legendResponseSchema>;

const unit = z.number().min(0).max(1);

export const planResponseSchema = z.object({
  counts: z
    .array(
      z.object({
        tag: str.min(1),
        variant: nstr,
        discipline,
        condition,
        region: nstr,
        qty: nonNegInt.max(100_000).nullable(),
        context: z.enum([
          "plan",
          "legend",
          "schedule",
          "enlarged_detail",
          "riser",
          "diagram",
        ]),
        ambiguous: z.boolean(),
        note: nstr,
        box: z.object({ x: unit, y: unit, w: unit, h: unit }).nullable(),
      }),
    )
    .max(2000),
  feeders: z.array(feederObsSchema).max(200),
  unreadRegions: z.array(str).max(100),
  complete: z.boolean(),
});
export type PlanResponse = z.infer<typeof planResponseSchema>;

/** Selected-system device reading (graphic symbols, non-lighting). */
export const deviceVisionSchema = z.object({
  devices: z
    .array(
      z.object({
        system: z.enum([
          "electrical",
          "lighting",
          "fire_alarm",
          "communications",
          "security",
          "av",
          "theatrical",
          "rigging",
        ]),
        category: z
          .enum([
            "wiring_device",
            "lighting_control",
            "gear",
            "equipment_connection",
            "raceway_wire",
            "fire_alarm",
            "communications",
            "security",
            "av",
            "theatrical",
            "rigging",
          ])
          .nullable(),
        itemType: z.enum(ITEM_TYPE_KEYS).nullable().optional(),
        symbol: str.min(1),
        definition: nstr,
        definitionSheet: nstr,
        action: z.enum(["new", "remove", "relocate", "remain"]),
        scope: nstr,
        /** EA: integer count; LF: feet (decimals allowed). */
        qty: z.number().nonnegative().max(1_000_000).nullable(),
        unit: z.enum(["EA", "LF"]),
        /** counted = symbols counted; stated = number written on the sheet; measured = scaled off the drawing. */
        basis: z.enum(["counted", "stated", "measured"]),
        /** Room / area / grid the group was counted in. */
        region: nstr,
        size: nstr,
        poles: nonNegInt.max(4).nullable(),
        furnishedByOthers: z.boolean(),
        confidence: z.enum(["high", "medium", "low"]),
        context: z.enum([
          "plan",
          "legend",
          "schedule",
          "detail",
          "riser",
          "note",
        ]),
        ambiguous: z.boolean(),
        note: nstr,
        box: z.object({ x: unit, y: unit, w: unit, h: unit }).nullable(),
      }),
    )
    .max(2000),
  /** Panels / gear identified on risers, one-lines, schedules or plans. */
  equipment: z
    .array(
      z.object({
        tag: str.min(1),
        kind: z.enum([
          "panelboard",
          "switchboard",
          "transformer",
          "ats",
          "generator",
          "disconnect",
          "dimmer_rack",
          "relay_rack",
        ]),
        amps: z.number().nonnegative().nullable(),
        kva: z.number().nonnegative().nullable(),
        voltage: nstr,
        action: z.enum(["new", "remove", "relocate", "remain"]),
        context: z.enum(["plan", "schedule", "riser", "detail"]),
        scope: nstr,
        note: nstr,
      }),
    )
    .max(300),
  /** Feeders with BOTH endpoints as printed (same contract as the legend stage). */
  feeders: z.array(feederObsSchema).max(300),
  scopeNotes: z.array(str).max(100),
  questions: z.array(str).max(100),
  unreadRegions: z.array(str).max(100),
  complete: z.boolean(),
});
export type DeviceVisionResponse = z.infer<typeof deviceVisionSchema>;

const DEVICE_CATEGORIES = new Set([
  "wiring_device",
  "lighting_control",
  "gear",
  "equipment_connection",
  "raceway_wire",
  "fire_alarm",
  "communications",
  "security",
  "av",
  "theatrical",
  "rigging",
]);
const DEVICE_CONTEXTS: Record<string, string> = {
  plan: "plan",
  legend: "legend",
  schedule: "schedule",
  detail: "detail",
  riser: "riser",
  note: "note",
  diagram: "riser",
  enlarged_detail: "detail",
  title_block: "note",
};

/**
 * Repairs known, unambiguous deviations before validation (observed on
 * theatrical/rigging sheets): the list under "counts" instead of "devices",
 * an item type given as the category ("theatrical_fixture" → itemType +
 * category "theatrical"), "diagram" context. Anything else still fails
 * validation — nothing is guessed.
 */
export function normalizeDeviceReply(raw: unknown): unknown {
  if (!raw || typeof raw !== "object") return raw;
  const r = { ...(raw as Record<string, unknown>) };
  if (!Array.isArray(r.devices) && Array.isArray(r.counts)) {
    const list = r.counts as Record<string, unknown>[];
    if (list.every((d) => d && typeof d === "object" && "system" in d))
      r.devices = list.map((d) => ({ symbol: d.tag, ...d }));
  }
  if (Array.isArray(r.devices))
    r.devices = (r.devices as Record<string, unknown>[]).map((d) => {
      if (!d || typeof d !== "object") return d;
      const out = { ...d };
      const cat = typeof out.category === "string" ? out.category : null;
      if (cat && !DEVICE_CATEGORIES.has(cat)) {
        if (
          (ITEM_TYPE_KEYS as readonly string[]).includes(cat) &&
          out.itemType == null
        )
          out.itemType = cat;
        const fam =
          /^(theatrical|rigging|av|fire_alarm|security|communications)/.exec(
            cat,
          )?.[1];
        out.category = fam && DEVICE_CATEGORIES.has(fam) ? fam : null;
      }
      if (
        typeof out.itemType === "string" &&
        !(ITEM_TYPE_KEYS as readonly string[]).includes(out.itemType)
      )
        out.itemType = null;
      if (typeof out.context === "string" && DEVICE_CONTEXTS[out.context])
        out.context = DEVICE_CONTEXTS[out.context];
      for (const k of ["definition", "definitionSheet", "scope", "note"])
        if (out[k] === undefined) out[k] = null;
      if (out.box === undefined) out.box = null;
      if (out.ambiguous === undefined) out.ambiguous = false;
      // Fields added later: absent means the conservative default, never data.
      if (out.unit === undefined) out.unit = "EA";
      if (typeof out.unit === "string") {
        const u = out.unit.toUpperCase();
        out.unit = u === "FT" || u === "LF" ? "LF" : u === "EA" ? "EA" : u;
      }
      if (out.basis === undefined) out.basis = "counted";
      for (const k of ["region", "size", "poles"])
        if (out[k] === undefined) out[k] = null;
      if (out.furnishedByOthers === undefined) out.furnishedByOthers = false;
      if (out.confidence === undefined) out.confidence = "medium";
      return out;
    });
  for (const k of [
    "unreadRegions",
    "equipment",
    "feeders",
    "scopeNotes",
    "questions",
  ])
    if (r[k] === undefined) r[k] = [];
  if (Array.isArray(r.equipment))
    r.equipment = (r.equipment as Record<string, unknown>[]).map((e) =>
      e && typeof e === "object"
        ? {
            amps: null,
            kva: null,
            voltage: null,
            action: "new",
            scope: null,
            note: null,
            ...e,
          }
        : e,
    );
  if (Array.isArray(r.feeders))
    r.feeders = (r.feeders as Record<string, unknown>[]).map((f) =>
      f && typeof f === "object"
        ? {
            from: null,
            to: null,
            sets: null,
            conductorsPerSet: null,
            conductorSize: null,
            conductorMaterial: null,
            groundSize: null,
            groundsPerSet: null,
            conduitSize: null,
            conduitType: null,
            statedLengthFt: null,
            note: null,
            ...f,
          }
        : f,
    );
  return r;
}

export const deviceVisionReplySchema = z.preprocess(
  normalizeDeviceReply,
  deviceVisionSchema,
);

/**
 * Pulls the JSON object out of a model reply. Accepts a bare object or one
 * wrapped in a ```json fence; anything else is a parse failure.
 */
export function extractJson(text: string): unknown {
  const trimmed = text.trim();
  const fenced = /^```(?:json)?\s*([\s\S]*?)\s*```$/.exec(trimmed);
  const body = fenced ? fenced[1] : trimmed;
  const start = body.indexOf("{");
  const end = body.lastIndexOf("}");
  if (start < 0 || end <= start)
    throw new Error("The reply contained no JSON object.");
  return JSON.parse(body.slice(start, end + 1));
}
