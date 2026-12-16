/** Step 7 checks on the takeoff lines (the workbook checks live in workbook.ts). */
import { sumPerSheet } from "./build";
import type { BidResult, VerifyCheck } from "./types";

export function lineChecks(bid: BidResult): VerifyCheck[] {
  const current = new Set(
    bid.index.filter((x) => x.status === "current").map((x) => x.sheet),
  );
  const superseded = new Set(
    bid.index
      .filter((x) => x.status === "superseded")
      .map((x) => x.sheet)
      .filter((s) => !current.has(s)),
  );
  const sumBad: string[] = [];
  const dwgBad: string[] = [];
  const supBad: string[] = [];
  const noteBad: string[] = [];
  for (const l of bid.lines) {
    const sheets = l.dwg.split(/,\s*/).filter(Boolean);
    if (l.qty !== null && sumPerSheet(l.perSheet) !== l.qty)
      sumBad.push(`${l.description} (${l.qty} vs ${sumPerSheet(l.perSheet)})`);
    if (!sheets.length || sheets.some((x) => !current.has(x)))
      dwgBad.push(`${l.description}: ${l.dwg || "no sheet"}`);
    if (sheets.some((x) => superseded.has(x))) supBad.push(l.description);
    const noRate =
      l.scope !== "remain" &&
      (l.materialRate === null || l.laborHours === null);
    if (noRate && !l.notes.some((n) => n.includes("NO RATE")))
      noteBad.push(`${l.description}: missing NO RATE note`);
    if (
      l.qty === null &&
      !l.notes.some((n) => /blank|not read|count from/i.test(n))
    )
      noteBad.push(`${l.description}: blank quantity without a reason`);
  }
  const by = (t: string) => bid.lines.filter((l) => l.trade === t).length;
  const counted = bid.lines.filter((l) => l.qty !== null && l.qty > 0).length;
  const relevant = bid.index.filter(
    (x) => x.status === "current" && x.trade !== null,
  );
  const unknown = bid.lines.filter((l) => l.qty === null).length;
  return [
    {
      // A check over zero lines proves nothing: an empty takeoff on relevant
      // sheets is a failure, not a pass.
      check: "Relevant sheets produced counted quantities",
      ok: relevant.length === 0 || counted > 0,
      detail:
        relevant.length === 0
          ? "No electrical/low-voltage/fire alarm/AV/theatre sheets were classified — inspect the page inventory before trusting this result."
          : counted > 0
            ? `${counted} lines with a counted quantity from ${relevant.length} relevant sheet(s); ${unknown} line(s) still have no quantity.`
            : `FAIL: ${relevant.length} relevant sheet(s) (${relevant
                .slice(0, 12)
                .map((x) => x.sheet)
                .join(
                  ", ",
                )}${relevant.length > 12 ? ", …" : ""}) produced no counted quantity. The takeoff is not complete.`,
    },
    {
      check: "Per-sheet counts add up to each line quantity",
      ok: sumBad.length === 0 && counted > 0,
      detail:
        counted === 0
          ? "Not checked: there are no counted lines to compare (see the check above)."
          : sumBad.length
            ? sumBad.join("; ")
            : `All ${bid.lines.filter((l) => l.qty !== null).length} counted lines match (Electrical ${by("electrical")}, AV ${by("av")}, Rigging ${by("rigging")}, Theatrical ${by("theatrical")} lines).`,
    },
    {
      check: "Every line references a current sheet in the index",
      ok: dwgBad.length === 0,
      detail: dwgBad.length
        ? dwgBad.join("; ")
        : "All DWG references are current sheets.",
    },
    {
      check: "No line uses a superseded sheet",
      ok: supBad.length === 0,
      detail: supBad.length ? supBad.join("; ") : "None.",
    },
    {
      check: "Every NO RATE and blank quantity has a note",
      ok: noteBad.length === 0,
      detail: noteBad.length
        ? noteBad.join("; ")
        : `${bid.lines.filter((l) => l.notes.some((n) => n.includes("NO RATE"))).length} NO RATE lines and ${bid.lines.filter((l) => l.qty === null).length} blank quantities, all with notes.`,
    },
  ];
}
