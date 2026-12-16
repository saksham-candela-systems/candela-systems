/**
 * src/services/db/__tests__/lineItemWriters.test.ts
 *
 * The guard that stops a ninth writer appearing.
 *
 * `line_items` is a PROJECTION of the costing sheet. It had eight direct
 * writers — five in `lineItemService`, four Lumen capabilities — and that is
 * precisely why a change made on the quote never reached the New Project form
 * and was silently reverted by its next save. Reviewing that back into
 * existence one pull request at a time is exactly the kind of thing nobody
 * catches, so it is checked mechanically instead.
 *
 * This reads the source tree. That is deliberate: a behavioural test can only
 * cover the paths somebody remembered to write a test for, while a file scan
 * covers the one nobody thought about — which is always the one that
 * reintroduces the bug.
 */

import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

const SRC = join(process.cwd(), "src");

/**
 * The only modules allowed to write `line_items` directly, and why.
 *
 * Adding to this list should feel uncomfortable. Every entry is a place the
 * sheet is NOT the source of truth, and each one is a place the original bug
 * can come back.
 */
const ALLOWED = new Set([
  /** The single write path. Projects the sheet; nothing else may. */
  "services/db/sheetWriteService.ts",
  /**
   * Copying a project duplicates rows verbatim, including their
   * `sheet_row_id`, so the copy's sheet and its line items match from the
   * moment it exists. Going through the projection instead would rebuild
   * them and lose anything the sheet cannot express.
   */
  "services/db/cloneProjectService.ts",
  /**
   * Deleting a project has to remove its line items before its quote. There
   * is no sheet left to project from at that point.
   */
  "services/db/projectService.ts",
  /**
   * Creating a project inserts the FIRST projection, from `projectLineItems`,
   * before a `projects` row exists for `applySheetOpsToProject` to load.
   * Every later write goes through the service.
   */
  "services/db/projectIntakeService.ts",
  /**
   * The legacy AI wizard. `buildQuoteFromWizard` has NO callers — the intake
   * form replaced it — so it cannot reintroduce the bug, and rerouting dead
   * code through the projection would be churn with no behaviour behind it.
   * `the legacy wizard stays unreachable` below is what keeps that true: wire
   * it up and this allowance stops being safe.
   */
  "services/db/wizardService.ts",
]);

/** `insert(lineItems)`, `.update(lineItems)`, `.delete(lineItems)`. */
const WRITE_PATTERN = /\.\s*(insert|update|delete)\s*\(\s*lineItems\s*\)/;

function walk(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) {
      if (entry === "node_modules" || entry === "__tests__") continue;
      walk(full, out);
    } else if (/\.(ts|tsx)$/.test(entry)) {
      out.push(full);
    }
  }
  return out;
}

/** Strips comments, so the prose explaining this rule does not trip it. */
function stripComments(source: string): string {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/(^|[^:])\/\/.*$/gm, "$1");
}

describe("line_items has exactly one writer", () => {
  const files = walk(SRC);

  it("finds a source tree to scan", () => {
    // A scan that silently matched nothing would pass forever.
    expect(files.length).toBeGreaterThan(100);
  });

  it("no module outside the allowed list writes line_items directly", () => {
    const offenders: string[] = [];
    for (const file of files) {
      const rel = relative(SRC, file).split("\\").join("/");
      if (ALLOWED.has(rel)) continue;
      const source = stripComments(readFileSync(file, "utf8"));
      if (WRITE_PATTERN.test(source)) offenders.push(rel);
    }
    expect(
      offenders,
      offenders.length === 0
        ? ""
        : `These modules write line_items directly:\n  ${offenders.join("\n  ")}\n\n` +
            "line_items is a projection of the costing sheet. Describe the change " +
            "as sheet operations and call applySheetOpsToProject instead — a direct " +
            "write is invisible to the New Project form and is reverted by its next save.",
    ).toEqual([]);
  });

  it("the guard actually detects a direct write", () => {
    // Proves the pattern is not vacuous — the failure mode of a scan like
    // this is matching nothing at all and passing in perpetuity.
    expect(WRITE_PATTERN.test("await db.insert(lineItems).values(rows)")).toBe(
      true,
    );
    expect(
      WRITE_PATTERN.test("await db.update(lineItems).set({ qty: 2 })"),
    ).toBe(true);
    expect(
      WRITE_PATTERN.test("await db.delete(lineItems).where(eq(id, 1))"),
    ).toBe(true);
    // A read is not a write.
    expect(WRITE_PATTERN.test("await db.select().from(lineItems)")).toBe(false);
  });

  it("every allowed module still exists", () => {
    // A stale entry excuses nothing while looking like it does.
    const known = new Set(
      files.map((f) => relative(SRC, f).split("\\").join("/")),
    );
    const missing = [...ALLOWED].filter((rel) => !known.has(rel));
    expect(
      missing,
      `These modules are on the allow-list but no longer exist: ${missing.join(", ")}`,
    ).toEqual([]);
  });

  it("the Lumen line capabilities no longer write the table", () => {
    // The four that used to. Named explicitly, because the generic scan above
    // would also pass if somebody deleted them.
    for (const name of [
      "lineAdd",
      "lineRemove",
      "lineUpdate",
      "lineSetField",
    ]) {
      const source = stripComments(
        readFileSync(
          join(SRC, "services/ai/capabilities", `${name}.ts`),
          "utf8",
        ),
      );
      expect(
        WRITE_PATTERN.test(source),
        `${name} must not write line_items`,
      ).toBe(false);
      expect(
        source.includes("emitSheetOp"),
        `${name} must describe its change as a sheet operation`,
      ).toBe(true);
    }
  });

  it("the legacy wizard stays unreachable", () => {
    /**
     * `wizardService` is allowed to write `line_items` only because nothing
     * calls it. If it ever gains a caller it becomes a second writer with no
     * sheet behind it — a project it created could not be reopened in the
     * form — so this fails and forces the decision.
     */
    const callers: string[] = [];
    for (const file of files) {
      const rel = relative(SRC, file).split("\\").join("/");
      if (rel === "services/db/wizardService.ts") continue;
      if (rel.startsWith("services/db/__tests__/")) continue;
      const source = stripComments(readFileSync(file, "utf8"));
      if (/\bbuildQuoteFromWizard\b/.test(source)) callers.push(rel);
    }
    expect(
      callers,
      `wizardService.buildQuoteFromWizard is now called from: ${callers.join(", ")}. ` +
        "It writes line_items directly with no costing sheet behind them, so a " +
        "project it creates cannot be reopened in the form. Route it through " +
        "applySheetOpsToProject or remove the caller.",
    ).toEqual([]);
  });

  it("lineItemService is gone", () => {
    // It was five unwhitelisted writers, one of which spread a client-supplied
    // Partial straight into .set() and could rewrite quoteId.
    const known = new Set(
      files.map((f) => relative(SRC, f).split("\\").join("/")),
    );
    expect(known.has("services/db/lineItemService.ts")).toBe(false);
  });
});
