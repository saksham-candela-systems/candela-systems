/**
 * Minimal, independent .xlsx reader (fflate unzip + regex over the sheet
 * XML). Reads values, formulas and cached results with cell coordinates;
 * resolves shared strings, inline strings and sheet names. It deliberately
 * does not evaluate formulas: a reference keeps what its author's Excel
 * cached.
 */
import { strFromU8, unzipSync } from "fflate";

export type RawCell = {
  /** A1 address. */
  ref: string;
  row: number;
  /** 0-based column. */
  col: number;
  /** Cached / literal value; null = empty. */
  v: string | number | boolean | null;
  /** Formula text without "=", when the cell has one. */
  f?: string;
};

export type RawSheet = {
  name: string;
  /** Workbook part path, e.g. xl/worksheets/sheet1.xml. */
  part: string;
  hidden: boolean;
  cells: RawCell[];
  /** rows[row1][col] lookup. */
  grid: Map<number, Map<number, RawCell>>;
  maxRow: number;
};

export const unxml = (s: string) =>
  s
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, d) => String.fromCharCode(Number(d)))
    .replace(/&#x([0-9a-f]+);/gi, (_, h) =>
      String.fromCharCode(parseInt(h, 16)),
    )
    .replace(/&amp;/g, "&");

export function colIndex(letters: string): number {
  let n = 0;
  for (const ch of letters.toUpperCase()) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n - 1;
}

function textOf(xml: string): string {
  return [...xml.matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g)]
    .map((m) => unxml(m[1]))
    .join("");
}

export function unzipParts(bytes: Uint8Array): Record<string, string> {
  const z = unzipSync(bytes);
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(z)) out[k] = strFromU8(v);
  return out;
}

export function readXlsx(bytes: Uint8Array): RawSheet[] {
  let files: Record<string, string>;
  try {
    files = unzipParts(bytes);
  } catch {
    throw new Error("This file is not a readable .xlsx workbook.");
  }
  const wb = files["xl/workbook.xml"];
  if (!wb) throw new Error("This file is not an .xlsx workbook.");
  const rels = files["xl/_rels/workbook.xml.rels"] ?? "";
  const relTarget = new Map<string, string>();
  for (const m of rels.matchAll(/<Relationship\b([^>]*)\/?>/g)) {
    const id = /\bId="([^"]+)"/.exec(m[1])?.[1];
    const t = /\bTarget="([^"]+)"/.exec(m[1])?.[1];
    if (id && t)
      relTarget.set(
        id,
        t.startsWith("/") ? t.slice(1) : `xl/${t.replace(/^\.\//, "")}`,
      );
  }
  const shared: string[] = [];
  const sst = files["xl/sharedStrings.xml"];
  if (sst)
    for (const m of sst.matchAll(/<si>([\s\S]*?)<\/si>/g))
      shared.push(textOf(m[1]));

  const sheets: RawSheet[] = [];
  let i = 0;
  for (const m of wb.matchAll(/<sheet\b([^>]*)\/?>/g)) {
    i++;
    const attrs = m[1];
    const name = unxml(/\bname="([^"]*)"/.exec(attrs)?.[1] ?? `Sheet${i}`);
    const rid = /\br:id="([^"]+)"/.exec(attrs)?.[1];
    const part = (rid && relTarget.get(rid)) ?? `xl/worksheets/sheet${i}.xml`;
    const xml = files[part];
    if (!xml) continue;
    const cells: RawCell[] = [];
    const grid = new Map<number, Map<number, RawCell>>();
    let maxRow = 0;
    for (const c of xml.matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
      const a = c[1];
      const body = c[2] ?? "";
      const ref = /\br="([A-Z]+)(\d+)"/.exec(a);
      if (!ref) continue;
      const t = /\bt="([^"]+)"/.exec(a)?.[1];
      const fm = /<f\b[^>]*>([\s\S]*?)<\/f>/.exec(body);
      const vm = /<v>([\s\S]*?)<\/v>/.exec(body);
      let v: RawCell["v"] = null;
      if (t === "inlineStr") v = textOf(body);
      else if (t === "s") v = vm ? (shared[Number(vm[1])] ?? "") : null;
      else if (t === "str" || t === "e") v = vm ? unxml(vm[1]) : null;
      else if (t === "b") v = vm ? vm[1] === "1" : null;
      else if (vm) {
        const num = Number(vm[1]);
        v = Number.isFinite(num) ? num : unxml(vm[1]);
      }
      const row = Number(ref[2]);
      const col = colIndex(ref[1]);
      const cell: RawCell = {
        ref: `${ref[1]}${ref[2]}`,
        row,
        col,
        v,
        ...(fm ? { f: unxml(fm[1]) } : {}),
      };
      if (v === null && !cell.f) continue;
      cells.push(cell);
      let r = grid.get(row);
      if (!r) {
        r = new Map();
        grid.set(row, r);
      }
      r.set(col, cell);
      if (row > maxRow) maxRow = row;
    }
    sheets.push({
      name,
      part,
      hidden: /\bstate="(?:hidden|veryHidden)"/.test(attrs),
      cells,
      grid,
      maxRow,
    });
  }
  return sheets;
}
