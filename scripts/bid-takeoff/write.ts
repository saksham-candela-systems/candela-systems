import { readFileSync, writeFileSync } from "node:fs";
import { Recalc, recalcCheck } from "@/lib/takeoff/bid/recalc";
import { type Sheet, writeXlsx } from "@/lib/takeoff/xlsxWriter";

const sheets = JSON.parse(readFileSync(process.argv[3] ?? "sheets.json", "utf8")) as Sheet[];
for (const sh of sheets) sh.rows = sh.rows.map((r) => r.map((c) => c ?? null));
const rc = new Recalc(sheets);
const errors: string[] = [];
for (const sh of sheets)
  sh.rows.forEach((row, ri) =>
    row.forEach((c, ci) => {
      if (c?.t !== "f") return;
      try {
        c.cached = rc.value(sh.name, ci, ri + 1);
      } catch (e) {
        errors.push(`${sh.name} r${ri + 1} c${ci}: ${(e as Error).message}`);
      }
    }),
  );
const check = recalcCheck(sheets);
const out = process.argv[2] ?? "out.xlsx";
writeFileSync(out, writeXlsx(sheets, { title: "Ardsley Bond 2024 #3 — Electrical/LV/FA takeoff", creator: "Bid takeoff" }));
console.log(JSON.stringify({ formulas: check.formulas, problems: check.problems.slice(0, 20), errors: errors.slice(0, 20), out }));
