import { readFileSync } from "node:fs";
import { readBook } from "@/lib/takeoff/__tests__/miniExcel";
const { book } = readBook(new Uint8Array(readFileSync("_qa_export.xlsx")));
const show = (sheet: string, refs: string[]) => { const c = book.get(sheet)!; for (const r of refs) console.log(sheet, r, JSON.stringify(c.get(r) ?? null).slice(0, 140)); };
show("Bid Recap & Summary", ["B9","B10","C10","D10","E10","B11","C11","D11","E11","B12","C12","D12","E12","D60","C33","E33"]);
show("Electrical - AMS", ["F93","I93","L93","M93","N93","O93","P93","Q93","O169","K169","N169"]);
const ams = book.get("Electrical - AMS")!;
for (const [r, c] of ams) if (/^E(16[5-9]|17\d)$/.test(r)) console.log("AMS", r, JSON.stringify(c).slice(0,100));
