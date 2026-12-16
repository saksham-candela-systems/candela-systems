/**
 * src/services/db/__tests__/auditCoverage.test.ts
 *
 * Every path that changes a quote has to leave a history entry.
 *
 * These are source-reading guards, deliberately. The failure mode they catch
 * is a MISSING CALL inside a server function — and a missing call is exactly
 * what no mocked unit test can see: the function under test still returns the
 * right row, writes the right columns and passes every assertion about its
 * actual job, while quietly recording nothing. That is precisely how the bug
 * this file exists for survived so long:
 *
 *  - creating a project wrote no audit row at all, so the history began at
 *    the first edit;
 *  - the sheet write recorded ONE row per save reading "3 changes to the
 *    costing sheet", leaving `field`, `old_value` and `new_value` null.
 *
 * Both were invisible until somebody opened the panel on a real quote.
 *
 * Each guard is checked against the file with comments stripped, so the prose
 * explaining a rule cannot be mistaken for the code implementing it.
 */

import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const SRC = join(process.cwd(), "src");

/** Every `.ts`/`.tsx` under `src`, as paths relative to it. */
function sourceFiles(dir = SRC, out: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    const path = join(dir, entry);
    if (statSync(path).isDirectory()) {
      if (entry === "__tests__") continue;
      sourceFiles(path, out);
      continue;
    }
    if (/\.(ts|tsx)$/.test(entry)) out.push(path.slice(SRC.length + 1));
  }
  return out;
}

function read(relative: string): string {
  return (
    readFileSync(join(SRC, relative), "utf8")
      // Block comments, then line comments — see the note above.
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/^\s*\/\/.*$/gm, "")
  );
}

describe("creating a project opens its history", () => {
  const source = read("services/db/projectIntakeService.ts");

  it("builds the creation entries and writes them", () => {
    // Called, not merely imported — an unused import is exactly what a
    // half-removed call leaves behind.
    expect(source).toMatch(/projectCreationEntries\(/);
    expect(source).toMatch(/writeAuditChangeSet\(/);
  });

  it("records the opening total, not just the fact of creation", () => {
    // `recomputeQuoteTotals` returns the net so the entry can state it.
    // Without that the history's first entry omits the one figure anybody
    // comparing a quote against its original actually wants.
    expect(source).toMatch(/grandTotal[,:]/);
  });
});

describe("copying a project opens the copy's history", () => {
  const source = read("services/db/cloneProjectService.ts");

  it("says what it is a copy of", () => {
    expect(source).toMatch(/projectCreationEntries\(/);
    expect(source).toMatch(/copiedFrom:/);
    expect(source).toMatch(/writeAuditChangeSet\(/);
  });
});

describe("the sheet write derives its history from the before and after", () => {
  const source = read("services/db/sheetWriteService.ts");

  it("compares the two sheets rather than describing the operations", () => {
    expect(source).toContain("diffSheets(");
    expect(source).toContain("sheetChangeEntries(");
  });

  it("still writes one row when a save changed nothing", () => {
    // The revision moved, so this save will refuse somebody else's. That
    // refusal names whoever moved it by reading this table.
    expect(source).toContain("fallbackDescription");
  });

  it("does not take the acting user from the request body", () => {
    expect(source).not.toMatch(/userName:\s*data\./);
  });
});

describe("the two records the costing sheet does not own", () => {
  it("logs quote header changes, read before the write", () => {
    const source = read("services/db/quoteService.ts");
    expect(source).toContain("QUOTE_AUDIT_LABELS");
    expect(source).toMatch(/recordChangeEntries\(/);
    expect(source).toMatch(/writeAuditChangeSet\(/);
    // Read-before-write: "what it said before" must come from the database,
    // not from what the browser believed when the page was opened.
    const previousAt = source.indexOf("const [previous]");
    const updateAt = source.indexOf(".update(quotes)");
    expect(previousAt).toBeGreaterThan(-1);
    expect(previousAt).toBeLessThan(updateAt);
  });

  it("logs the customer details on the project the same way", () => {
    const source = read("services/db/projectService.ts");
    expect(source).toContain("PROJECT_AUDIT_LABELS");
    expect(source).toMatch(/recordChangeEntries\(/);
    const previousAt = source.indexOf("const [previous]");
    const updateAt = source.indexOf(".update(projects)");
    expect(previousAt).toBeGreaterThan(-1);
    expect(previousAt).toBeLessThan(updateAt);
  });
});

describe("there is one way to write history", () => {
  /**
   * Modules allowed to insert into `quote_audit_log` directly.
   *
   * Everything else goes through `@/server/auditLog`. A second writer is how
   * one save ended up with a vague row beside five detailed ones — and how
   * `writeManualAuditLog` came to let the BROWSER choose the before-and-after
   * that got recorded.
   */
  const ALLOWED = new Set([
    // The one generic writer.
    "server/auditLog.ts",
    // The sheet write, which owns the costing-sheet change-set and resolves
    // each entry's line item as it projects.
    "services/db/sheetWriteService.ts",
    // Lumen approvals: each capability records its own op as it applies it,
    // in the same change-set as the sheet write.
    "services/db/applyProposalService.ts",
    // An outcome is a decision about the quote, not a change to it — it
    // deliberately does not go through the sheet write (which would take a
    // version snapshot and re-project every line).
    "services/db/quoteOutcomeService.ts",
    // Fabricates a plausible history for the demo workspace.
    "services/db/demoSeedRunner.ts",
  ]);

  it("nothing else inserts audit rows", () => {
    const offenders = sourceFiles().filter(
      (file) =>
        !ALLOWED.has(file) &&
        /\.insert\(\s*quoteAuditLog\s*\)/.test(read(file)),
    );
    expect(offenders).toEqual([]);
  });

  it("the allow-list has no stale entries", async () => {
    const stale: string[] = [];
    for (const file of ALLOWED) {
      const source = read(file);
      if (
        !/\.insert\(\s*quoteAuditLog\s*\)/.test(source) &&
        !source.includes("quoteAuditLog")
      ) {
        stale.push(file);
      }
    }
    expect(stale).toEqual([]);
  });

  it("the browser-driven writer is gone and stays gone", () => {
    const offenders = sourceFiles().filter((file) =>
      read(file).includes("writeManualAuditLog"),
    );
    expect(offenders).toEqual([]);
  });
});
