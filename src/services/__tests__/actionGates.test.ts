/**
 * src/services/__tests__/actionGates.test.ts
 *
 * Every server function that changes data must either carry an access check or
 * be listed here with a written reason for being open.
 *
 * ## Why this test exists
 *
 * An audit of this app once found 112 server functions, **74 of them with no
 * access check at all**. None of that was a decision anybody made; each was a
 * function added without the question being asked, and nothing anywhere asked
 * it. So the question is asked here, mechanically: adding a mutating server
 * function fails the suite until somebody either gates it or writes down why
 * it is open.
 *
 * ## What "gated" means now
 *
 * One thing: `requireViewer` — you are a signed-in member of the AiSquared
 * workspace. The app used to have roles and a ten-permission catalogue, and
 * this test used to assert a matrix of which permission guarded what. That is
 * gone, and the check that survives is the one that always mattered: a server
 * function is reachable without the button, so being signed in has to be
 * established where the write happens.
 *
 * Two declared lists rather than one, for the same reason
 * `cloneProject.test.ts` needs two: "assert everything is gated or allowed"
 * passes trivially if the allow-list is a wildcard, so the allow-list is
 * exhaustive and a function missing from **both** is an error.
 *
 * Reads are deliberately out of scope: every signed-in member may read
 * everything, and the route guard already establishes that.
 */

import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const SERVICES = join(process.cwd(), "src", "services");

/** Anything that establishes who is calling. */
const GATES = [
  "requireViewer",
  // The one narrower gate in the app: AI prompts are AiSquared's, not the
  // workspace's. See `@/server/promptAccess`.
  "requireInternalPromptAdmin",
  // Identity-scoped rather than access-scoped: these resolve the caller for
  // attribution, or validate a caller-supplied storage key.
  "getCurrentUser",
  "getViewerIdentity",
  "checkUploadKey",
  // Dashboard research: `requireViewer` plus the owner key that scopes the
  // caller's own conversations. Checked to call `requireViewer` below.
  "requireResearchOwner",
  // `@/server/cellEdits` sessionActor: requireViewer underneath, returning
  // the session identity used for change history.
  "sessionActor",
];

/**
 * Mutating server functions that are deliberately open, each with the reason.
 *
 * Keep this short. A long allow-list is the same problem as no test.
 */
const OPEN_BY_DESIGN: Record<string, string> = {
  // ── Reachable without signing in, by definition ──────────────────────────
  signOut: "ending your own session cannot require being able to keep it",

  /**
   * ── Lumen's chat transcript ───────────────────────────────────────────────
   *
   * Writing a conversation is not editing a quote — asking "what did we last
   * charge for a 2x4 T8 retrofit?" is a read, and its transcript has to be
   * storable. What IS checked is staging a change, which `askLumenProposer`
   * establishes before it will propose one.
   */
  saveChatMessages:
    "a chat transcript; asking is a read, and staging a change is gated separately",
  clearChatHistory: "deletes your own conversation, never quote data",

  // ── The AI job queue: operational records, not customer data ─────────────
  runNextAnalysisJob:
    "the queue runner, driven by whichever browser is open; claims atomically",
  retryAnalysisJob: "re-runs a read of a document already attached",
  cancelAnalysisJob: "stops work in progress; destroys nothing",
  markAnalysisJobReviewed: "marks a job as seen by whoever is looking at it",
  deleteAnalysisJob:
    "removes a job record, never the document; the document's own delete is gated",
  deleteAnalysisJobsForFiles:
    "cleanup called by the gated document delete; a stranded job reports on a file nobody can find",
  clearFinishedAnalysisJobs: "clears finished job records only",

  // ── Append-only training data ────────────────────────────────────────────
  recordSuggestionDecision:
    "appends what the AI proposed and what was submitted; changes nothing a user sees",

  // ── Read-only AI answers ─────────────────────────────────────────────────
  askLumen:
    "answers questions about a quote; proposing a change goes through askLumenProposer, which is gated",

  // ── Your own unfinished form ─────────────────────────────────────────────
  discardDraftAttachment:
    "removes a file from your own draft; refuses a key belonging to a real project",
};

function sourceFiles(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    const path = join(dir, entry);
    if (statSync(path).isDirectory()) {
      if (entry === "__tests__") continue;
      sourceFiles(path, out);
      continue;
    }
    if (/\.(ts|tsx)$/.test(entry)) out.push(path);
  }
  return out;
}

type Fn = { name: string; file: string; method: string; body: string };

/**
 * Every `export const x = createServerFn(...)` under `src/services`, with its
 * body.
 *
 * Split on the declaration rather than brace-matched, because a body's braces
 * are nested and unbalanced-looking inside template literals; the next
 * declaration is an unambiguous boundary and this only needs the text.
 */
function serverFunctions(): Fn[] {
  const out: Fn[] = [];
  for (const file of sourceFiles(SERVICES)) {
    const src = readFileSync(file, "utf8");
    const parts = src.split(/\nexport const (\w+) = createServerFn/);
    for (let i = 1; i < parts.length - 1; i += 2) {
      const body = parts[i + 1];
      out.push({
        name: parts[i],
        file: file.slice(file.indexOf("src")),
        // The method sits in the `createServerFn({ ... })` argument, so it is
        // always within the first few dozen characters of the body.
        method: /method:\s*"POST"/.test(body.slice(0, 120)) ? "POST" : "GET",
        body,
      });
    }
  }
  return out;
}

const functions = serverFunctions();
const mutating = functions.filter((f) => f.method === "POST");

const isGated = (f: Fn) => GATES.some((gate) => f.body.includes(gate));

describe("the audit itself is sound", () => {
  it("finds the server functions", () => {
    // Guards the guard: a broken parser would make every assertion below pass
    // against an empty list, which is the failure mode that lets an ungated
    // action ship.
    expect(functions.length).toBeGreaterThan(80);
    expect(mutating.length).toBeGreaterThan(30);
  });

  it("recognises a gate and does not recognise its absence", () => {
    expect(isGated({ ...mutating[0], body: 'requireViewer("x")' })).toBe(true);
    expect(isGated({ ...mutating[0], body: "const x = 1;" })).toBe(false);
  });
});

describe("every action that changes data is gated or justified", () => {
  it("has no mutating server function that is neither", () => {
    const unaccounted = mutating
      .filter((f) => !isGated(f) && !(f.name in OPEN_BY_DESIGN))
      .map((f) => `${f.file} :: ${f.name}`);

    expect(
      unaccounted,
      "These change data with no access check. Add a requireViewer(...) " +
        "call, or add the name to OPEN_BY_DESIGN in this file with a one-line " +
        "reason it is safe to leave open.",
    ).toEqual([]);
  });

  /**
   * The other direction, which is what stops the allow-list quietly becoming a
   * wildcard: an entry that no longer matches anything is either a typo (so it
   * is excusing nothing, and some real function is unguarded) or a leftover
   * from a function that has since been gated or deleted.
   */
  it("has no stale entries in the allow-list", () => {
    const names = new Set(functions.map((f) => f.name));
    const stale = Object.keys(OPEN_BY_DESIGN).filter((n) => !names.has(n));
    expect(stale, "these allow-list entries match no server function").toEqual(
      [],
    );
  });

  it("does not excuse anything that is in fact gated", () => {
    // An entry for a gated function is misleading: it reads as "we decided
    // this is open" when the opposite is true.
    const contradictory = mutating
      .filter((f) => isGated(f) && f.name in OPEN_BY_DESIGN)
      .map((f) => f.name);
    expect(
      contradictory,
      "these are gated, so remove them from OPEN_BY_DESIGN",
    ).toEqual([]);
  });

  it("gives every allowed exception a real reason", () => {
    for (const [name, reason] of Object.entries(OPEN_BY_DESIGN)) {
      expect(reason.length, `${name} needs a proper reason`).toBeGreaterThan(
        20,
      );
    }
  });
});

describe("the app's one access level is applied where the work happens", () => {
  it("checks it across projects, quotes, lines, files and approvals", () => {
    // Spot-checks the tables that make up "the work", so a partial rollout —
    // say, quotes checked but the intake form left open — is caught.
    for (const name of [
      "createProject",
      "updateProject",
      "createProjectFromIntake",
      "updateProjectFromIntake",
      "cloneProject",
      "createQuote",
      "updateQuote",
      // The five `lineItemService` functions that used to appear here are
      // gone: `line_items` is a projection now, and the only way to change
      // one is a sheet operation. `lineItemWriters.test.ts` is what keeps it
      // that way — it fails if any module outside the three allowed ones
      // writes the table directly.
      "applySheetOpsFromClient",
      "applyAllProposals",
      "uploadAuditFile",
      "deleteAuditFile",
      "flagQuoteForApproval",
      "approveApproval",
      "savePricingSettings",
      "resetWorkspace",
      "sendQuoteEmail",
    ]) {
      const fn = mutating.find((f) => f.name === name);
      expect(fn, `${name} should exist`).toBeDefined();
      expect(
        (fn as Fn).body.includes("requireViewer("),
        `${name} must call requireViewer`,
      ).toBe(true);
    }
  });

  it("requireResearchOwner really is requireViewer underneath", () => {
    const src = readFileSync(
      join(process.cwd(), "src", "server", "researchOwner.ts"),
      "utf8",
    );
    expect(src).toMatch(/await requireViewer\(/);
  });

  it("has no role or permission vocabulary left in the services", () => {
    // The roles table and the permission catalogue are gone. A reintroduced
    // `requirePermission("…")` would be a second, invisible access model
    // resolving against something that no longer exists.
    const offenders = functions
      .filter((f) =>
        /requirePermission\(|requireTeamManage\(|requireQuoteEdit\(|getViewerAccess\(/.test(
          f.body,
        ),
      )
      .map((f) => `${f.file} :: ${f.name}`);
    expect(offenders, "use requireViewer instead").toEqual([]);
  });
});
