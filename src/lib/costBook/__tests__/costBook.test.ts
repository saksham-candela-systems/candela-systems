// @vitest-environment node
import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import csv from "../data/lumen-historical-v1.csv?raw";
import { countBy, validateLumen } from "../lumen";
import { LUMEN_SET, parseCostBookCsv, parseCsv, wireKcmil } from "../parse";
import {
  actionFamilyFor,
  type CompanyRate,
  type CostBookEntry,
  extend,
  familyFor,
  resolveRate,
  sizeFor,
} from "../resolve";

const parsed = parseCostBookCsv(csv);
const entries: CostBookEntry[] = parsed.entries.map((e, i) => ({
  ...e,
  id: i + 1,
  setCode: LUMEN_SET.code,
}));
const byKey = new Map(entries.map((e) => [e.key, e]));

describe("G. Lumen starter book import", () => {
  it("bundled bytes match the supplied source SHA-256", () => {
    expect(createHash("sha256").update(csv).digest("hex")).toBe(
      LUMEN_SET.sourceSha256,
    );
  });

  it("parses all 156 unique keys with exact trade and unit counts", () => {
    const v = validateLumen(parsed);
    expect(v.problems).toEqual([]);
    expect(entries).toHaveLength(156);
    expect(new Set(entries.map((e) => e.key)).size).toBe(156);
    expect(countBy(entries, (e) => e.trade)).toEqual({
      Electrical: 145,
      AV: 5,
      "Theatrical Lighting": 5,
      Rigging: 1,
    });
    expect(countBy(entries, (e) => e.unit)).toEqual({ EA: 101, LF: 49, LS: 6 });
  });

  it("every parsed row reproduces its source cells exactly", () => {
    const grid = parseCsv(csv);
    expect(grid).toHaveLength(157);
    for (const e of entries) {
      const cells = grid.find((r) => r.line === e.sourceRow)?.cells;
      expect(Object.values(e.raw)).toEqual(cells);
    }
  });

  it("keeps quoted descriptions, verbatim source/notes, package and budget", () => {
    expect(byKey.get("conduit_emt@0.75")?.description).toBe('3/4"C');
    expect(byKey.get("conduit_emt@0.75")?.notes).toBe(
      "company price equals a 2017 book price - verify with supplier",
    );
    expect(byKey.get("access_control_device")?.description).toBe(
      "Access control device (reader, contact, REX, strike) with stub",
    );
    expect(byKey.get("temp_power")?.source).toBe(
      "company: NFA $1600+26h (raised to a 35-h week in review) / SHS $5000+120h",
    );
    const fa = byKey.get("fa_device");
    expect(fa).toMatchObject({
      package: "fire_alarm",
      budgetEquipment: 950,
      material: 20,
      laborHours: 1,
      csi: "283100",
      system: "fire_alarm",
    });
    expect(fa?.source).toBe(
      "company labor; budget = SHS JCI quote $355000 / ~376 devices",
    );
  });

  it("explicit zero stays zero; blank stays null", () => {
    expect(byKey.get("fa_panel")?.budgetEquipment).toBe(0);
    expect(byKey.get("theatrical_device")?.budgetEquipment).toBe(0);
    expect(byKey.get("light_fixture")?.budgetEquipment).toBeNull();
    expect(byKey.get("demo_light_fixture")?.package).toBeNull();
    expect(byKey.get("demo_light_fixture")?.notes).toBeNull();
  });

  it("normalises LF to FT while keeping the original unit", () => {
    const w = byKey.get("wire_cu@12");
    expect(w?.unit).toBe("LF");
    expect(w?.unitNormalized).toBe("FT");
  });

  it("size metadata: wire ordering by area, conduit inches, amps, kVA", () => {
    const order = [
      "14",
      "12",
      "10",
      "8",
      "6",
      "4",
      "3",
      "2",
      "1",
      "1/0",
      "2/0",
      "3/0",
      "4/0",
      "250",
      "300",
      "350",
      "400",
      "500",
      "600",
      "750",
    ].map((s) => wireKcmil(s) as number);
    for (let i = 1; i < order.length; i++)
      expect(order[i]).toBeGreaterThan(order[i - 1]);
    expect(byKey.get("conduit_emt@0.75")?.size).toMatchObject({
      kind: "conduit",
      order: 0.75,
    });
    expect(byKey.get("panelboard@225")?.size).toMatchObject({
      kind: "amps",
      order: 225,
    });
    expect(byKey.get("transformer@150")?.size).toMatchObject({
      kind: "kva",
      order: 150,
    });
    expect(byKey.get("equipment_connection")?.size).toMatchObject({
      kind: "amps",
      order: 30,
    });
  });

  it("rejects a malformed amount instead of guessing", () => {
    const bad = parseCostBookCsv(
      "key,trade,csi,description,unit,material,labor_hours,package,budget_equipment,source,notes\nx,Electrical,1,X,EA,abc,1,,,,\n",
    );
    expect(bad.entries).toHaveLength(0);
    expect(bad.errors[0].message).toMatch(/material "abc" is not a number/);
  });

  it("explicit header mapping supports reordered columns", () => {
    const r = parseCostBookCsv(
      "Description,Key,Unit,Trade,CSI,Material,Labor Hours,Package,Budget Equipment,Source,Notes\nThing,thing,EA,Electrical,260500,2,0.5,,,me,\n",
    );
    expect(r.entries[0]).toMatchObject({
      key: "thing",
      material: 2,
      laborHours: 0.5,
    });
  });
});

const req = (p: Partial<Parameters<typeof resolveRate>[0]>) => ({
  unit: "EA",
  system: "electrical" as const,
  action: "install" as const,
  description: "",
  asOf: "2026-12-17",
  ...p,
});

describe("H. rate resolution and extension", () => {
  it("demo_light_fixture: qty 4 at $100/h → $4 material, 1.8 h, $180 labour", () => {
    const fam = actionFamilyFor({
      action: "remove",
      system: "electrical",
      installFamily: familyFor({
        description: "LED troffer",
        unit: "EA",
        isLightingFixture: true,
      }),
      isLightingFixture: true,
      unit: "EA",
    });
    expect(fam).toBe("demo_light_fixture");
    const r = resolveRate(
      req({ action: "remove", family: fam, description: "Remove fixture" }),
      entries,
    );
    expect(r.status).toBe("matched");
    expect(r.entry?.key).toBe("demo_light_fixture");
    expect(r.material).toBe(1);
    expect(r.laborHours).toBe(0.45);
    expect(extend(4, r, 100)).toEqual({ material: 4, hours: 1.8, labor: 180 });
    expect(r.ref).toBe("lumen-historical-v1:demo_light_fixture");
  });

  it("company override applies only in its compatible context and is traceable", () => {
    const seed = byKey.get("demo_light_fixture") as CostBookEntry;
    const co: CompanyRate = {
      id: 1,
      rateKey: "co:demo_light_fixture",
      version: 2,
      seedKey: seed.key,
      setCode: seed.setCode,
      description: seed.description,
      unitNormalized: "EA",
      system: "electrical",
      action: "remove",
      family: seed.family,
      size: null,
      material: 0,
      laborHours: 0.5,
      author: "Estimator A",
      effectiveDate: "2026-12-01",
      reason: "Our crews",
      supersededAt: null,
      projectId: null,
    };
    const r = resolveRate(
      req({ action: "remove", family: "demo_light_fixture" }),
      entries,
      [co],
    );
    expect(r.override?.rateKey).toBe("co:demo_light_fixture");
    expect(r.material).toBe(0); // explicit zero preserved
    expect(r.laborHours).toBe(0.5);
    expect(r.ref).toBe(
      "lumen-historical-v1:demo_light_fixture+co:demo_light_fixture@v2",
    );
    // Not yet effective → seed applies.
    const early = resolveRate(
      req({
        action: "remove",
        family: "demo_light_fixture",
        asOf: "2026-11-01",
      }),
      entries,
      [co],
    );
    expect(early.override).toBeNull();
    // Scoped to another project → seed applies.
    const other = resolveRate(
      req({ action: "remove", family: "demo_light_fixture", projectId: 5 }),
      entries,
      [{ ...co, projectId: 9 }],
    );
    expect(other.override).toBeNull();
    // Original seed row untouched.
    expect(seed.material).toBe(1);
  });
});

describe("I. missing, sizes and packages", () => {
  it("larger-than-largest size is missing, never clamped", () => {
    const r = resolveRate(
      req({
        family: "panelboard",
        size: { label: "5000", kind: "amps", order: 5000 },
      }),
      entries,
    );
    expect(r.status).toBe("missing");
    expect(r.reasons.join(" ")).toMatch(/not clamped/);
    const t = resolveRate(
      req({
        family: "transformer",
        size: { label: "1500", kind: "kva", order: 1500 },
      }),
      entries,
    );
    expect(t.status).toBe("missing");
  });

  it("bracket families take the bracket at or above; discrete sizes must be exact", () => {
    const p = resolveRate(
      req({ family: "panelboard", size: sizeFor("panelboard", "PANEL 200A") }),
      entries,
    );
    expect(p.entry?.key).toBe("panelboard@225");
    const c = resolveRate(
      req({
        unit: "FT",
        family: "conduit_emt",
        size: { label: "0.6", kind: "conduit", order: 0.6 },
      }),
      entries,
    );
    expect(c.status).toBe("missing");
    const w = resolveRate(
      req({
        unit: "LF",
        family: "wire_cu",
        size: sizeFor("wire_cu", "#1/0 AWG"),
      }),
      entries,
    );
    expect(w.entry?.key).toBe("wire_cu@1/0");
  });

  it("sized family without a read size stays missing", () => {
    expect(resolveRate(req({ family: "disconnect" }), entries).status).toBe(
      "missing",
    );
  });

  it("unit/system/action incompatibility is missing", () => {
    expect(
      resolveRate(req({ unit: "FT", family: "receptacle_duplex" }), entries)
        .status,
    ).toBe("missing");
    expect(
      resolveRate(req({ system: "av", family: "receptacle_duplex" }), entries)
        .status,
    ).toBe("missing");
    expect(
      resolveRate(req({ action: "allowance", description: "Testing" }), entries)
        .status,
    ).toBe("missing");
  });

  it("package budgets are provisional, awaiting quote, and not material", () => {
    const r = resolveRate(
      req({ system: "fire_alarm", family: "fa_device" }),
      entries,
    );
    expect(r.material).toBe(20);
    expect(r.budgetEquipment).toBe(950);
    expect(r.awaitingQuote).toBe(true);
    expect(r.reasons.join(" ")).toMatch(
      /provisional, not an accepted vendor price/,
    );
  });

  it("blank rate stays null through extension", () => {
    expect(extend(3, { material: null, laborHours: 1 }, 100)).toEqual({
      material: null,
      hours: 3,
      labor: 300,
    });
    expect(extend(null, { material: 1, laborHours: 1 }, 100)).toEqual({
      material: null,
      hours: null,
      labor: null,
    });
  });

  it("'other' placeholder is never matched by description", () => {
    expect(
      resolveRate(req({ description: "Other unclassified item" }), entries)
        .entry?.key,
    ).not.toBe("other");
  });
});
