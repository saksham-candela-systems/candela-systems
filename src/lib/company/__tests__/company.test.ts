// @vitest-environment node
import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import defaultsRaw from "@/lib/company/data/defaults.json?raw";
import learningsRaw from "@/lib/company/data/learnings.json?raw";
import suppliersRaw from "@/lib/company/data/suppliers.json?raw";
import { applyDefaults, diffDefaults } from "../applyDefaults";
import {
  DEFAULTS_SHA256,
  LEARNINGS_SHA256,
  parseLearnings,
  parseSource,
  SUPPLIERS_SHA256,
} from "../learnings";
import { INITIAL_PRACTICES } from "../practices";
import {
  SETTING_BY_LEGACY,
  SETTINGS_MAP,
  validateDefaultValues,
  valuesFromLegacyDefaults,
} from "../settingsMap";
import { parseSuppliers, planSupplierImport } from "../suppliers";
import { defaultEstimating } from "@/lib/estimating/config";

const sha = (s: string) => createHash("sha256").update(s, "utf8").digest("hex");

describe("source files", () => {
  it("match their pinned SHA-256", () => {
    expect(sha(learningsRaw)).toBe(LEARNINGS_SHA256);
    expect(sha(suppliersRaw)).toBe(SUPPLIERS_SHA256);
    expect(sha(defaultsRaw)).toBe(DEFAULTS_SHA256);
  });
});

describe("learnings", () => {
  const p = parseLearnings(learningsRaw);
  const raw = JSON.parse(learningsRaw) as {
    items: Record<string, unknown>[];
  };
  it("has 25 items, 5 sections, 3 calls", () => {
    expect(p.items).toHaveLength(25);
    expect(p.sections).toHaveLength(5);
    expect(p.calls).toEqual(["Nov 24 2026", "Dec 2 2026", "Dec 8 2026"]);
  });
  it("round-trips every quote and text field exactly", () => {
    p.items.forEach((it, i) => {
      const r = raw.items[i];
      expect(it.quote).toBe(r.quote);
      expect(it.title).toBe(r.title);
      expect(it.learned).toBe(r.learned);
      expect(it.used).toBe(r.used);
      expect(it.source).toBe(r.source);
      expect(JSON.parse(it.raw)).toEqual(r);
      expect(it.callDate).toMatch(/^(Nov 24|Dec 2|Dec 8) 2026$/);
      expect(it.timecode).toMatch(/^\d{1,2}(:\d{2}){1,2}$/);
    });
  });
  it("parses call date and timecode", () => {
    expect(parseSource("Candela, Nov 24 call, 1:18:42", p.calls)).toEqual({
      callDate: "Nov 24 2026",
      timecode: "1:18:42",
    });
  });
  it("has an initial practice for every item", () => {
    for (const it of p.items) expect(INITIAL_PRACTICES[it.id]).toBeTruthy();
    expect(INITIAL_PRACTICES["actual-hours"].status).toBe("not_implemented");
    expect(INITIAL_PRACTICES.addenda.explanation).toMatch(
      /title alone is unsafe/,
    );
  });
  it("every settings key is mapped", () => {
    for (const it of p.items)
      for (const k of it.settings) expect(SETTING_BY_LEGACY.has(k)).toBe(true);
  });
});

describe("settings map", () => {
  const { values, unmapped } = valuesFromLegacyDefaults(defaultsRaw);
  it("maps every legacy default key once, decimals stored once", () => {
    expect(unmapped).toEqual([]);
    expect(values["policy.overhead.rate"]).toBe(0.2848);
    expect(values["policy.bond.rate"]).toBe(0.0365);
    expect(values["policy.pm.base"]).toBe("labor");
    expect(values["policy.wage.value"]).toBe(111.63);
    expect(values["rules.temp_power.minHours"]).toBe(35);
    expect(values["reference.assemblies.feederPlaceholderFt"]).toBe(75);
    expect(new Set(SETTINGS_MAP.map((d) => d.path)).size).toBe(
      SETTINGS_MAP.length,
    );
  });
  it("agrees with the app's current code values", () => {
    for (const d of SETTINGS_MAP)
      if (d.path !== "reference.renovation_factor_auto")
        expect([d.legacyKey, values[d.path]]).toEqual([
          d.legacyKey,
          d.codeValue(),
        ]);
  });
  it("validates edits", () => {
    expect(() => validateDefaultValues({ "policy.profit.rate": 2 })).toThrow();
    expect(() => validateDefaultValues({ nope: 1 })).toThrow();
  });
  it("apply keeps wage/bond unconfirmed and rules disabled", () => {
    const cfg = defaultEstimating();
    const { config } = applyDefaults(cfg, values, [
      "policy.wage.value",
      "policy.bond.rate",
      "rules.temp_power.minHours",
    ]);
    expect(config.policy?.wage.confirmed).toBe(false);
    expect(config.policy?.bond.required).toBe(null);
    expect(config.rules.find((r) => r.id === "temp_power")?.state).toBe(
      "disabled",
    );
    expect(() =>
      applyDefaults(cfg, values, ["reference.lightingBudget.track"]),
    ).toThrow();
    expect(diffDefaults(config, values).length).toBeGreaterThan(5);
  });
});

describe("supplier source", () => {
  const s = parseSuppliers(suppliersRaw);
  it("has 5 distinct suppliers and 7 preferences; RKL once", () => {
    expect(s.suppliers.map((x) => x.name)).toEqual([
      "Quality Lighting",
      "Aura",
      "JCI",
      "RKL",
      "Edward Simon & Company",
    ]);
    expect(s.preferences).toHaveLength(7);
    expect(s.suppliers.find((x) => x.name === "RKL")?.packageTypes).toEqual([
      "av",
      "theatrical",
      "rigging",
    ]);
    expect(s.emptyPackages).toEqual(["generator"]);
    expect(
      s.preferences.find((p) => p.packageType === "av" && p.rank === 2)?.name,
    ).toBe("Edward Simon & Company");
    for (const x of s.suppliers) {
      expect(x.email).toBeNull();
      expect(x.phone).toBeNull();
      expect(x.contact).toBeNull();
    }
  });
  it("plans link / conflict without overwriting user records", () => {
    const plan = planSupplierImport(
      s,
      [
        {
          id: 1,
          name: "Aura",
          normalizedName: "aura",
          origin: "user",
          externalId: null,
        },
      ],
      [
        {
          id: 9,
          supplierId: 1,
          packageType: "gear",
          rank: 3,
          note: "mine",
          userEdited: true,
          externalId: null,
        },
      ],
    );
    expect(plan.counts.created).toBe(4);
    expect(plan.counts.linked).toBe(1);
    expect(plan.conflicts).toHaveLength(1);
    expect(plan.counts.preferences.created).toBe(6);
  });
});
