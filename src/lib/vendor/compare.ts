/**
 * Vendor takeoff vs reviewed estimate scope (pure). Flags omissions,
 * substitutions, rating differences, quantity differences, unknown items,
 * expiry and unallocated coverage. Findings are review evidence — NOT an
 * authoritative semantic validation of the quote.
 */
import type { EstimateLine } from "../takeoff/est/workbook";

export type VendorItem = {
  item: string | null;
  description: string;
  qty: number | null;
  unit: string | null;
  manufacturer: string | null;
  model: string | null;
  building: string | null;
};

export type Discrepancy = {
  kind:
    | "omitted"
    | "substitution"
    | "rating"
    | "quantity"
    | "unknown_item"
    | "expired"
    | "unallocated"
    | "no_vendor_takeoff";
  lineId: string | null;
  message: string;
};

const norm = (s: string | null | undefined) =>
  (s ?? "").toUpperCase().replace(/[^A-Z0-9]/g, "");
const ratings = (s: string) =>
  new Set(
    (
      s.toUpperCase().match(/\b\d+(?:\.\d+)?\s*(?:A|KVA|KW|V|W|K)\b/g) ?? []
    ).map((x) => x.replace(/\s/g, "")),
  );
/** Type tag from a definition key "building|schedule|TAG|issue". */
export const typeTag = (key: string | null | undefined): string => {
  const parts = (key ?? "").split("|");
  return parts.length >= 4 ? parts[parts.length - 2] : (parts.pop() ?? "");
};
const tagOf = (l: EstimateLine) => norm(typeTag(l.definitionKey));

export function compareQuote(opts: {
  scope: EstimateLine[];
  lineIds: string[];
  items: VendorItem[];
  validUntil: string | null;
  asOf: string;
  amount: number | null;
  allocations: { amount: number }[];
}): Discrepancy[] {
  const out: Discrepancy[] = [];
  const lines = opts.lineIds
    .map((id) => opts.scope.find((l) => l.id === id))
    .filter((l): l is EstimateLine => !!l);
  if (opts.validUntil && opts.validUntil < opts.asOf)
    out.push({
      kind: "expired",
      lineId: null,
      message: `quote validity ended ${opts.validUntil}`,
    });
  if (opts.amount !== null) {
    const a = opts.allocations.reduce((s, x) => s + x.amount, 0);
    if (Math.round(a * 100) !== Math.round(opts.amount * 100))
      out.push({
        kind: "unallocated",
        lineId: null,
        message: `$${(opts.amount - a).toFixed(2)} of $${opts.amount.toFixed(2)} not allocated to a building/scope`,
      });
  }
  if (!opts.items.length) {
    out.push({
      kind: "no_vendor_takeoff",
      lineId: null,
      message:
        "no vendor item list recorded — scope completeness cannot be compared (a quote amount is not proof of scope)",
    });
    return out;
  }
  // Group estimate qty by type tag (+building when the vendor states it).
  const used = new Set<number>();
  const groups = new Map<string, EstimateLine[]>();
  for (const l of lines) {
    const k = tagOf(l) || norm(l.model) || norm(l.description);
    groups.set(k, [...(groups.get(k) ?? []), l]);
  }
  for (const [k, ls] of groups) {
    const idx = opts.items.findIndex(
      (it, i) =>
        !used.has(i) &&
        (norm(it.item) === k ||
          (norm(it.model) && norm(it.model) === norm(ls[0].model))),
    );
    if (idx < 0) {
      out.push({
        kind: "omitted",
        lineId: ls[0].id ?? null,
        message: `"${ls[0].description}" (${ls.map((l) => l.building).join(", ")}) is not in the vendor's list`,
      });
      continue;
    }
    used.add(idx);
    const it = opts.items[idx];
    const want = ls.reduce<number | null>(
      (a, l) => (a === null || l.qty === null ? null : a + l.qty),
      0,
    );
    if (it.qty !== null && want !== null && it.qty !== want)
      out.push({
        kind: "quantity",
        lineId: ls[0].id ?? null,
        message: `"${ls[0].description}": vendor ${it.qty} vs reviewed ${want}`,
      });
    if (ls[0].model && it.model && norm(ls[0].model) !== norm(it.model))
      out.push({
        kind: "substitution",
        lineId: ls[0].id ?? null,
        message: `"${ls[0].description}": vendor model ${it.model} vs specified ${ls[0].model}`,
      });
    const rs = ratings(`${ls[0].description} ${ls[0].detail}`);
    const rv = ratings(`${it.description} ${it.model ?? ""}`);
    const diff = [...rs].filter((r) => rv.size && !rv.has(r));
    if (diff.length)
      out.push({
        kind: "rating",
        lineId: ls[0].id ?? null,
        message: `"${ls[0].description}": specified ${diff.join(", ")} not matched by vendor (${[...rv].join(", ")})`,
      });
  }
  opts.items.forEach((it, i) => {
    if (!used.has(i))
      out.push({
        kind: "unknown_item",
        lineId: null,
        message: `vendor item "${it.item ?? ""} ${it.description}" does not match reviewed scope`,
      });
  });
  return out;
}
