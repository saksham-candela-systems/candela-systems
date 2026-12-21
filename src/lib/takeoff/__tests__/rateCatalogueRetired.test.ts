import { createHash } from "node:crypto";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";
import type { BidLine } from "@/lib/takeoff/bid/types";
import { markUnpriced, NO_PRICE_BOOK_NOTE } from "@/lib/takeoff/bid/pricing";
import { isLegacyCatalogueRateSource } from "@/lib/takeoff/legacyRateSource";
import { drawingRowOp, transferableRates } from "@/lib/takeoff/sheetAdapter";
import type { TakeoffRow } from "@/server/db/schema";

const ROOT = join(__dirname, "../../../..");
const SRC = join(ROOT, "src");

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name);
    return statSync(p).isDirectory()
      ? walk(p)
      : /\.(ts|tsx)$/.test(name)
        ? [p]
        : [];
  });
}

describe("Rate Catalogue is retired", () => {
  it("no runtime source references the catalogue tables or index", () => {
    const allowed = new Set([
      "src/server/db/schema.ts",
      "src/lib/takeoff/legacyRateSource.ts",
      "src/lib/takeoff/__tests__/rateCatalogueRetired.test.ts",
      "src/routeTree.gen.ts",
    ]);
    const pattern =
      /rateCatalogue|catalogueIndex|rate_catalogue|rate_crosswalk|rate_sources|rateCrosswalk|rateSources\b|loadCatalogueIndex|matchCatalogueRate|chooseCatalogueRate|applyBestCatalogueRates|searchCatalogueCandidates|lib\/takeoff\/catalogueRates/;
    const offenders = walk(SRC)
      .map((f) => relative(ROOT, f).replaceAll("\\", "/"))
      .filter((f) => !f.startsWith("src/server/db/migrations/"))
      .filter((f) => !allowed.has(f))
      .filter((f) => pattern.test(readFileSync(join(ROOT, f), "utf8")));
    expect(offenders).toEqual([]);
  });

  it("without a Price Book every line stays unpriced with a note", () => {
    const line = {
      id: "l1",
      scope: "new",
      description: "Furnish & Install Duplex Receptacle",
      unit: "EA",
      materialRate: 12,
      laborHours: 0.3,
      rateSource: "invented",
      notes: [],
    } as unknown as BidLine;
    const [out] = markUnpriced([line]);
    expect(out.materialRate).toBeNull();
    expect(out.laborHours).toBeNull();
    expect(out.rateSource).toBeNull();
    expect(out.notes).toContain(NO_PRICE_BOOK_NOTE);
    expect(NO_PRICE_BOOK_NOTE).toMatch(/NO RATE.*select a Price Book/);
  });

  it("a legacy row priced from the catalogue keeps its rates", () => {
    const source =
      "NEE27-00123 · NEE 2027 preview · PDF p18 (supplied estimating input)";
    expect(isLegacyCatalogueRateSource(source)).toBe(true);
    expect(isLegacyCatalogueRateSource("lumen-historical-v1:x")).toBe(false);
    const row = {
      id: "r1",
      runId: 3,
      rowKey: "electrical|R|new",
      tab: "electrical",
      dwg: "E101",
      description: "Duplex receptacle",
      unit: "EA",
      qty: 4,
      materialRate: 9.5,
      laborHours: 0.4,
      rateSource: source,
      rateStatus: "matched",
      rateCandidates: "[]",
      reviewReasons: "[]",
      catalogueMatch: null,
      sheetRowId: null,
      workStatus: "new",
      itemKind: "equipment",
      qtyKind: "observed",
    } as unknown as TakeoffRow;
    const rates = transferableRates(row);
    expect(rates.materialCost).toBe(9.5);
    expect(rates.laborHours).toBe(0.4);
    const op = drawingRowOp(row, [1]);
    const values = (op as { values: Record<string, unknown> }).values;
    expect(values.materialCost).toBe(9.5);
    expect(String(values.notes)).toContain(source);
  });

  it("the Lumen starter Price Book dataset is unchanged", () => {
    const buf = readFileSync(
      join(SRC, "lib/costBook/data/lumen-historical-v1.csv"),
    );
    expect(createHash("sha256").update(buf).digest("hex")).toBe(
      "e1672633515b54d358517645c45f5a2bb2d0b9d52862435e74b89f28fbc2d21d",
    );
    const rows = buf.toString("utf8").trim().split(/\r?\n/).slice(1);
    expect(rows).toHaveLength(156);
  });
});
