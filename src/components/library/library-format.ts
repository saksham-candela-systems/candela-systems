import type { CatalogueCategory } from "@/server/db/schema";

export const CATEGORY_LABEL: Record<CatalogueCategory, string> = {
  fixture: "Fixture",
  electrical_equipment: "Electrical equipment",
  fire_alarm: "Fire alarm device",
  communications: "Communications",
  wire: "Wire",
  cable: "Cable",
  conduit: "Conduit",
  fitting: "Fitting / accessory",
  other: "Other material",
};

export const DISCIPLINE_OPTIONS = [
  ["electrical", "Electrical"],
  ["fire_alarm", "Fire Alarm"],
  ["communications", "Communications"],
] as const;

/** Unknown stays visibly unknown — never "$0.00". */
export function money(n: number | null | undefined) {
  if (n === null || n === undefined) return "Unknown";
  return n.toLocaleString("en-US", {
    style: "currency",
    currency: "USD",
    minimumFractionDigits: 2,
    maximumFractionDigits: 4,
  });
}

export function hours(n: number | null | undefined) {
  if (n === null || n === undefined) return "Unknown";
  return `${n.toLocaleString("en-US", { maximumFractionDigits: 6 })} h`;
}

/** "" → null, otherwise a finite number or NaN (caller validates). */
export function parseOptionalNumber(s: string): number | null {
  const t = s.trim().replace(/[$,]/g, "");
  return t === "" ? null : Number(t);
}
