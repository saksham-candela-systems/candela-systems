import { readFileSync } from "node:fs";
import { readBook } from "@/lib/takeoff/__tests__/miniExcel";
const b = readBook(new Uint8Array(readFileSync("_qa_export.xlsx")));
console.log(Object.keys(b));
const book = (b as unknown as { book: Map<string, Map<string, { f?: string; v?: unknown }>> }).book ?? (b as unknown as Map<string, Map<string, { f?: string; v?: unknown }>>);
for (const [name, cells] of book as Map<string, Map<string, { f?: string; v?: unknown }>>) {
  console.log("== sheet", name);
  for (const [ref, c] of cells) {
    const v = String(c.v ?? "");
    if (/Receptacle|Troffer|Downlight|OVERHEAD|PROFIT|BOND|priced portion|BASE BID|Overhead|Profit|Bond|Labor rate|0\.25|0\.2\b|0\.0365|11\.18|23\.89/i.test(v) || /^(B|C|D|E|F)\d+$/.test(ref) && false)
      console.log(ref, JSON.stringify(c).slice(0, 160));
  }
}
