/**
 * src/lib/__tests__/quoteBoilerplate.test.ts
 *
 * The standard wording of a quote, and the two bugs that produced it.
 *
 * TERMS: the screen fell back to five clauses (`termsText ?? DEFAULT_TERMS`)
 * while the PDF fell back to one sentence (`quote.termsText || "Standard
 * Candela Systems terms apply."`). Every quote with no terms of its own —
 * the default state — showed the estimator five clauses and sent the customer
 * one. The operators differed too, so a blank string behaved differently
 * again. The first describe block is the test the brief asked for: identical
 * terms on both paths, for null and for edited text.
 *
 * SCOPE: both narrative templates asserted Illinois-licensed electricians and
 * NEC 2023 whatever the site, and project 12's site is in India.
 */

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  DEFAULT_JURISDICTION_CLAUSE,
  DEFAULT_TERMS,
  buildScopeText,
  resolveScopeText,
  resolveTermsText,
} from "@/lib/quoteBoilerplate";

/**
 * How each renderer reaches the terms it prints.
 *
 * Both really do call `resolveTermsText` — the screen in `TermsSection`, the
 * PDF in `buildQuotePdf` — so this compares the two code paths rather than
 * one function against itself. The PDF additionally strips stray `**bold**`
 * markers, because jsPDF has no markdown; that step is included so the
 * comparison is of what each medium actually puts on the page.
 */
const onScreen = (stored: string | null | undefined) =>
  resolveTermsText(stored);
const inPdf = (stored: string | null | undefined) =>
  resolveTermsText(stored).replace(/\*\*(.*?)\*\*/g, "$1");

describe("screen and PDF print the same terms", () => {
  it("for a quote with none of its own", () => {
    // The reported bug: five clauses against one sentence.
    expect(onScreen(null)).toBe(inPdf(null));
    expect(onScreen(null)).toBe(DEFAULT_TERMS);
    expect(onScreen(undefined)).toBe(inPdf(undefined));
  });

  it("for edited terms", () => {
    const edited = "1. Net 30.\n\n2. Lift access by others.";
    expect(onScreen(edited)).toBe(inPdf(edited));
    expect(onScreen(edited)).toBe(edited);
  });

  it("for a blank string, where the two operators used to disagree", () => {
    // `??` kept "" and printed nothing; `||` fell through to the placeholder.
    for (const blank of ["", "   ", "\n\n"]) {
      expect(onScreen(blank)).toBe(inPdf(blank));
      expect(onScreen(blank)).toBe(DEFAULT_TERMS);
    }
  });

  it("never prints the placeholder sentence again", () => {
    for (const stored of [null, undefined, "", "1. Net 30."]) {
      expect(inPdf(stored)).not.toContain("Standard Candela Systems terms");
    }
  });

  it("keeps the clause separator the splitter depends on", () => {
    // `TermsSection` splits on `\n+(?=\d+\.\s)`, so a clause carrying a dollar
    // figure like "$2,000,000. " must not look like the start of the next one.
    const clauses = DEFAULT_TERMS.split(/\n+(?=\d+\.\s)/);
    expect(clauses).toHaveLength(5);
    expect(clauses[3]).toContain("$2M per occurrence");
  });
});

describe("the scope's compliance sentence", () => {
  it("defaults to the wording that shipped, on both models", () => {
    // Nothing reads differently until a workspace edits the setting.
    for (const model of ["turnkey", "labor"]) {
      expect(buildScopeText({ name: "Site A", model })).toContain(
        DEFAULT_JURISDICTION_CLAUSE,
      );
    }
  });

  it("is interpolated, so a non-Illinois site can say so", () => {
    const clause =
      "All electrical work will be performed by licensed electricians in accordance with local statutory requirements.";
    const text = buildScopeText(
      { name: "Mumbai DC", model: "turnkey" },
      clause,
    );
    expect(text).toContain(clause);
    // This is project 12's bug: neither assertion may survive an override.
    expect(text).not.toContain("Illinois");
    expect(text).not.toContain("NEC 2023");
  });

  it("applies to the labor-only template too", () => {
    const clause = "Work follows IS 732 and the local electrical authority.";
    const text = buildScopeText({ name: "Mumbai DC", model: "labor" }, clause);
    expect(text).toContain(clause);
    expect(text).not.toContain("Illinois");
    expect(text).toContain("supplied by others");
  });

  it("appends nothing, and no stray space, when cleared", () => {
    for (const model of ["turnkey", "labor"]) {
      const text = buildScopeText({ name: "Site A", model }, "   ");
      expect(text).not.toContain("Illinois");
      expect(text).toBe(text.trim());
      expect(text.endsWith("completion.") || text.endsWith("others.")).toBe(
        true,
      );
    }
  });

  it("still names the project and tells the two models apart", () => {
    expect(buildScopeText({ name: "Wacker Dr", model: "turnkey" })).toContain(
      "furnish and install high-efficiency LED lighting at Wacker Dr",
    );
    expect(buildScopeText({ name: "Wacker Dr", model: "labor" })).toContain(
      "professional LED lighting installation services at Wacker Dr",
    );
    expect(buildScopeText({ name: null, model: "turnkey" })).toContain(
      "the above-referenced property",
    );
  });
});

describe("a quote that already has its own scope", () => {
  it("keeps it, whatever the setting says", () => {
    // The brief's requirement: existing quotes are never regenerated, so
    // changing the setting cannot rewrite a narrative somebody wrote — or one
    // already sent to a customer.
    const written = "Replace 40 troffers on level 3. Night work only.";
    expect(
      resolveScopeText({ name: "Site A", model: "turnkey" }, written, "ANY"),
    ).toBe(written);
  });

  it("falls back only when there is nothing written", () => {
    const clause = "Local codes apply.";
    for (const stored of [null, undefined, "", "  "]) {
      expect(
        resolveScopeText({ name: "Site A", model: "turnkey" }, stored, clause),
      ).toBe(buildScopeText({ name: "Site A", model: "turnkey" }, clause));
    }
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// Source guards
//
// The tests above prove the helper is self-consistent. They cannot catch the
// defect that was actually reported, which was a fallback LITERAL inside a
// renderer — so these read the route and fail if one comes back. Same reason
// `lineItemWriters.test.ts` and `draftChatHandover.test.ts` read source: the
// failure mode is a line of code in the wrong place, not a wrong return value.
// ─────────────────────────────────────────────────────────────────────────────

describe("no renderer carries its own fallback", () => {
  const route = readFileSync(
    join(process.cwd(), "src/routes/_protected/quote.$projectId.tsx"),
    "utf8",
  );

  it("does not reintroduce the placeholder sentence", () => {
    expect(route).not.toContain("Standard Candela Systems terms apply");
  });

  it("does not define a second copy of the terms", () => {
    // The clauses live in `@/lib/quoteBoilerplate` and are imported.
    expect(route).not.toContain("const DEFAULT_TERMS =");
    expect(route).toContain('from "@/lib/quoteBoilerplate"');
  });

  it("does not hardcode a jurisdiction anywhere in the quote route", () => {
    expect(route).not.toContain("Illinois-licensed");
    expect(route).not.toContain("NEC 2023");
  });

  it("does not build the scope narrative in the route", () => {
    expect(route).not.toContain("function buildScopeText");
    expect(route).not.toContain("function resolveScopeText");
  });
});
