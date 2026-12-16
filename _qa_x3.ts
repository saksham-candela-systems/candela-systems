import { readFileSync } from "node:fs";
import { readBook } from "@/lib/takeoff/__tests__/miniExcel";
const { book, names } = readBook(new Uint8Array(readFileSync("_qa_general.xlsx")));
console.log(names);
for (const [name, cells] of book) for (const [ref, c] of cells) if (/receptacle|Building (AMS|CRES)|E101/i.test(String(c.v ?? ""))) {
  const row = ref.replace(/^[A-Z]+/, "");
  const vals = [...cells].filter(([r]) => r.replace(/^[A-Z]+/, "") === row).map(([r, x]) => `${r}=${String(x.v ?? "").slice(0, 40)}`);
  console.log(name, vals.join(" | ").slice(0, 400));
}
