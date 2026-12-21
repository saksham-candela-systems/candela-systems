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
        qty: nonNegInt.max(100_000).nullable(),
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
  unreadRegions: z.array(str).max(100),
  complete: z.boolean(),
});
export type DeviceVisionResponse = z.infer<typeof deviceVisionSchema>;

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
