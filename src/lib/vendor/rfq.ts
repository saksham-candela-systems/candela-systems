/**
 * Vendor-facing RFQ workbook (pure). Built from the SAME reviewed scope
 * lines the pricing pipeline starts from (`PreparedEstimate.scopeLines`),
 * so overrides/exclusions/alternate changes are reflected and stale raw
 * takeoff data is never re-read.
 *
 * Vendor-facing by construction: only scope fields are copied. Wages,
 * markups, contingency, internal budgets, material rates, hours and
 * quote comparisons are never read into a cell, comment or formula. Every
 * text cell is an inline string (never a formula) and is sanitized.
 */
import type { EstimateLine } from "../takeoff/est/workbook";
import type { Cell, Sheet } from "../takeoff/xlsxWriter";
import { typeTag } from "./compare";
import {
  type PackageType,
  PACKAGE_DEFS,
  type Responsibility,
} from "./packages";

export const RFQ_FORMAT_VERSION = "rfq@1";

export type RfqPackage = {
  id: number;
  type: PackageType;
  label: string;
  csi: string;
  csiTitle: string | null;
  lineIds: string[];
  responsibility: Responsibility;
  requirements: string | null;
  suppliers: { name: string; role: "preferred" | "alternate" }[];
};

export type RfqRow = {
  packageId: number;
  lineId: string;
  building: string;
  scope: string;
  dwg: string;
  item: string;
  description: string;
  qty: number | null;
  unit: string;
  manufacturer: string;
  model: string;
  variant: string;
  ratings: string;
};

/** Remove control characters except tab/newline/carriage return. */
export function stripControl(v: string): string {
  let out = "";
  for (const ch of v) {
    const c = ch.charCodeAt(0);
    if ((c < 32 && c !== 9 && c !== 10 && c !== 13) || c === 127) continue;
    out += ch;
  }
  return out;
}

/** Strip control chars, leading formula triggers, cap length. */
export function sanitizeText(v: unknown, max = 500): string {
  let s = stripControl(String(v ?? "")).trim();
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return s.slice(0, max);
}

const RATING_RE =
  /\b(\d+(?:\.\d+)?\s*(?:A|AMP|KVA|KW|V|VOLT|W|PH|AIC|KAIC|LM|K)\b|\d+\/\d+V|\dPH|NEMA\s*\w+)/gi;

export function rfqRows(
  scope: EstimateLine[],
  pkg: RfqPackage,
): { rows: RfqRow[]; missing: string[] } {
  const byId = new Map(scope.map((l) => [l.id ?? "", l]));
  const rows: RfqRow[] = [];
  const missing: string[] = [];
  for (const id of pkg.lineIds) {
    const l = byId.get(id);
    if (!l) {
      missing.push(id);
      continue;
    }
    if (l.responsibility === "by_others" || l.responsibility === "existing")
      continue;
    const text = `${l.description} ${l.detail}`;
    rows.push({
      packageId: pkg.id,
      lineId: id,
      building: l.building,
      scope: l.scope,
      dwg: l.dwg,
      item: typeTag(l.definitionKey),
      description: l.description,
      qty: l.qty,
      unit: l.unit,
      manufacturer: l.manufacturer ?? "",
      model: l.model ?? "",
      variant: /\b(em|emergency|battery)\b/i.test(text)
        ? "emergency"
        : "normal",
      ratings: [...new Set(text.match(RATING_RE) ?? [])].join(", "),
    });
  }
  return { rows, missing };
}

const s = (
  v: unknown,
  st?: "header" | "wrap" | "title" | "bold" | "note",
): Cell => ({
  t: "s",
  v: sanitizeText(v),
  ...(st ? { s: st } : {}),
});

const PARTY: Record<string, string> = {
  candela: "Electrical contractor",
  vendor: "Vendor",
  owner: "Owner",
  others: "Others",
};
const party = (p: string | null) => (p ? (PARTY[p] ?? p) : "TO BE CONFIRMED");

export function buildRfqSheets(opts: {
  projectName: string;
  addenda: string;
  version: number;
  generatedAt: string;
  draft: boolean;
  draftReasons: string[];
  packages: RfqPackage[];
  scope: EstimateLine[];
}): { sheets: Sheet[]; rows: RfqRow[] } {
  const all: RfqRow[] = [];
  const index: Cell[][] = [
    [s(`REQUEST FOR QUOTATION — ${opts.projectName}`, "title")],
    [
      s(
        `Version ${opts.version} · generated ${opts.generatedAt} · ${opts.draft ? "DRAFT — scope unresolved, see notes" : "scope reviewed"}`,
        "bold",
      ),
    ],
    [s(`Drawings / addenda: ${opts.addenda}`)],
    ...(opts.draft
      ? opts.draftReasons
          .slice(0, 20)
          .map((r) => [s(`Unresolved: ${r}`, "note")])
      : []),
    [],
    ["PACKAGE", "CSI", "INTENDED SUPPLIER(S)", "TAB", "ITEMS"].map((h) =>
      s(h, "header"),
    ),
  ];
  const sheets: Sheet[] = [];
  const usedTabs = new Set<string>(["index"]);
  for (const pkg of opts.packages) {
    const { rows, missing } = rfqRows(opts.scope, pkg);
    all.push(...rows);
    const suppliers = pkg.suppliers.length
      ? pkg.suppliers
      : [{ name: "Supplier to be selected", role: "preferred" as const }];
    for (const sup of suppliers) {
      const tab = uniqueTabName(
        `${PACKAGE_DEFS[pkg.type].label.split(" ")[0]} ${pkg.id} ${sup.name}`,
        usedTabs,
      );
      index.push([
        s(pkg.label),
        s(`${pkg.csi}${pkg.csiTitle ? ` ${pkg.csiTitle}` : ""}`),
        s(`${sup.name} (${sup.role})`),
        s(tab),
        { t: "n", v: rows.length },
      ]);
      const r = pkg.responsibility;
      const body: Cell[][] = [
        [s(`${pkg.label} — RFQ to ${sup.name}`, "title")],
        [
          s(
            `Alternative request: other suppliers receive the same package separately. ${opts.draft ? "DRAFT" : ""}`,
            "note",
          ),
        ],
        [
          s(
            `Project: ${opts.projectName} · CSI ${pkg.csi}${pkg.csiTitle ? ` ${pkg.csiTitle}` : ""} · version ${opts.version} · ${opts.generatedAt}`,
          ),
        ],
        [
          s(
            `Responsibility — furnish: ${party(r.furnish)}; install: ${party(r.install)}; connect: ${party(r.connect)}; program/test: ${party(r.program)}`,
            "wrap",
          ),
        ],
        [
          s(
            `Requirements / inclusions: ${pkg.requirements ?? "per drawings and specifications"}`,
            "wrap",
          ),
        ],
        [],
        [
          "BUILDING",
          "BASE / ALT",
          "DRAWING",
          "TYPE",
          "DESCRIPTION",
          "QTY",
          "UNIT",
          "MANUFACTURER",
          "MODEL / CATALOG",
          "NORMAL / EMERGENCY",
          "RATINGS",
        ].map((h) => s(h, "header")),
        ...rows.map((x) => [
          s(x.building),
          s(x.scope),
          s(x.dwg),
          s(x.item),
          s(x.description, "wrap"),
          x.qty === null
            ? s("QTY TO BE CONFIRMED")
            : ({ t: "n", v: x.qty } as Cell),
          s(x.unit),
          s(x.manufacturer || "NOT SPECIFIED — please advise"),
          s(x.model || "NOT SPECIFIED — please advise"),
          s(x.variant),
          s(x.ratings),
        ]),
        [],
        [s("CLARIFICATIONS REQUESTED", "bold")],
        [
          s(
            "1. Confirm quantities per building and BASE / alternate separately.",
          ),
        ],
        [
          s(
            "2. State inclusions and exclusions: freight, sales tax, programming/testing, installation, startup.",
          ),
        ],
        [s("3. Identify any substitution, model change or rating difference.")],
        [s("4. State quote validity date and lead time.")],
        ...(missing.length
          ? [
              [
                s(
                  `${missing.length} package item(s) were removed from the reviewed scope and are not requested.`,
                  "note",
                ),
              ],
            ]
          : []),
      ];
      sheets.push({
        name: tab,
        rows: body,
        colWidths: [10, 10, 14, 10, 50, 8, 6, 20, 24, 12, 20],
        freezeRow: 8,
      });
    }
  }
  sheets.unshift({
    name: "Index",
    rows: index,
    colWidths: [40, 18, 36, 32, 8],
  });
  return { sheets, rows: all };
}

/**
 * Excel-safe, case-insensitively unique sheet name (≤ 31 chars, no
 * []:*?/\\ and no leading/trailing apostrophe). Similar long supplier names
 * get a numeric suffix instead of colliding after truncation.
 */
export function uniqueTabName(raw: string, used: Set<string>): string {
  const base =
    raw
      .replace(/[[\]:*?/\\]/g, " ")
      .split("")
      .filter((c) => c.charCodeAt(0) >= 32)
      .join("")
      .replace(/\s+/g, " ")
      .trim()
      .replace(/^'+|'+$/g, "")
      .slice(0, 31)
      .trim() || "Sheet";
  let name = base;
  for (let i = 2; used.has(name.toLowerCase()); i++) {
    const suffix = ` (${i})`;
    name = `${base.slice(0, 31 - suffix.length).trim()}${suffix}`;
  }
  used.add(name.toLowerCase());
  return name;
}
