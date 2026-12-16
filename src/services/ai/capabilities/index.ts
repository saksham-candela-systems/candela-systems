/**
 * src/services/ai/capabilities/index.ts
 *
 * The registry: every edit Lumen can propose, in one list.
 *
 * Three things read this and nothing else:
 *   1. the validator — dispatches on `id`, runs the capability's own repair
 *      and then its schema, so an unknown id or an out-of-whitelist field is
 *      rejected identically to an unsupported op;
 *   2. the applier — dispatches on the staged op's `type`;
 *   3. the SYSTEM PROMPT — the capability list the model is given is
 *      generated from `promptDoc`.
 *
 * (3) is the point. The capability list used to be hand-written prose in the
 * prompt, and it drifted: on a call we told Todd that Lumen couldn't remove a
 * line when it had been able to for weeks, and this workspace's saved prompt
 * override still describes only three ops. Generated from the registry, what
 * the model is told it can do cannot disagree with what is implemented.
 *
 * Pure and client-safe: the capability modules import the database only
 * inside `apply`, so `pendingOps` can use `summarize` in the browser.
 */

import type { PendingOp } from "@/lib/pendingOps";
import type {
  Capability,
  CapabilitySurface,
  CapabilityValidateContext,
} from "./types";
import { LOOKUP_IDS } from "./lookupTypes";
import { addLine } from "./lineAdd";
import { updateLineField } from "./lineUpdate";
import { bulkUpdateLines } from "./bulkLines";
import { removeLine } from "./lineRemove";
import { setIncentiveRate } from "./incentiveRate";
import { setLineField } from "./lineSetField";
import { setLineTax } from "./lineTax";
import { setProjectField } from "./projectField";
import { addSummaryRow } from "./summaryRowAdd";
import { removeSummaryRow } from "./summaryRowRemove";
import { setSummaryLabel } from "./summaryLabel";
import { setSummaryOption } from "./summaryOption";

/**
 * Order matters only for the prompt: the model reads this list top to bottom,
 * so the everyday line edits come first and the workspace-wide setting last.
 */
export const CAPABILITIES: Capability[] = [
  updateLineField as Capability,
  setLineField as Capability,
  setLineTax as Capability,
  bulkUpdateLines,
  addLine as Capability,
  removeLine as Capability,
  setSummaryOption as Capability,
  setSummaryLabel as Capability,
  addSummaryRow as Capability,
  removeSummaryRow as Capability,
  setProjectField as Capability,
  setIncentiveRate as Capability,
];

/**
 * Is this id a READ rather than a change?
 *
 * Only the ids are known here: the lookups themselves live in the server-only
 * `./lookups` module (they touch the database). That asymmetry is the
 * guarantee the design wanted — this validator resolves ops from
 * `CAPABILITIES` alone, so no lookup can ever become a pending change.
 */
function isLookupId(value: unknown): boolean {
  return (
    typeof value === "string" &&
    (LOOKUP_IDS as readonly string[]).includes(value)
  );
}

const BY_ID = new Map(CAPABILITIES.map((c) => [c.id, c]));
/** Staged op type → the capability that applies it. */
const BY_STAGED_TYPE = new Map<string, Capability>();
for (const capability of CAPABILITIES) {
  for (const type of capability.stages) {
    // The first capability that stages a type owns applying it; `bulk` stages
    // types owned by others and must not take them over.
    if (!BY_STAGED_TYPE.has(type)) BY_STAGED_TYPE.set(type, capability);
  }
}

export function getCapability(id: unknown): Capability | undefined {
  return typeof id === "string" ? BY_ID.get(id) : undefined;
}

/** The capabilities offered in one chat. */
export function capabilitiesForSurface(
  surface: CapabilitySurface,
): Capability[] {
  return CAPABILITIES.filter((c) => c.surfaces.includes(surface));
}

/**
 * Where a capability CAN be used, in words, for the refusal message.
 *
 * "I can't do that here" is only half an answer; the useful half is where to
 * go instead, which is exactly what scenario 5 asks for — the form's chat
 * declining "hide the deposit row" and pointing at the quote.
 */
function surfaceName(surface: CapabilitySurface): string {
  return surface === "sheet" ? "the project form's chat" : "the quote's chat";
}

export function capabilityForOp(op: PendingOp): Capability | undefined {
  return BY_STAGED_TYPE.get(op.type);
}

/** Every id the model may use — also what the JSON recovery pass accepts. */
export function capabilityIds(): string[] {
  return CAPABILITIES.map((c) => c.id);
}

/** One line of plain English for a staged op, from its own capability. */
export function summarizeOp(op: PendingOp): string {
  const capability = BY_STAGED_TYPE.get(op.type);
  // An op type with no capability can only be data from a newer version; name
  // it rather than throwing inside a review banner.
  return capability
    ? capability.summarize(op)
    : `Apply ${op.type.replace(/_/g, " ")}`;
}

/**
 * Validates one raw, untrusted object from the model into zero or more staged
 * ops.
 *
 * The generic core: look the id up, let the capability repair what it can,
 * then hold every result to the capability's schema. A dropped op always
 * produces a warning — silence is how someone concludes the assistant
 * "couldn't do it" with no idea why.
 */
export function validateRawOp(
  raw: Record<string, unknown>,
  ctx: CapabilityValidateContext,
  /**
   * Which chat this came from. Defaults to the quote's, so every existing
   * caller and test keeps its behaviour unchanged.
   */
  surface: CapabilitySurface = "proposal",
): PendingOp[] {
  const capability = getCapability(raw.type);
  if (!capability) {
    /**
     * A lookup id arriving where an op belongs is a different mistake from an
     * unknown one, and worth naming: lookups READ. This is also the line that
     * guarantees a lookup can never produce a pending change — the validator
     * only ever resolves ids from `CAPABILITIES`.
     */
    if (isLookupId(raw.type) || isLookupId(raw.lookup)) {
      ctx.warn(
        `"${String(raw.type ?? raw.lookup)}" is something I look up, not something I change`,
      );
      return [];
    }
    if (typeof raw.type === "string") {
      ctx.warn(
        `I can't do "${raw.type.replace(/_/g, " ")}" yet — that isn't something I can change on a quote`,
      );
    }
    return [];
  }

  /**
   * On the wrong surface. Refused exactly as an unknown id is — the
   * whitelist is the boundary, and a capability silently working in a chat
   * it was never meant for is the same class of bug as one working that
   * shouldn't exist at all. The warning names the chat that CAN do it.
   */
  if (!capability.surfaces.includes(surface)) {
    const elsewhere = capability.surfaces.map(surfaceName).join(" or ");
    ctx.warn(
      `I can't do "${capability.id.replace(/_/g, " ")}" from here — that's ${
        capability.target === "proposal"
          ? "a change to how the proposal reads"
          : capability.target === "settings"
            ? "a workspace-wide setting"
            : "not something this chat handles"
      }. Ask in ${elsewhere}.`,
    );
    return [];
  }

  const repaired = capability.repair(raw, ctx);
  const valid: PendingOp[] = [];
  for (const op of repaired) {
    // A bulk request's expansions belong to other capabilities, so each op is
    // checked against the schema of whatever actually stages it.
    const owner = BY_STAGED_TYPE.get(op.type) ?? capability;
    const result = owner.schema.safeParse(op);
    if (result.success) {
      valid.push(result.data);
      continue;
    }
    ctx.warn(
      `dropped a ${op.type.replace(/_/g, " ")} change that didn't look right (${
        result.error.issues[0]?.message ?? "invalid shape"
      })`,
    );
  }
  return valid;
}

/**
 * The capability list for the system prompt.
 *
 * Generated, never hand-maintained. Grouped by what a capability changes so
 * the model can tell a pricing edit from a document edit from a workspace
 * setting — the distinction it gets wrong most often.
 */
export function capabilityPromptDoc(
  surface: CapabilitySurface = "proposal",
): string {
  const available = capabilitiesForSurface(surface);
  const groups: { target: Capability["target"]; heading: string }[] = [
    {
      target: "line",
      heading: "Line items — the fixture schedule and its numbers",
    },
    {
      target: "proposal",
      heading:
        "The one-page proposal — what the CUSTOMER reads. These never change a price.",
    },
    { target: "project", heading: "This project's own settings" },
    {
      target: "settings",
      heading: "Workspace settings — these affect EVERY quote, so say so",
    },
  ];

  const sections = groups
    .map(({ target, heading }) => {
      const entries = available.filter((c) => c.target === target);
      if (entries.length === 0) return "";
      return `### ${heading}\n\n${entries.map((c) => c.promptDoc).join("\n\n")}`;
    })
    .filter(Boolean);

  /**
   * The surface framing. The model is told what this chat is FOR before it
   * is told what it can do, because the commonest failure is not picking the
   * wrong op — it is answering a question the other chat should have.
   */
  const framing =
    surface === "sheet"
      ? `You are on the PROJECT FORM — the underwriting side. This chat is about
what the job COSTS: pricing, quantities, labour, material, wattage, energy and
incentive rates, and line items that have been forgotten. You are looking at
the costing sheet itself, which may not be saved yet.

You CANNOT change how the proposal looks — hiding a row, renaming one, adding
a one-off row to the customer's one-pager. If asked, say plainly that those
are changes to the proposal and belong in the quote's chat, then offer to help
with the costing instead.`
      : `You are on the QUOTE — the proposal side. This chat is about what the
CUSTOMER sees, and about the pricing behind it.

A pricing change you propose here updates the project form too: the costing
sheet owns pricing and the quote's line items are its projection. Say so when
it is relevant, so nobody expects to have to repeat the edit.`;

  return `## What I can change (${available.length} capabilities)

${framing}

Every op below is STAGED for the estimator to approve — nothing is applied
straight away. Use the exact "type" strings given.

${sections.join("\n\n")}`;
}

/**
 * The answer to "what can you do?", in prose, for the model to use verbatim.
 *
 * Also generated, because that question is precisely the one we got wrong out
 * loud.
 */
export function capabilitySummaryLine(
  surface: CapabilitySurface = "proposal",
): string {
  const available = capabilitiesForSurface(surface);
  const byTarget = (target: Capability["target"]) =>
    available.filter((c) => c.target === target).map((c) => c.id);
  return [
    ["line items", byTarget("line")],
    ["the one-page proposal", byTarget("proposal")],
    ["this project's settings", byTarget("project")],
    ["workspace settings", byTarget("settings")],
  ]
    .filter(([, ids]) => (ids as string[]).length > 0)
    .map(([label, ids]) => `${label} (${(ids as string[]).join(", ")})`)
    .join("; ");
}
