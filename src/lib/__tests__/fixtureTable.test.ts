/**
 * PARSER tests (no AI, no database): pasted tables keep their rows, columns
 * and empty cells; every format yields the same fixture data; nothing is
 * zero-filled; the review blocks confirmation until it is settled.
 */
import { describe, expect, it } from "vitest";
import {
  acknowledgedMissing,
  type FixtureReview,
  gridFromHtml,
  gridFromText,
  gridToMarkdown,
  linesFromReview,
  parseDelimited,
  reviewFromRequest,
  reviewProblems,
  tableFromClipboard,
} from "@/lib/fixtureTable";
import { parseTableRows } from "@/lib/quickQuoteTables";

const HEAD = [
  "Existing Fixture",
  "Replacement",
  "Qty",
  "Material/Fixture",
  "Labor/Fixture",
  "Misc./Fixture",
  "Old W",
  "New W",
];
const DATA = [
  [
    "2x4 Troffer, 3-lamp",
    "LED Panel",
    "1,200",
    "$1,000.50",
    "$45",
    "$0",
    "96",
    "36",
  ],
  ['Exit "A" Sign', "LED Exit", "12", "", "$30", "$3", "25", "4"],
];

const HTML = `<meta charset="utf-8"><table><thead><tr>${HEAD.map((h) => `<th>${h}</th>`).join("")}</tr></thead>
<tbody>
<tr><td>2x4 Troffer, 3-lamp</td><td>LED&nbsp;Panel</td><td>1,200</td><td>$1,000.50</td><td>$45</td><td>$0</td><td>96</td><td>36</td></tr>
<tr><td>Exit "A" Sign<script>alert(1)</script></td><td><b>LED</b> Exit</td><td>12</td><td></td><td>$30</td><td>$3</td><td>25</td><td>4</td></tr>
</tbody></table>`;

const csvCell = (c: string) =>
  /[",\n]/.test(c) ? `"${c.replace(/"/g, '""')}"` : c;
const CSV = [HEAD, ...DATA].map((r) => r.map(csvCell).join(",")).join("\n");
const TSV = [HEAD, ...DATA].map((r) => r.join("\t")).join("\n");

const intro = "Create a draft turnkey quote for Acme at 1 Main St.\n";
const reviewOf = (table: string) =>
  reviewFromRequest(`${intro}${table}\nTax 0%.`);
const strip = (r: FixtureReview | null) =>
  linesFromReview(r as FixtureReview).map(
    ({ id: _id, evidence: _e, ...l }) => l,
  );

describe("pasted data keeps its structure", () => {
  it("HTML (spreadsheet / web page): rows, columns and the empty cell, text only", () => {
    const g = gridFromHtml(HTML);
    expect(g).toEqual([HEAD, DATA[0], DATA[1]]);
    // No markup or script survives.
    expect(JSON.stringify(g)).not.toMatch(/<|alert/);
  });

  it("CSV: quoted cells with commas and quotes, $1,000 kept intact", () => {
    expect(parseDelimited(CSV, ",")).toEqual([HEAD, ...DATA]);
    expect(gridFromText(CSV)?.kind).toBe("csv");
  });

  it("tab-separated text keeps the empty cell in its column", () => {
    expect(gridFromText(TSV)).toEqual({ grid: [HEAD, ...DATA], kind: "tsv" });
  });

  it("HTML, CSV and TSV pastes all become the same Markdown table", () => {
    const md = gridToMarkdown([HEAD, ...DATA]);
    expect(tableFromClipboard({ html: HTML, text: "ignored" })).toBe(md);
    expect(tableFromClipboard({ text: CSV })).toBe(md);
    expect(tableFromClipboard({ text: TSV })).toBe(md);
    // One line per row — never flattened into a sentence.
    expect(md.split("\n")).toHaveLength(4);
  });

  it("ordinary prose and single lines are pasted as-is", () => {
    expect(
      tableFromClipboard({
        text: "Use $30 material, $50 labor, and $5 misc per fixture.",
      }),
    ).toBeNull();
    expect(tableFromClipboard({ text: "a,b\nc,d" })).toBeNull(); // not a fixture table
    expect(
      tableFromClipboard({ html: "<p>hello</p>", text: "hello" }),
    ).toBeNull();
  });

  it("a pipe inside a cell survives the Markdown round trip", () => {
    const md = gridToMarkdown([
      HEAD,
      ["A | B", "LED", "2", "$1", "$1", "$0", "1", "1"],
    ]);
    expect(parseTableRows(md)).toBeNull(); // only one row: not a table on its own
    expect(
      reviewOf(`${md}\n| C | LED | 3 | $1 | $1 | $0 | 1 | 1 |`)?.rows[0]
        .cells[0].raw,
    ).toBe("A | B");
  });
});

describe("every format produces the same fixture data", () => {
  const md = gridToMarkdown([HEAD, ...DATA]);
  const reviews = {
    markdown: reviewOf(md),
    csv: reviewOf(CSV),
    tsv: reviewOf(TSV),
    html: reviewOf(tableFromClipboard({ html: HTML }) as string),
  };

  it("same rows, values, units and empty cells", () => {
    const base = strip(reviews.markdown);
    expect(base).toHaveLength(2);
    for (const r of Object.values(reviews)) expect(strip(r)).toEqual(base);
    expect(base[0]).toMatchObject({
      existingFixture: "2x4 Troffer, 3-lamp",
      quantity: 1200,
      material: { amount: 1000.5, unit: "per_fixture", source: "user" },
      labor: { amount: 45, unit: "per_fixture" },
      misc: { amount: 0, unit: "per_fixture" }, // explicit $0 kept
      wattsBefore: { value: 96 },
    });
    // The empty material cell is unknown, not $0.
    expect(base[1].material).toEqual({
      amount: null,
      unit: null,
      source: "missing",
    });
    expect(base[1].existingFixture).toBe('Exit "A" Sign');
  });
});

describe("the review gates confirmation", () => {
  it("an empty cell must be filled or acknowledged; acknowledged stays unknown", () => {
    const r = reviewOf(CSV) as FixtureReview;
    const p = reviewProblems(r);
    expect(p).toHaveLength(1);
    expect(p[0]).toMatchObject({
      kind: "cell",
      row: 1,
      col: 3,
      status: "missing",
    });
    r.rows[1].cells[3].acknowledged = true;
    expect(reviewProblems(r)).toEqual([]);
    expect(acknowledgedMissing(r)).toEqual(["Row 2 material cost"]);
    const line = linesFromReview(r)[1];
    expect(line.material.amount).toBeNull();
    expect(line.evidence?.material).toMatchObject({ missing: true });
  });

  it("a cost column without a stated unit is asked once, for the column", () => {
    const r = reviewOf(
      CSV.replace("Material/Fixture", "Material"),
    ) as FixtureReview;
    const units = reviewProblems(r).filter((x) => x.kind === "unit");
    expect(units).toHaveLength(1);
    r.columns[3].unit = "total";
    r.rows[1].cells[3].acknowledged = true;
    expect(reviewProblems(r)).toEqual([]);
    expect(linesFromReview(r)[0].material.unit).toBe("total");
  });

  it("a unit stated in the request's own words fills the column", () => {
    const r = reviewFromRequest(
      `${intro}${CSV.replace("Material/Fixture", "Material")}\nMaterial cost is per fixture.`,
    ) as FixtureReview;
    expect(r.columns[3].unit).toBe("per_fixture");
  });

  it("text in a number column, and a column mapped twice, block confirmation", () => {
    const r = reviewOf(CSV) as FixtureReview;
    r.rows[1].cells[3] = { raw: "TBD", status: "user" };
    r.columns[5].field = "labor";
    const kinds = reviewProblems(r).map((x) => x.kind);
    expect(kinds).toContain("column");
    expect(
      reviewProblems(r).some(
        (x) => x.kind === "cell" && x.status === "unreadable",
      ),
    ).toBe(true);
  });

  it("a request without a fixture table needs no review", () => {
    expect(
      reviewFromRequest(
        "Create a draft for 10 fixtures. Use $30 material cost, $50 base labor, and $5 miscellaneous/recycling per fixture.",
      ),
    ).toBeNull();
  });
});
