/**
 * Line and recap arithmetic with explicit unknowns. null = unknown; 0 is a
 * real, approved zero. A missing input never turns into a zero cost.
 */

export type WastePolicy = "material_and_labor" | "material_only";

export type LineInput = {
  qty: number | null;
  waste: number | null;
  materialRate: number | null;
  /** $ per labor hour. */
  laborRate: number | null;
  /** Labor hours per unit. */
  hoursPerUnit: number | null;
};

export type LineResult = {
  adjQty: number | null;
  material: number | null;
  hours: number | null;
  labor: number | null;
  unitCost: number | null;
  total: number | null;
  status:
    | "priced"
    | "missing_quantity"
    | "missing_material_rate"
    | "missing_labor";
};

const mul = (a: number | null, b: number | null) =>
  a === null || b === null ? null : a * b;

export function priceLine(
  l: LineInput,
  policy: WastePolicy = "material_and_labor",
): LineResult {
  const adj = l.qty === null ? null : l.qty * (1 + (l.waste ?? 0));
  const laborQty = policy === "material_only" ? l.qty : adj;
  const material = mul(adj, l.materialRate);
  const hours = mul(laborQty, l.hoursPerUnit);
  const labor = mul(hours, l.laborRate);
  const unitCost =
    l.materialRate === null || l.hoursPerUnit === null || l.laborRate === null
      ? null
      : l.materialRate + l.hoursPerUnit * l.laborRate;
  const total = material === null || labor === null ? null : material + labor;
  const status =
    l.qty === null
      ? "missing_quantity"
      : l.materialRate === null
        ? "missing_material_rate"
        : labor === null
          ? "missing_labor"
          : "priced";
  return { adjQty: adj, material, hours, labor, unitCost, total, status };
}

export type MarkupPolicy = {
  materialTax: number | null;
  laborTax: number | null;
  overhead: number | null;
  profit: number | null;
  /** "direct": OH and profit both on direct cost; "compound": profit on direct+OH. */
  profitBase: "direct" | "direct_plus_overhead";
  bond: number | null;
  allowance: number | null;
  mobilization: number | null;
  subcontracts: number | null;
  bidSecurity: number | null;
  sources: Record<string, string>;
};

export type Recap = {
  material: number | null;
  labor: number | null;
  direct: number | null;
  overhead: number | null;
  profit: number | null;
  withOhp: number | null;
  bond: number | null;
  baseBid: number | null;
  missing: string[];
};

export function recap(
  material: number | null,
  labor: number | null,
  p: MarkupPolicy,
): Recap {
  const missing: string[] = [];
  const need = (v: number | null, name: string) => {
    if (v === null) missing.push(name);
    return v;
  };
  const mt = mul(material, need(p.materialTax, "material tax rate"));
  const lt = mul(labor, need(p.laborTax, "labor tax rate"));
  const direct =
    material === null || labor === null || mt === null || lt === null
      ? null
      : material + labor + mt + lt;
  const overhead = mul(direct, need(p.overhead, "overhead rate"));
  const profitBase =
    p.profitBase === "direct"
      ? direct
      : direct === null || overhead === null
        ? null
        : direct + overhead;
  const profit = mul(profitBase, need(p.profit, "profit rate"));
  const withOhp =
    direct === null || overhead === null || profit === null
      ? null
      : direct + overhead + profit;
  const bond = mul(withOhp, need(p.bond, "bond rate"));
  const adds = [
    need(p.allowance, "allowance"),
    need(p.mobilization, "mobilization"),
    need(p.subcontracts, "subcontracts"),
    need(p.bidSecurity, "bid security"),
  ];
  const baseBid =
    withOhp === null || bond === null || adds.some((a) => a === null)
      ? null
      : withOhp + bond + adds.reduce<number>((a, b) => a + (b ?? 0), 0);
  if (material === null) missing.push("material (unpriced lines)");
  if (labor === null) missing.push("labor (unpriced lines)");
  return {
    material,
    labor,
    direct,
    overhead,
    profit,
    withOhp,
    bond,
    baseBid,
    missing,
  };
}

/** Sum that stays unknown if any part is unknown; also returns the priced portion. */
export function sumKnown(values: (number | null)[]) {
  let known = 0;
  let unknown = 0;
  for (const v of values) {
    if (v === null) unknown++;
    else known += v;
  }
  return {
    total: unknown ? null : known,
    pricedPortion: known,
    outstanding: unknown,
  };
}
