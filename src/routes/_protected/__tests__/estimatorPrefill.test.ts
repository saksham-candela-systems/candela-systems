/**
 * src/routes/_protected/__tests__/estimatorPrefill.test.ts
 *
 * A convenience default must not become a value the user cannot delete.
 *
 * ## Why this test exists
 *
 * The intake form prefills Estimator and Estimator email from the signed-in
 * user. The first version did it in two effects that depended on the very
 * fields they filled:
 *
 *   useEffect(() => {
 *     if (name && !estimatorName) setEstimatorName(name);
 *   }, [viewer, estimatorName, hydrating]);
 *
 * So clearing the field with Backspace set it to `""`, which re-ran the effect,
 * which saw it empty and typed the value straight back in. The field could not
 * be left blank by any sequence of keystrokes, and it looked like the input was
 * ignoring input.
 *
 * The fix is a ref: prefill happens once per form, and a form opened from a
 * draft or an existing project is never prefilled at all — a saved form is the
 * answer about these two fields, including when that answer is "blank".
 *
 * This is a source-reading guard because the defect is a dependency array
 * inside a 6,000-line route component. Reproducing it behaviourally would mean
 * mounting the whole form — and the regression is easy to reintroduce by
 * "fixing" a lint warning about an unused dependency, which is exactly the
 * change this file is here to fail.
 */

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const FORM = readFileSync(
  join(process.cwd(), "src", "routes", "_protected", "new-quote.tsx"),
  "utf8",
);

/** The dependency array of every `useEffect` in the form. */
function effectDependencies(): string[] {
  return [...FORM.matchAll(/useEffect\([\s\S]*?\}, \[([\s\S]*?)\]\);/g)].map(
    (m) => m[1].replace(/\s+/g, " ").trim(),
  );
}

/** The prefill effect, from its ref to its dependency array. */
function prefillBlock(): string {
  const start = FORM.indexOf("const estimatorPrefilled = useRef(");
  expect(start).toBeGreaterThan(-1);
  const end = FORM.indexOf("}, [viewer, hydrating]);", start);
  expect(end).toBeGreaterThan(start);
  return FORM.slice(start, end);
}

describe("the estimator prefill can be deleted", () => {
  it("still has the effect this guard is about", () => {
    // Without this, every assertion below could pass by matching nothing.
    expect(effectDependencies().length).toBeGreaterThan(5);
    expect(FORM).toContain("setEstimatorName");
    expect(FORM).toContain("setEstimatorEmail");
  });

  it("never re-runs because the field it fills is empty", () => {
    // The bug, stated exactly: an effect that watches the value it writes.
    for (const deps of effectDependencies()) {
      const names = deps.split(",").map((d) => d.trim());
      expect(names).not.toContain("estimatorName");
      expect(names).not.toContain("estimatorEmail");
    }
  });

  it("prefills at most once, guarded by a ref", () => {
    const block = prefillBlock();
    expect(block).toContain("if (hydrating || estimatorPrefilled.current)");
    expect(block).toContain("estimatorPrefilled.current = true;");
  });

  it("does not prefill a form opened from a draft or a project", () => {
    // A saved form already answers these two fields, and clearing one, letting
    // it save and reopening the form must not type it back in.
    expect(prefillBlock()).toMatch(
      /useRef\([\s\S]*Boolean\(draftIdParam\) \|\| Boolean\(projectIdParam\)/,
    );
  });

  it("only fills a field that is currently empty", () => {
    // Read through the functional form of setState, so filling a blank field
    // never requires depending on it.
    const block = prefillBlock();
    expect(block).toContain("setEstimatorName((current) => current || name)");
    expect(block).toContain("setEstimatorEmail((current) => current || email)");
  });

  it("saves an emptied field as blank rather than dropping the change", () => {
    // The other half of "I can't make it empty": the value has to survive the
    // trip to the server as null, not be quietly replaced by a fallback.
    expect(FORM).toContain("estimatorName: estimatorName.trim() || null");
    expect(FORM).toContain("estimatorEmail: estimatorEmail.trim() || null");
  });
});
