import { describe, expect, it } from "vitest";
import {
  canonicalUnit,
  isQuotePlaceholder,
  matchRate,
  type RateRecord,
  unitsCompatible,
} from "../rates";

const rate = (
  id: number,
  description: string,
  unit: string | null,
  materialRate: number | null = 10,
  laborHours: number | null = 0.5,
): RateRecord => ({
  id,
  tab: "electrical",
  description,
  unit,
  materialRate,
  laborHours,
  isPlaceholder: isQuotePlaceholder(description),
  sourceLabel: "Template",
});

describe("rate matching", () => {
  it("normalises unit spellings but never converts between units", () => {
    expect(canonicalUnit("each")).toBe("EA");
    expect(canonicalUnit("ft")).toBe("LF");
    expect(unitsCompatible("EA", "LF")).toBe(false);
    expect(unitsCompatible("LF", "C")).toBe(false);
  });

  it("matches a clear candidate with a compatible unit", () => {
    const m = matchRate(
      { tab: "electrical", description: "Duplex receptacle 20A", unit: "EA" },
      [
        rate(1, "DUPLEX RECEPTACLE 20A", "EA"),
        rate(2, "GFI RECEPTACLE WEATHERPROOF", "EA"),
      ],
    );
    expect(m.status).toBe("matched");
    expect(m.chosen?.rateId).toBe(1);
  });

  it("refuses a size conflict (#12 wire is not #4 wire)", () => {
    const m = matchRate(
      { tab: "electrical", description: "Copper conductor #12", unit: "LF" },
      [rate(1, "COPPER CONDUCTOR #4", "LF")],
    );
    expect(m.status).toBe("unmatched");
  });

  it("does not auto-apply a rate whose unit differs", () => {
    const m = matchRate(
      { tab: "electrical", description: "EMT conduit 3/4", unit: "LF" },
      [rate(1, "EMT CONDUIT 3/4", "EA")],
    );
    expect(m.status).toBe("ambiguous");
    expect(m.reasons).toContain("unit_mismatch");
    expect(m.chosen).toBeNull();
  });

  it("flags near-ties instead of applying the first similar price", () => {
    const m = matchRate(
      { tab: "fire_alarm", description: "Smoke detector", unit: "EA" },
      [
        rate(1, "SMOKE DETECTOR PHOTOELECTRIC", "EA"),
        rate(2, "SMOKE DETECTOR DUCT", "EA"),
      ],
    );
    expect(m.status).toBe("ambiguous");
    expect(m.candidates.length).toBe(2);
  });

  it("never matches a quotation placeholder as a price", () => {
    expect(isQuotePlaceholder("GEAR QUOTE")).toBe(true);
    expect(isQuotePlaceholder("LIGHTING QUOTE")).toBe(true);
    const m = matchRate(
      { tab: "electrical", description: "Lighting quote", unit: "LS" },
      [rate(1, "LIGHTING QUOTE", "LS", 0)],
    );
    expect(m.status).toBe("unmatched");
  });
});
