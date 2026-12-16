/**
 * Shared rate catalogue:
 *  - the seed import is idempotent and reports the same counts twice;
 *  - a per-100 NEE row ends up as a per-one-unit rate (never divided twice);
 *  - choosing a catalogue rate fills the row, the source string and the crosswalk;
 *  - catalogue units C and M are never flagged unit_mismatch.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import * as schema from "@/server/db/schema";
import {
  buildCatalogueIndex,
  type CatalogueRateRecord,
  matchCatalogueRate,
} from "@/lib/takeoff/catalogueRates";
import {
  dedupe,
  emptySeed,
  parseCatalogueGrid,
  parseCatalogueJson,
  parseSourcesJson,
  parseCrosswalkJson,
} from "@/lib/rateCatalogue/seedParse";
import { FakeDb } from "./fakeDb";

const holder = vi.hoisted(() => ({ db: null as unknown }));
vi.mock("@/lib/db", () => ({ getDb: async () => holder.db }));
vi.mock("@/server/viewer", () => ({
  requireViewer: async () => ({
    authenticated: true,
    name: "Rev Iewer",
    email: "r@example.com",
  }),
}));
vi.mock("drizzle-orm", async (importOriginal) => {
  const actual = await importOriginal<typeof import("drizzle-orm")>();
  const stubs = await import("./fakeSql");
  return { ...actual, ...stubs, sql: () => 0 };
});

const { applySeed } = await import("@/server/rateCatalogue/applySeed");
const { chooseCatalogueRate } = await import("@/services/db/takeoffService");

let db: FakeDb;
beforeEach(() => {
  db = new FakeDb({
    projects: schema.projects,
    takeoffRuns: schema.takeoffRuns,
    takeoffRows: schema.takeoffRows,
    takeoffCorrections: schema.takeoffCorrections,
    rateSources: schema.rateSources,
    rateCatalogue: schema.rateCatalogue,
    rateCrosswalk: schema.rateCrosswalk,
  });
  holder.db = db;
});

function seed() {
  const s = emptySeed();
  parseSourcesJson(
    [
      {
        code: "NEE27",
        title: "NEE 2027",
        edition_year: 2027,
        rate_type: "preview",
      },
      {
        code: "SAMPLE",
        title: "Sample book",
        edition_year: 2020,
        rate_type: "sample",
      },
    ],
    s,
  );
  parseCatalogueJson(
    [
      {
        item_code: "NEE27-00001",
        source_code: "NEE27",
        section: "Conduit",
        description: "EMT conduit 3/4",
        unit: "LF",
        original_unit: "C",
        units_in_basis: 100,
        material_rate: 1.25,
        labor_hours: 0.05,
        edition_year: 2027,
        rate_type: "preview",
        page_ref: "18",
        source_file: "nee27.pdf",
      },
      {
        item_code: "SAMPLE-00002",
        source_code: "SAMPLE",
        description: "Duplex receptacle 20A",
        unit: "EA",
        material_rate: "$1,234.50",
        labor_hours: 0.4,
      },
      { item_code: "", description: "" },
      { item_code: "X-1", source_code: "NOPE", description: "Orphan" },
    ],
    s,
  );
  parseCrosswalkJson(
    [
      {
        item_code: "NEE27-00001",
        sample_description: "3/4 EMT",
        match_class: "close",
      },
    ],
    s,
  );
  dedupe(s);
  return s;
}

describe("rate catalogue import", () => {
  it("is idempotent and reports the same counts on a second run", async () => {
    const first = await applySeed(seed());
    expect(first).toMatchObject({
      rowsRead: 4,
      inserted: 2,
      updated: 0,
      skipped: 2,
      sources: { inserted: 2 },
      crosswalk: { inserted: 1 },
    });
    expect(first.skippedReasons).toMatchObject({
      "blank row": 1,
      'unknown source "NOPE"': 1,
    });
    const snapshot = JSON.stringify(db.all(schema.rateCatalogue));

    const second = await applySeed(seed());
    expect(second).toMatchObject({
      rowsRead: 4,
      inserted: 0,
      updated: 0,
      unchanged: 2,
      skipped: 2,
      sources: { inserted: 0, updated: 0, unchanged: 2 },
      crosswalk: { inserted: 0, unchanged: 1 },
    });
    expect(JSON.stringify(db.all(schema.rateCatalogue))).toBe(snapshot);
    expect(db.all(schema.rateCrosswalk)).toHaveLength(1);
    const sample = db
      .all(schema.rateCatalogue)
      .find((r) => r.itemCode === "SAMPLE-00002");
    expect(sample?.materialRate).toBe(1234.5);
  });

  it("turns a per-100 NEE row into a per-one-unit rate", () => {
    const header = [
      "Item ID",
      "Section",
      "Item name",
      "Unit",
      "Material $/unit",
      "Install hours/unit",
      "Original unit",
      "Units in original basis",
      "Material $ (original basis)",
      "Install hours (original basis)",
      "Edition",
      "Rate type",
      "Source ID",
      "Page",
    ].map((v) => ({ v }));
    const cells = (vals: unknown[]) =>
      vals.map((v) => (v === undefined ? { f: "I2/H2" } : { v }));
    const out = emptySeed();
    parseCatalogueGrid(
      [
        [{ v: "Rate catalogue" }],
        header,
        // Per-unit cells are formulas with no cached value → total ÷ basis.
        cells([
          "NEE27-00010",
          "Conduit",
          "EMT 1/2",
          "LF",
          undefined,
          undefined,
          "C",
          100,
          250,
          4,
          2027,
          "preview",
          "NEE27",
          18,
        ]),
        // Cached per-unit values are used as-is: never divided again.
        cells([
          "NEE27-00011",
          "Conduit",
          "EMT 3/4",
          "LF",
          "$3.10",
          0.06,
          "C",
          100,
          310,
          6,
          2027,
          "preview",
          "NEE27",
          18,
        ]),
        header,
        [],
      ],
      out,
    );
    expect(out.catalogue).toHaveLength(2);
    expect(out.catalogue[0]).toMatchObject({
      materialRate: 2.5,
      laborHours: 0.04,
    });
    expect(out.catalogue[1]).toMatchObject({
      materialRate: 3.1,
      laborHours: 0.06,
    });
    expect(out.skipped["repeated header row"]).toBe(1);
  });
});

describe("catalogue matching", () => {
  const rec = (
    id: number,
    description: string,
    unit: string,
  ): CatalogueRateRecord => ({
    id,
    itemCode: `NEE27-0000${id}`,
    section: "Wire",
    description,
    unit,
    materialRate: 0.5,
    laborHours: 0.01,
    editionYear: 2027,
    rateType: "preview",
    sourceCode: "NEE27",
    sourceTitle: "NEE 2027",
    pageRef: "18",
  });

  it("never flags catalogue C or M units as unit_mismatch", () => {
    const idx = buildCatalogueIndex([
      rec(1, "THHN copper wire #12", "C"),
      rec(2, "THHN copper wire #12 stranded", "M"),
    ]);
    const m = matchCatalogueRate(
      { tab: "electrical", description: "THHN copper wire #12", unit: "LF" },
      idx,
    );
    expect(m.candidates.length).toBeGreaterThan(0);
    expect(m.candidates.every((c) => c.unitCompatible)).toBe(true);
    expect(m.reasons).not.toContain("unit_mismatch");
    expect(m.status).toBe("ambiguous");
    expect(m.candidates[0].catalogue.editionYear).toBe(2027);
  });
});

describe("chooseCatalogueRate", () => {
  it("fills the row, the source string and the crosswalk", async () => {
    db.seed(schema.projects, [{ id: 7, name: "P" }]);
    db.seed(schema.takeoffRuns, [
      {
        id: 3,
        projectId: 7,
        draftId: null,
        rateSource: "catalogue",
        revision: 1,
      },
    ]);
    db.seed(schema.takeoffRows, [
      {
        id: "r1",
        runId: 3,
        description: "EMT conduit 3/4",
        unit: "LF",
        materialRate: null,
        laborHours: null,
        rateStatus: "ambiguous",
        reviewReasons: JSON.stringify(["ambiguous_rate"]),
      },
    ]);
    db.seed(schema.rateSources, [
      {
        id: 1,
        code: "NEE27",
        title: "NEE 2027",
        editionYear: 2027,
        rateType: "preview",
      },
    ]);
    db.seed(schema.rateCatalogue, [
      {
        id: 123,
        itemCode: "NEE27-00123",
        sourceId: 1,
        description: "EMT conduit 3/4",
        unit: "C",
        materialRate: 1.25,
        laborHours: 0.05,
        editionYear: 2027,
        rateType: "preview",
        pageRef: "18",
      },
    ]);

    const res = await chooseCatalogueRate({
      data: { projectId: 7, runId: 3, rowId: "r1", catalogueItemId: 123 },
    });
    const source =
      "NEE27-00123 · NEE 2027 preview · PDF p18 (supplied estimating input)";
    expect(res.rateSource).toBe(source);
    const row = db.one(schema.takeoffRows);
    expect(row).toMatchObject({
      materialRate: 1.25,
      laborHours: 0.05,
      rateSource: source,
      rateStatus: "matched",
      reviewStatus: "edited",
    });
    expect(JSON.parse(row.reviewReasons as string)).toEqual([]);
    expect(db.one(schema.takeoffCorrections)).toMatchObject({
      runId: 3,
      rowId: "r1",
      action: "choose_catalogue_rate",
    });
    expect(db.one(schema.rateCrosswalk)).toMatchObject({
      projectId: 7,
      takeoffRowId: "r1",
      catalogueItemId: 123,
      sampleDescription: "EMT conduit 3/4",
    });
  });
});

describe("catalogue rates reach the costing sheet", () => {
  it("carries a chosen catalogue rate, but not an unchosen candidate", async () => {
    const { transferableRates } = await import("@/lib/takeoff/sheetAdapter");
    const base = {
      rateStatus: "matched",
      materialRate: 1.25,
      laborHours: 0.05,
      rateSource:
        "NEE27-00123 · NEE 2027 preview · PDF p18 (supplied estimating input)",
      catalogueMatch: null,
    } as unknown as schema.TakeoffRow;
    expect(transferableRates(base)).toMatchObject({
      materialCost: 1.25,
      laborHours: 0.05,
    });
    expect(
      transferableRates({
        ...base,
        rateStatus: "ambiguous",
        materialRate: null,
        laborHours: null,
        rateSource: null,
      }),
    ).toMatchObject({ materialCost: null, laborHours: null });
  });
});

describe("duplicate catalogue items", () => {
  it("keeps only the latest edition of the same item", () => {
    const s = emptySeed();
    parseCatalogueJson(
      [
        {
          item_code: "NEE17-1",
          source_code: "NEE17",
          description: 'Flip fitter  cap | 1"',
          unit: "EA",
          material_rate: 10.5,
          edition_year: 2017,
        },
        {
          item_code: "NEE27-1",
          source_code: "NEE27",
          description: 'Flip fitter cap | 1"',
          unit: "EA",
          material_rate: 16.6,
          edition_year: 2027,
        },
        {
          item_code: "NEE26-1",
          source_code: "NEE26",
          description: 'flip fitter cap | 1"',
          unit: "ea",
          material_rate: 15.6,
          edition_year: 2026,
        },
        {
          item_code: "NEE27-2",
          source_code: "NEE27",
          description: 'Flip fitter cap | 1"',
          unit: "LF",
          material_rate: 1,
          edition_year: 2027,
        },
      ],
      s,
    );
    dedupe(s);
    expect(s.catalogue.map((r) => r.itemCode)).toEqual(["NEE27-1", "NEE27-2"]);
    expect(s.skipped["older edition of the same item"]).toBe(2);
  });
});
