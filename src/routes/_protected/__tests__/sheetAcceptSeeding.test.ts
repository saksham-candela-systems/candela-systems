/**
 * src/routes/_protected/__tests__/sheetAcceptSeeding.test.ts
 *
 * Accepting a Lumen proposal must not change the SHAPE of the sheet.
 *
 * ## Why this test exists
 *
 * `applyPayload` hands its second argument straight to `ensureSeededColumns`,
 * which reads a missing version as "saved at version 1" and tops the sheet up
 * with every column added to the model since. That is exactly right when
 * loading a stored draft or project, and exactly wrong afterwards: the sheet
 * already on screen IS the current model.
 *
 * Accepting a proposal used to pass `null`, so an estimator who had
 * deliberately removed a column — Notes, Watts before/after, Recycling — got it
 * silently reinstated by an unrelated pricing change, and got it back again if
 * they pressed Undo. Nothing failed, the sheet just quietly grew a column back.
 *
 * This is a source-reading guard rather than a behavioural test because the
 * defect is a wrong argument at one call site inside a route component. A test
 * that mounted the page would have to reproduce the whole form to reach the
 * line, and would still pass if the argument were wrong in a way the fixture
 * happened not to notice.
 */

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const FORM = readFileSync(
  join(process.cwd(), "src", "routes", "_protected", "new-quote.tsx"),
  "utf8",
);

/** Every `applyPayload(...)` call in the form, with its arguments. */
function applyPayloadCalls(): string[] {
  return [...FORM.matchAll(/applyPayload\(([\s\S]*?)\);/g)].map((m) =>
    m[1].trim(),
  );
}

describe("accepting a proposal leaves the sheet's columns alone", () => {
  /**
   * The accept path, as source.
   *
   * It is `applyStaged` now rather than `acceptStaged`: accepting ONE change
   * out of a proposal goes through the same code as accepting all of them, so
   * the seeding argument this guard is about is written once. `acceptStaged`
   * survives as the "all of it" caller.
   */
  function acceptSource(): string {
    const start = FORM.indexOf("const applyStaged = useCallback");
    const end = FORM.indexOf("const discardStaged = useCallback");
    expect(start, "applyStaged").toBeGreaterThan(-1);
    expect(end, "discardStaged").toBeGreaterThan(start);
    return FORM.slice(start, end);
  }

  it("has the call sites this guard is about", () => {
    // If applyPayload is renamed or the accept path stops using it, the
    // assertions below would pass by matching nothing at all.
    const calls = applyPayloadCalls();
    expect(calls.length).toBeGreaterThanOrEqual(3);
    expect(FORM).toContain("const applyStaged = useCallback");
    expect(FORM).toContain("const acceptStaged = useCallback");
    expect(acceptSource().length).toBeGreaterThan(0);
  });

  it("never asks for a version-1 top-up", () => {
    // `null` is the bug: it means "this sheet predates every optional column",
    // which is true of a stored payload and never true of the live form.
    for (const args of applyPayloadCalls()) {
      expect(args).not.toMatch(/,\s*null\s*$/);
    }
  });

  it("accepts and undoes at the current payload version", () => {
    const accept = acceptSource();
    // `take` is the selected ops — every op when accepting all, one when
    // accepting a single change. Either way it is the live sheet being
    // written, so the version argument below is the thing that matters.
    expect(accept).toContain("applySheetOps(draftPayload, take)");
    // The accept itself...
    expect(accept).toMatch(
      /applySheetOps\(draftPayload, take\),\s*DRAFT_PAYLOAD_VERSION,?\s*\)/,
    );
    // ...and the undo inside its toast, which restores the snapshot and would
    // otherwise re-seed the columns a second time.
    expect(accept).toContain(
      "applyPayload(beforeAccept.current, DRAFT_PAYLOAD_VERSION)",
    );
  });

  it("still passes the STORED version when loading a draft or project", () => {
    // The opposite mistake: pinning hydration to the current version would
    // stop an old sheet ever picking up a column added since it was saved.
    expect(FORM).toContain(
      "applyPayload(result.payload, result.payloadVersion)",
    );
    expect(FORM).toContain(
      "applyPayload(result.snapshot, result.snapshotVersion)",
    );
  });

  it("offers only one undo at a time", () => {
    // One snapshot, so one offer. Two stacked toasts would both promise to
    // put the sheet "back the way it was", and the older one would be lying.
    // Accepting changes one at a time makes this sharper, not looser: four
    // single accepts must still leave exactly one live Undo.
    expect(acceptSource()).toMatch(/id:\s*"lumen-sheet-accept"/);
  });
});
