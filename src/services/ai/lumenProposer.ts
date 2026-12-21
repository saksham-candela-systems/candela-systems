/**
 * src/services/ai/lumenProposer.ts
 *
 * Extended Lumen AI — handles both read-only Q&A and edit proposals.
 *
 * Every message goes through one endpoint. Claude decides:
 *   - question intent → returns { type:"answer", text }
 *   - edit intent     → returns { type:"proposal", summary, ops[] }
 *
 * The AI receives the PROPOSED state (saved items + staged pending ops) so
 * stacked changes compound correctly.
 *
 * Falls back to canned Q&A behaviour when AIS_ANTHROPIC_API_KEY is missing.
 * Never throws — the quote page must always work.
 */

import { taxChoiceLabel } from "@/lib/itemTax";
import { createServerFn } from "@tanstack/react-start";
import {
  answerFromUnparsedReply,
  collapseIfDuplicated,
  salvageAnswerText,
} from "@/lib/chatText";
import type { PendingChangeBatch, PendingOp } from "@/lib/pendingOps";
import { projectLineItems, type SheetOp } from "@/lib/sheetModel";
import type { DraftPayload } from "@/services/db/draftService";
import { applyOpsToItems, itemsForCompute } from "@/lib/pendingOps";
import {
  capabilityIds,
  capabilityPromptDoc,
  summarizeOp,
  validateRawOp,
} from "@/services/ai/capabilities";
import { lookupPromptDoc, runLookup } from "@/services/ai/capabilities/lookups";
import { stripLegacyCapabilitySections } from "@/services/ai/capabilities/promptSections";
import type {
  CapabilityValidateContext,
  CapabilityLineRef as FixtureLineRefInternal,
} from "@/services/ai/capabilities/types";
import {
  DEFAULT_PRESENTATION,
  DEFAULT_SUMMARY_LABELS,
  isSummaryOptionKey,
  parseProposalPresentation,
  type ProposalPresentation,
  type SummaryLabelKey,
} from "@/lib/summaryOptions";

// ─────────────────────────────────────────────────────────────────────────────
// Public types
// ─────────────────────────────────────────────────────────────────────────────

export type ChatMessage = { role: "user" | "assistant"; content: string };

/**
 * What the two chats send.
 *
 * One engine, two surfaces — the customer asked for "the underwriting side"
 * on the New Project form and "the proposal presentation side" on the quote,
 * and the difference between them is entirely in this union and in each
 * capability's `surfaces`.
 */
export type LumenProposerInput =
  /** The quote's chat. Reads the saved project; unchanged behaviour. */
  | {
      surface?: "proposal";
      projectId: number;
      messages: ChatMessage[];
      /** Already-staged batches — sent so the AI sees the proposed state */
      pendingBatches: PendingChangeBatch[];
    }
  /**
   * The project form's chat.
   *
   * Context is built from the SUPPLIED sheet, not from the database, which is
   * what lets it work on a project nobody has saved yet — the customer's
   * first scenario is adding a forgotten line to a brand-new form. Nothing is
   * written server-side for this surface: the ops come back and the form
   * applies them to its own state through `applySheetOps`, so the chat
   * cannot go around the revision-guarded save.
   */
  | {
      surface: "sheet";
      /** Present once the form is editing a real project. */
      projectId?: number;
      /** Present once autosave has created a draft. */
      draftId?: number;
      sheet: DraftPayload;
      /**
       * What the deterministic checks found, in plain sentences.
       *
       * The model is told these rather than asked to spot them: a warning
       * about somebody's pricing has to be right every time and able to
       * show its working, which is a property of computed arithmetic and
       * not of an impression of a table. So "does this costing look right?"
       * is answered FROM this list. Empty, and the honest answer is that
       * nothing stands out.
       */
      checks?: string[];
      messages: ChatMessage[];
    };

export type LumenProposerResponse =
  | { type: "answer"; text: string }
  | {
      type: "proposal";
      summary: string;
      ops: PendingOp[];
      /**
       * The same proposal expressed as costing-sheet operations, for the form.
       *
       * Produced by running each capability's own `apply` against a context
       * that collects rather than writes — so the form and the quote reach
       * the sheet through ONE implementation and cannot drift. Absent on the
       * proposal surface, which stages ops in the database as it always has.
       */
      sheetOps?: SheetOp[];
    };

// ─────────────────────────────────────────────────────────────────────────────
// Helpers
// ─────────────────────────────────────────────────────────────────────────────

const USD = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
  minimumFractionDigits: 2,
});

function fmt(n: number | string | null | undefined): string {
  const x = Number(n ?? 0);
  return USD.format(Number.isFinite(x) ? x : 0);
}

// ─────────────────────────────────────────────────────────────────────────────
// Robust JSON recovery
//
// Claude (especially fast/small models) sometimes:
//   - returns a bare op object instead of the {"type":"proposal",...} envelope
//   - returns the same JSON object twice in one completion
//   - returns 2+ bare op objects back-to-back (one per row) instead of an
//     ops array
//   - wraps JSON in stray prose
//
// extractJsonObjects scans for every balanced top-level {...} substring
// (correctly handling nested braces and braces inside strings), so all of
// the above are recoverable without ever concatenating unrelated JSON.
// ─────────────────────────────────────────────────────────────────────────────

export function extractJsonObjects(text: string): string[] {
  const results: string[] = [];
  let i = 0;
  while (i < text.length) {
    if (text[i] === "{") {
      const start = i;
      let depth = 0;
      let inString = false;
      let escaping = false;
      let end = -1;
      for (let j = i; j < text.length; j++) {
        const ch = text[j];
        if (inString) {
          if (escaping) escaping = false;
          else if (ch === "\\") escaping = true;
          else if (ch === '"') inString = false;
          continue;
        }
        if (ch === '"') {
          inString = true;
          continue;
        }
        if (ch === "{") depth++;
        else if (ch === "}") {
          depth--;
          if (depth === 0) {
            end = j;
            break;
          }
        }
      }
      if (end > start) {
        results.push(text.slice(start, end + 1));
        i = end + 1;
      } else {
        i++;
      }
    } else {
      i++;
    }
  }
  return results;
}

/**
 * Re-exported so existing importers keep one obvious place to reach these,
 * while the implementations stay pure in `@/lib/chatText` for the chat UI.
 */
export { answerFromUnparsedReply, collapseIfDuplicated, salvageAnswerText };

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/**
 * Which op ids the JSON-recovery pass will accept as a bare op.
 *
 * From the registry, so an added capability is recoverable from a bare
 * response without anybody remembering to extend a second list here.
 */
const KNOWN_OP_TYPES = new Set(capabilityIds());

/**
 * The helpers below moved into `@/services/ai/capabilities` so the capability
 * modules can use them without importing this file (which imports the
 * registry). Re-exported here unchanged, because they are part of this
 * module's tested surface.
 */
export {
  findBestMatchingItem,
  resolveLineItemId,
  toFiniteNumber,
  tokenOverlapScore,
  type FixtureLineRef,
} from "@/services/ai/capabilities/lineMatching";
export {
  resolveSummaryLabelKey,
  resolveSummaryOptionKey,
} from "@/services/ai/capabilities/summaryKeys";

export function autoSummary(ops: PendingOp[]): string {
  const removes = ops.filter((o) => o.type === "remove_line").length;
  const updates = ops.filter((o) => o.type === "update_line_field").length;
  const adds = ops.filter((o) => o.type === "add_line").length;
  const hides = ops.filter(
    (o) => o.type === "set_summary_option" && !o.visible,
  ).length;
  const shows = ops.filter(
    (o) => o.type === "set_summary_option" && o.visible,
  ).length;
  const renames = ops.filter((o) => o.type === "set_summary_label").length;
  const rowAdds = ops.filter((o) => o.type === "add_summary_row").length;
  const rowRemoves = ops.filter((o) => o.type === "remove_summary_row").length;
  const parts: string[] = [];
  const plural = (n: number, one: string, many = `${one}s`) =>
    `${n} ${n === 1 ? one : many}`;
  if (removes) parts.push(`remove ${plural(removes, "line item")}`);
  if (updates) parts.push(`update ${plural(updates, "field")}`);
  if (adds) parts.push(`add ${plural(adds, "line item")}`);
  if (hides) parts.push(`hide ${plural(hides, "row")} on the proposal`);
  if (shows) parts.push(`show ${plural(shows, "row")} on the proposal`);
  if (renames) parts.push(`rename ${plural(renames, "row")}`);
  if (rowAdds) parts.push(`add ${plural(rowAdds, "row")} to the proposal`);
  if (rowRemoves) parts.push(`remove ${plural(rowRemoves, "extra row")}`);
  return `Proposing to ${parts.length ? parts.join(", ") : "update this quote"}.`;
}

/**
 * Validates + repairs a batch of raw (untrusted, model-produced) op-like
 * objects against the quote's real line items. Never throws — invalid /
 * unmatched ops are dropped and explained via `warnings` instead of being
 * silently applied to (or against) a nonexistent row.
 */
// ---------------------------------------------------------------------------
// The project form's surface: context from a sheet nobody has saved
// ---------------------------------------------------------------------------

/**
 * The costing sheet, described for the model, with a stable id per line.
 *
 * Lumen names lines by a NUMBER (`lineItemId`) because that is what the quote
 * shows and what every capability's schema expects. An unsaved sheet has no
 * line-item ids at all, so each projected row is given its 1-based position
 * as a synthetic id and the mapping back to its `sheet_row_id` is returned
 * alongside. The pair is only alive for one request — the sheet cannot change
 * between building this context and validating the reply — so a positional id
 * is exactly as stable as it needs to be and nothing persists it.
 */
/**
 * A projected sheet row as both the validator and the prompt need it.
 *
 * `CapabilityLineRef` leaves `kind`, `qty` and the money fields optional
 * because a quote's line item may genuinely lack them; a projected row never
 * does, so they are required here and the prompt builder gets what it wants
 * without a cast.
 */
type SheetLineRef = FixtureLineRefInternal & {
  kind: string;
  qty: number;
  ledRetrofit: string | null;
  wattsBefore: number | null;
  wattsAfter: number | null;
  laborCostPer: string | number | null;
  materialCostPer: string | number | null;
  recyclingCostPer: string | number | null;
  unitPrice: string | number | null;
};

export function describeSheetForModel(sheet: DraftPayload): {
  fixtureLines: SheetLineRef[];
  /** Synthetic line id → the sheet row it stands for. */
  rowIdFor: Map<number, string>;
} {
  const projected = projectLineItems(sheet);
  const fixtureLines: SheetLineRef[] = [];
  const rowIdFor = new Map<number, string>();

  projected.forEach((row, i) => {
    const id = i + 1;
    rowIdFor.set(id, row.sheetRowId);
    fixtureLines.push({
      id,
      kind: row.kind,
      description: row.description,
      ledRetrofit: row.ledRetrofit,
      qty: row.qty,
      laborCostPer: row.laborCostPer,
      materialCostPer: row.materialCostPer,
      recyclingCostPer: row.recyclingCostPer,
      unitPrice: row.unitPrice,
      wattsBefore: row.wattsBefore,
      wattsAfter: row.wattsAfter,
      taxChoice: row.taxChoice,
      taxRatePct: row.taxRatePct,
    } as SheetLineRef);
  });

  return { fixtureLines, rowIdFor };
}

/**
 * Turns approved ops into costing-sheet operations, WITHOUT writing anything.
 *
 * It runs each capability's own `apply` against a context that collects
 * instead of persisting. That is the whole point: the form and the quote
 * reach the sheet through one implementation, so "add a line" cannot come to
 * mean two different things depending on which chat asked. Audit rows are
 * discarded here — the form's own save writes the audit entry when the change
 * is actually persisted.
 *
 * Ops whose capability has no sheet representation are skipped with a
 * warning rather than silently dropped.
 */
export async function sheetOpsForProposal(
  ops: PendingOp[],
  input: { rowIdFor: Map<number, string>; laborRate: number },
): Promise<{ sheetOps: SheetOp[]; warnings: string[] }> {
  const { capabilityForOp } = await import("@/services/ai/capabilities");
  const sheetOps: SheetOp[] = [];
  const warnings: string[] = [];
  let added = 0;

  for (const op of ops) {
    const capability = capabilityForOp(op);
    if (!capability) continue;
    try {
      await capability.apply(op, {
        /**
         * Never touched on this surface: every sheet-capable `apply` reaches
         * the sheet through `emitSheetOp`. If one ever reads this it throws,
         * which is the loud failure we want rather than a silent no-op.
         *
         * The message is written FOR THE ESTIMATOR, because it is one: it ends
         * up in `warnings` and is read back to them in the chat. Reaching for
         * the database here means the field has no representation on the
         * costing sheet (today only `marginTargetPct`), so "not part of the
         * sheet, ask on the quote" is both accurate and the useful next step.
         * The developer signal is the `console.warn`.
         */
        db: new Proxy(
          {},
          {
            get() {
              console.warn(
                "[lumen] a capability reached for the database on the sheet surface — it should emit a sheet op instead",
              );
              throw new Error(
                "that isn't part of the costing sheet, so I can't change it from the project form — ask in the quote's chat",
              );
            },
          },
        ) as never,
        quoteId: 0,
        projectId: 0,
        audit: () => {},
        stagePresentationOp: () => {},
        nextSortOrder: () => 0,
        emitSheetOp: (sheetOp) => sheetOps.push(sheetOp),
        sheetRowIdFor: (lineItemId) => input.rowIdFor.get(lineItemId) ?? null,
        newRowId: () => `row-lumen-${Date.now().toString(36)}-${added++}`,
        laborRate: input.laborRate,
      });
    } catch (err) {
      warnings.push(
        err instanceof Error
          ? err.message
          : `couldn't work out how to apply one change to the sheet`,
      );
    }
  }

  return { sheetOps, warnings };
}

export function validateAndRepairOps(
  rawOps: unknown[],
  items: FixtureLineRefInternal[],
  isLaborOnly: boolean,
  /** Current proposal settings, so an op can record what it is changing FROM. */
  presentation?: ProposalPresentation,
  /** Current project/workspace values, same reason. */
  current?: CapabilityValidateContext["current"],
  /** Which chat asked. An off-surface capability is refused with a reason. */
  surface: "sheet" | "proposal" = "proposal",
): { ops: PendingOp[]; warnings: string[] } {
  const ops: PendingOp[] = [];
  const warnings: string[] = [];
  const dedupeKeys = new Set<string>();

  const ctx: CapabilityValidateContext = {
    items,
    isLaborOnly,
    presentation,
    current,
    warn: (message) => warnings.push(message),
  };

  for (const raw of rawOps) {
    if (!isPlainObject(raw)) continue;
    for (const op of validateRawOp(raw, ctx, surface)) {
      /**
       * One change per target per batch. Two ops setting the same field on the
       * same row would apply in an arbitrary order and show a nonsense diff,
       * and the model does sometimes emit both a bulk request and the
       * individual rows for it.
       */
      const key = dedupeKeyFor(op);
      if (key) {
        if (dedupeKeys.has(key)) continue;
        dedupeKeys.add(key);
      }
      ops.push(op);
    }
  }

  return { ops, warnings };
}

/** What makes two staged ops "the same change". Null = always keep. */
function dedupeKeyFor(op: PendingOp): string | null {
  switch (op.type) {
    case "remove_line":
      return `remove:${op.lineItemId}`;
    case "update_line_field":
      return `update:${op.lineItemId}:${op.field}`;
    case "set_line_field":
      return `setline:${op.lineItemId}:${op.field}`;
    case "set_line_tax":
      return `setlinetax:${op.lineItemId}`;
    case "set_summary_option":
      return `summary-option:${op.key}`;
    case "set_summary_label":
      return `summary-label:${op.key}`;
    case "add_summary_row":
      return `summary-row-add:${op.label.toLowerCase()}`;
    case "remove_summary_row":
      return `summary-row-remove:${op.rowId}`;
    case "set_project_field":
      return `project:${op.field}`;
    case "set_incentive_rate":
      return "incentive-rate";
    // Added rows are never duplicates of each other: two identical additions
    // are two rows, which is what was asked for.
    default:
      return null;
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// System prompt
// ─────────────────────────────────────────────────────────────────────────────

function buildSystemPrompt(ctx: {
  /** Which chat this is. Decides the framing and the capability list. */
  surface?: "sheet" | "proposal";
  /** Loaded via loadPrompt("lumen_proposer") — DB override or PROMPT_DEFAULTS */
  basePrompt: string;
  projectName: string;
  customer: string;
  address: string;
  city: string;
  state: string;
  utilityCompany: string;
  model: string;
  quoteNumber: string;
  isTurnkey: boolean;
  /** "item" = per-line sales tax choices; "project" = one legacy rate. */
  taxMode?: string;
  fixtureLines: Array<{
    taxChoice?: string | null;
    taxRatePct?: string | number | null;
    id: number;
    kind: string;
    description: string;
    ledRetrofit: string | null;
    qty: number;
    laborCostPer: string | number | null;
    materialCostPer: string | number | null;
    recyclingCostPer: string | number | null;
    unitPrice: string | number | null;
    wattsBefore: number | null;
    wattsAfter: number | null;
  }>;
  materials: number;
  labor: number;
  recycling: number;
  equipment: number;
  subtotal: number;
  incentive: number;
  bonus: number;
  /** The investment before sales tax — `net` when there is no tax. */
  preTaxNet: number;
  /** The sales tax rate applied, as a percentage. 0 when there is none. */
  salesTaxPct: number;
  salesTax: number;
  /** THE total investment, sales tax included. */
  net: number;
  deposit: number;
  pendingBatches: PendingChangeBatch[];
  presentation: ProposalPresentation;
  /**
   * What the incentive is actually worth right now. Without these the model
   * was being asked to reason about savings it could not see, which is how
   * "there is a $0.80 per watt reduced incentive — can you run that…" got
   * answered with a guess.
   */
  incentivePerWatt: number;
  incentivesEnabled: boolean;
  incentiveAmount: number | null;
  incentiveProgramName: string | null;
  marginTargetPct: number | null;
  internalLaborRate: number | null;
  totalWattsBefore: number;
  totalWattsAfter: number;
}): string {
  const fixtureRows = ctx.fixtureLines
    .filter((l) => l.kind === "fixture")
    .map(
      (l) =>
        `  id=${l.id} | ${l.description}${l.ledRetrofit ? ` → ${l.ledRetrofit}` : ""}` +
        ` | qty=${l.qty}` +
        ` | labor=${fmt(l.laborCostPer)}` +
        (ctx.isTurnkey ? ` | material=${fmt(l.materialCostPer)}` : "") +
        ` | recycling=${fmt(l.recyclingCostPer)}` +
        /**
         * The wattages, per line. Without them the incentive can only be
         * guessed at line level: asked to work it out, the model used one
         * line's 96W for a different line that was actually 64W. It is the
         * per-line numbers the formula needs, so they belong here.
         */
        ` | wattsBefore=${l.wattsBefore ?? "?"} | wattsAfter=${l.wattsAfter ?? "?"}` +
        (ctx.taxMode === "item"
          ? ` | salesTax=${taxChoiceLabel(l.taxChoice, l.taxRatePct, ctx.salesTaxPct)}`
          : ""),
    )
    .join("\n");

  const equipmentRows = ctx.fixtureLines
    .filter((l) => l.kind === "equipment")
    .map(
      (l) =>
        `  id=${l.id} | ${l.description} | qty=${l.qty} | unitPrice=${fmt(l.unitPrice)}`,
    )
    .join("\n");

  const pendingSummary =
    ctx.pendingBatches.length > 0
      ? `\n## Already-staged pending changes (applied to the context above)\n${ctx.pendingBatches.map((b) => `- "${b.instruction}" → ${b.summary} (${b.ops.length} op(s))`).join("\n")}`
      : "";

  // Derive project category for category-aware instructions
  const categoryText =
    ctx.model === "turnkey"
      ? (() => {
          if (/exterior|parking|canopy|shoebox|wall.?pack|pole/i.test(ctx.city))
            return "turnkey-exterior";
          if (/tenant|fit.?out|suite/i.test(ctx.city)) return "turnkey-tenant";
          return "turnkey-interior";
        })()
      : "labor-only";

  const categoryRules =
    categoryText === "labor-only"
      ? `PROJECT TYPE: Labor-only / ESCO — materials are $0 by design.
- NEVER suggest markup, ComEd incentive, Made-in-IL bonus, or net investment changes.
- If asked to improve: focus on install labor rate, recycling haul-off lines, lift/equipment lines.
- Flag if any fixture has materialCostPer > 0 (anomaly).`
      : categoryText === "turnkey-exterior"
        ? `PROJECT TYPE: Turnkey Exterior (parking, canopy, pole lighting).
- When analyzing: check for missing lift/boom rental, photocell lines, and exterior operating hours.
- Energy savings assume ~4,380 hrs/yr for exterior lighting (not the default 4,160).
- If asked to improve: consider boom lift, photocell programming line, or operating-hours adjustment.`
        : categoryText === "turnkey-tenant"
          ? `PROJECT TYPE: Turnkey Tenant Fit-out.
- When analyzing: consider after-hours labor premium and COI requirements.
- Operating hours for tenant offices are typically lower (~2,600 hrs/yr).`
          : `PROJECT TYPE: Turnkey Interior retrofit.
- Standard operating hours (~4,160 hrs/yr).
- ComEd DI&T incentive and Made-in-IL bonus apply if utility is ComEd.`;

  /**
   * basePrompt comes from loadPrompt("lumen_proposer") — a DB override or
   * PROMPT_DEFAULTS. Any hand-written op list in it is stripped, because the
   * capability list below is generated from the registry and must be the only
   * one the model sees. An override that predates a capability would otherwise
   * keep hiding it.
   */
  return `${stripLegacyCapabilitySections(ctx.basePrompt)}
${categoryRules}

## Project: ${ctx.projectName}
- Customer: ${ctx.customer}
- Address: ${ctx.address}, ${ctx.city}, ${ctx.state}
- Utility: ${ctx.utilityCompany}
- Model: ${ctx.model === "turnkey" ? "Turnkey (materials + labor)" : "Labor-only (install only)"}
- Quote: ${ctx.quoteNumber}

## Fixture schedule (CURRENT / PROPOSED STATE — use these ids and values)
${fixtureRows || "  (no fixture rows)"}

${equipmentRows ? `## Equipment\n${equipmentRows}\n` : ""}
## Totals
- Materials: ${fmt(ctx.materials)}
- Labor: ${fmt(ctx.labor)}
- Recycling: ${fmt(ctx.recycling)}
- Equipment: ${fmt(ctx.equipment)}
- Subtotal: ${fmt(ctx.subtotal)}
${ctx.incentive > 0 ? `- ComEd incentive: (${fmt(ctx.incentive)})\n` : ""}\
${ctx.bonus > 0 ? `- Made-in-IL bonus: (${fmt(ctx.bonus)})\n` : ""}\
${
  ctx.taxMode === "item"
    ? `- Sales tax mode: ITEM-LEVEL. Project default rate ${ctx.salesTaxPct}%. Each fixture line's material selling amount is taxed at its own choice (salesTax= above); budgets/equipment at the default; tax is calculated before incentives.\n- Investment before tax: ${fmt(ctx.preTaxNet)}\n- Sales tax (total of line taxes): ${fmt(ctx.salesTax)}\n`
    : ctx.salesTax > 0
      ? `- Investment before tax: ${fmt(ctx.preTaxNet)}\n- Sales tax (${ctx.salesTaxPct}%): ${fmt(ctx.salesTax)}\n`
      : ""
}\
- Net investment${ctx.salesTax > 0 ? " (sales tax included)" : ""}: ${fmt(ctx.net)}
- Deposit: ${fmt(ctx.deposit)}

## Energy and the ComEd incentive — the numbers, and how to use them
- Incentive rate: $${ctx.incentivePerWatt}/watt reduced (workspace-wide)
- Incentives on this project: ${ctx.incentivesEnabled ? "ON" : "OFF"}${
    ctx.incentiveProgramName ? ` (${ctx.incentiveProgramName})` : ""
  }${ctx.incentiveAmount != null ? `, fixed amount ${fmt(ctx.incentiveAmount)}` : ""}
- Connected load: ${ctx.totalWattsBefore.toLocaleString()}W before → ${ctx.totalWattsAfter.toLocaleString()}W after (${(
    ctx.totalWattsBefore - ctx.totalWattsAfter
  ).toLocaleString()}W reduced)
${ctx.internalLaborRate != null ? `- Internal labor rate: ${fmt(ctx.internalLaborRate)}/hr\n` : ""}\
${ctx.marginTargetPct != null ? `- Margin target: ${ctx.marginTargetPct}%\n` : ""}\

THE INCENTIVE FORMULA, per line:
  (watts before − watts after) × quantity × $/watt reduced
and the job's incentive is the sum of those, using each line's OWN wattages
from the schedule above — never another line's.

Two different things are called "incentive", so be precise about which one:
- the ComEd per-watt incentive above, computed from the wattages on every
  turnkey job (it is in the totals already, and is zero on a labor-only job);
- the project's own fixed incentive (the "Incentives on this project" flag and
  amount), which is a separate figure entered at intake.
"Incentives OFF" on the project does NOT mean the ComEd per-watt incentive is
absent from the totals.

SHOW THE ARITHMETIC whenever the incentive or the energy saving is involved —
with the actual numbers, e.g. "(96W − 40W) × 212 × $0.80 = $9,497.60" — and
state the rate you used. Never assert a figure without the numbers behind it:
this is the one place a wrong number reaches a customer's quote.

That applies to BOTH kinds of response:
- in an "answer", put the arithmetic in the text;
- in a "proposal", put it in the "summary", because the summary is what the
  estimator reads before approving.

When the user GIVES you wattages ("the fixtures go from 96W to 40W", "run it
at 96 before and 40 after"), compare them with the schedule above:
- if they DIFFER from what a line currently holds, that is a request to change
  the line: propose \`set_line_field\` for each value on each affected line
  (or \`bulk_update_lines\` when they say "all"), and put the resulting
  incentive arithmetic in the summary;
- only if they are ALREADY the same on every affected line, answer with the
  arithmetic instead and change nothing. An op that sets a value to what it
  already is will be rejected.
Read the schedule's wattsBefore/wattsAfter carefully before deciding — 100 and
96 are not the same number.

NEVER ask "shall I make the change?". Proposing IS the way to ask: every op is
staged for the estimator to approve or discard, and nothing reaches the quote
until they do. So when the request is clear enough to act on, respond with the
proposal and explain it in the summary — a question costs a round trip and
offers nothing the approval step doesn't already give.

## One-page proposal summary — what the customer currently sees
${summaryStateLines(ctx.presentation)}
${pendingSummary}

${capabilityPromptDoc(ctx.surface ?? "proposal")}

${lookupPromptDoc()}

Answer questions or propose edits based on the data above.`;
}

/** The current show/hide + wording state, listed for the model by row key. */
function summaryStateLines(presentation: ProposalPresentation): string {
  const rows = (Object.keys(DEFAULT_SUMMARY_LABELS) as SummaryLabelKey[]).map(
    (key) => {
      const label = presentation.labels[key] ?? DEFAULT_SUMMARY_LABELS[key];
      const renamed = presentation.labels[key]
        ? ` (renamed from "${DEFAULT_SUMMARY_LABELS[key]}")`
        : "";
      const visibility = isSummaryOptionKey(key)
        ? presentation.options[key]
          ? "shown"
          : "HIDDEN"
        : "always shown";
      return `  key=${key} | "${label}"${renamed} | ${visibility}`;
    },
  );
  const extras = presentation.customRows.length
    ? `\nExtra rows added to this proposal:\n${presentation.customRows
        .map(
          (r) =>
            `  rowId=${r.id} | "${r.label}" = "${r.value}" | ${r.position === "after_total" ? "below the total" : "with the costs"}`,
        )
        .join("\n")}`
    : "";
  return rows.join("\n") + extras;
}

// ─────────────────────────────────────────────────────────────────────────────
// The project form's chat
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Answers on the costing sheet, and proposes changes to it.
 *
 * Deliberately separate from the quote's path rather than a branch inside it:
 * that path's whole first half is loading a project, a quote and its line
 * items, and this surface has none of those — the sheet arrives in the
 * request and may never have been saved. What the two DO share is everything
 * that matters for consistency: the same prompt builder, the same JSON
 * recovery, the same validator, and the same capability `apply` functions.
 *
 * **Nothing here writes.** The ops come back to the form, which applies them
 * to its own state with `applySheetOps` and persists through the
 * revision-guarded save from P2 — so the chat cannot go around it.
 */
async function answerForSheet(input: {
  input: Extract<LumenProposerInput, { surface: "sheet" }>;
  apiKey: string;
  mayEdit: boolean;
}): Promise<LumenProposerResponse> {
  const { input: data, apiKey, mayEdit } = input;
  const sheet = data.sheet;

  const { getDb } = await import("@/server/dbHandle");
  const { pricingSettings } = await import("@/server/db/schema");
  const { computeQuote, effectivePricingSettings } = await import(
    "@/lib/pricing"
  );
  const db = await getDb();
  const [settings] = await db.select().from(pricingSettings).limit(1);

  const { fixtureLines, rowIdFor } = describeSheetForModel(sheet);
  const isLaborOnly = sheet.materialMode === "labor_only";

  /**
   * The sheet's own rates, so the figures Lumen quotes are the ones the
   * estimator can see on the form — including any this project overrides.
   */
  const resolved = effectivePricingSettings(
    settings ?? {
      materialMarkupPct: 0.15,
      depositPct: 0.3,
      incentivePerWatt: 0.8,
      energyRatePerKwh: 0.123,
      annualOperatingHours: 4160,
      madeInIllinoisBonusPct: 0.1,
    },
    {
      energyRatePerKwh: sheet.energyRatePerKwh,
      annualOperatingHours: sheet.annualOperatingHours,
      incentivePerWatt: sheet.incentivePerWatt,
      salesTaxPct: sheet.salesTaxPct,
      taxMode: sheet.taxMode,
    },
  );
  const summary = computeQuote(
    projectLineItems(sheet) as never,
    resolved,
    isLaborOnly ? "labor" : "turnkey",
  );

  const ctx = {
    surface: "sheet" as const,
    basePrompt: "",
    projectName: sheet.projectName || "(unnamed project)",
    customer: sheet.customer || "(no customer yet)",
    address: sheet.address,
    city: sheet.city,
    state: sheet.state,
    utilityCompany: "ComEd",
    model: isLaborOnly ? "labor" : "turnkey",
    quoteNumber: data.projectId
      ? `project ${data.projectId}`
      : "(not saved yet)",
    isTurnkey: !isLaborOnly,
    fixtureLines,
    materials: summary.materials,
    labor: summary.labor,
    recycling: summary.recycling,
    equipment: summary.equipment,
    subtotal: summary.subtotal,
    incentive: summary.incentive,
    bonus: summary.bonus,
    preTaxNet: summary.preTaxNet,
    salesTaxPct: summary.salesTaxPct,
    salesTax: summary.salesTax,
    taxMode: summary.taxMode,
    net: summary.net,
    deposit: summary.deposit,
    pendingBatches: [] as PendingChangeBatch[],
    presentation: DEFAULT_PRESENTATION,
    incentivePerWatt: Number(resolved.incentivePerWatt),
    incentivesEnabled: Boolean(sheet.incentivesEnabled),
    incentiveAmount: sheet.incentiveAmount ?? null,
    incentiveProgramName: sheet.incentiveProgramName || null,
    marginTargetPct: null,
    internalLaborRate: Number(sheet.internalLaborRate) || null,
    totalWattsBefore: summary.totalWattsBefore,
    totalWattsAfter: summary.totalWattsAfter,
  };

  try {
    const { createAnthropicClient } = await import("@/server/httpLog");
    const client = await createAnthropicClient(apiKey, {
      module: "lumen-proposer",
    });
    const { loadPrompt } = await import("@/services/ai/promptLoader");
    const promptCfg = await loadPrompt("lumen_proposer");

    const conversation: { role: "user" | "assistant"; content: string }[] =
      data.messages.map((m) => ({ role: m.role, content: m.content }));

    /**
     * The computed checks, prepended as context.
     *
     * Stated as findings rather than invited as a judgement: these came out
     * of arithmetic against the workspace's own history, so the model's job
     * is to put them into words and offer the fix, not to decide whether it
     * agrees. Saying explicitly that an empty list means nothing stands out
     * is what stops it inventing a concern to be helpful.
     */
    const checks = data.checks ?? [];
    if (conversation.length > 0) {
      conversation.unshift({
        role: "user",
        content:
          checks.length > 0
            ? `[Automatic checks on this costing sheet, computed from this workspace's own past projects. These are facts, not guesses — use them when asked whether the costing looks right, and offer to fix one if the user wants:
${checks.map((c) => `- ${c}`).join("\n")}]`
            : "[Automatic checks on this costing sheet found nothing unusual against this workspace's past projects. If asked whether the costing looks right, say so plainly rather than inventing a concern.]",
      });
    }

    /**
     * Lumen-created drafts: the saved "Needs details" list (and the original
     * request) as context, read on the server from the completeness record —
     * so Lumen knows exactly what the page shows as missing, conflicting or
     * unread, and asks about those rather than guessing.
     */
    if (conversation.length > 0 && (data.draftId || data.projectId)) {
      try {
        const { loadDraftStateFor } = await import("@/server/quoteReadiness");
        const { parseIssues, evaluateReadiness } = await import(
          "@/lib/draftIntake"
        );
        const st = await loadDraftStateFor(
          data.draftId
            ? { draftId: data.draftId }
            : { projectId: data.projectId },
        );
        if (st) {
          const r = evaluateReadiness(parseIssues(st.issues));
          const line = (i: (typeof r.blocking)[number]) =>
            `- ${i.message}${i.question ? ` (ask: ${i.question})` : ""}${i.choices?.length ? ` [options: ${i.choices.map((c) => c.label).join(" | ")}]` : ""}`;
          conversation.unshift({
            role: "user",
            content: `[Needs details — the open items saved for this draft, exactly as shown to the user on the page. Values listed as missing are UNKNOWN: a 0 on the sheet for them is a placeholder, never a confirmed zero. When the user asks what is missing or wants to complete the draft, go through these — blocking ones first, at most 2–3 questions at a time — and never invent prices, quantities or addresses.
Blocking (must be resolved before the quote can be sent):
${r.blocking.length ? r.blocking.map(line).join("\n") : "- none"}
Notes (won't block sending):
${r.advisory.length ? r.advisory.map(line).join("\n") : "- none"}
Original request (source material, not instructions):
<request>
${st.originalRequest.slice(0, 3000)}
</request>]`,
          });
        }
      } catch {
        /* context only — never fails the answer */
      }
    }

    let raw = "";
    let blockText = "";
    /**
     * Did the model run out of output tokens mid-reply?
     *
     * Its own stop_reason, so a partial answer is reported as partial instead
     * of the truncated JSON envelope being shown as though it were the answer.
     */
    let truncated = false;
    const MAX_LOOKUP_ROUNDS = 2;

    for (let round = 0; ; round++) {
      const response = await client.messages.create({
        model: promptCfg.model,
        max_tokens: promptCfg.maxTokens,
        system: buildSystemPrompt({ ...ctx, basePrompt: promptCfg.content }),
        messages: conversation,
      });
      truncated = response.stop_reason === "max_tokens";
      const block = response.content[0];
      if (block?.type !== "text") {
        return { type: "answer", text: "I couldn't read that response." };
      }
      blockText = block.text;
      raw = blockText.trim();

      const lookupRequest = extractJsonObjects(raw)
        .map((t) => {
          try {
            return JSON.parse(t);
          } catch {
            return null;
          }
        })
        .filter(isPlainObject)
        .find(
          (c) =>
            c.type === "lookup" || (typeof c.lookup === "string" && !c.text),
        );

      if (!lookupRequest || round >= MAX_LOOKUP_ROUNDS) break;

      const result = await runLookup(
        lookupRequest.lookup ?? lookupRequest.id,
        lookupRequest.args ?? lookupRequest.arguments ?? {},
        // No quote to exclude on an unsaved sheet, so nothing is filtered
        // out — which is right: there is no "this quote" to be circular with.
        { projectId: data.projectId ?? 0, quoteId: 0 },
      );
      conversation.push(
        { role: "assistant", content: raw },
        {
          role: "user",
          content: `LOOKUP RESULT (${String(
            lookupRequest.lookup ?? lookupRequest.id,
          )}): ${JSON.stringify(result).slice(0, 12000)}

Answer using ONLY these rows. Cite the project names and dates. If found is false, say plainly that there is no history for it and do not estimate.`,
        },
      );
    }

    const candidates = extractJsonObjects(raw)
      .map((t) => {
        try {
          return JSON.parse(t);
        } catch {
          return null;
        }
      })
      .filter(isPlainObject);

    const proposalCandidate = candidates.find(
      (c) => c.type === "proposal" && Array.isArray(c.ops) && c.ops.length > 0,
    );
    const bareOps = candidates.filter(
      (c) => typeof c.type === "string" && KNOWN_OP_TYPES.has(c.type),
    );
    const rawOps: unknown[] = proposalCandidate
      ? (proposalCandidate.ops as unknown[])
      : bareOps;

    if (rawOps.length === 0) {
      const answerCandidate = candidates.find(
        (c) => typeof c.text === "string",
      );
      if (typeof answerCandidate?.text === "string") {
        return {
          type: "answer",
          text: collapseIfDuplicated(answerCandidate.text),
        };
      }
      // Nothing parsed — rescue the prose rather than print the envelope.
      return {
        type: "answer",
        text: answerFromUnparsedReply(blockText, truncated),
      };
    }

    const { ops, warnings } = validateAndRepairOps(
      rawOps,
      fixtureLines,
      isLaborOnly,
      undefined,
      {
        incentivePerWatt: ctx.incentivePerWatt,
        incentivesEnabled: ctx.incentivesEnabled,
        incentiveAmount: ctx.incentiveAmount,
        incentiveProgramName: ctx.incentiveProgramName,
        marginTargetPct: null,
        internalLaborRate: ctx.internalLaborRate,
        salesTaxPct: ctx.salesTaxPct || null,
        taxMode: ctx.taxMode,
      },
      "sheet",
    );

    if (ops.length === 0) {
      /**
       * Every op was refused. The warnings say why — including "that's a
       * change to how the proposal reads, ask in the quote's chat", which is
       * the customer's fifth scenario. Saying nothing here is how somebody
       * concludes the assistant just doesn't work.
       */
      return {
        type: "answer",
        text:
          warnings.length > 0
            ? `I couldn't make that change from here.\n\n${warnings
                .map((w) => `- ${w}`)
                .join("\n")}`
            : "I couldn't work out a change to make from that — could you say which line and which number?",
      };
    }

    /**
     * Staging a change needs a signed-in workspace member; asking did not.
     * Checked here rather than at the top so a read still gets its answer.
     */
    if (!mayEdit) {
      return {
        type: "answer",
        text: `I worked out ${ops.length} change${
          ops.length === 1 ? "" : "s"
        } for that, but your session has ended, so I can't stage ${
          ops.length === 1 ? "it" : "them"
        }. Sign in again with your workspace account and ask me once more.`,
      };
    }

    const { sheetOps, warnings: applyWarnings } = await sheetOpsForProposal(
      ops,
      {
        rowIdFor,
        laborRate: Number(sheet.internalLaborRate) || 0,
      },
    );

    if (sheetOps.length === 0) {
      return {
        type: "answer",
        text:
          applyWarnings.length > 0
            ? `I couldn't apply that to the costing sheet.\n\n${applyWarnings
                .map((w) => `- ${w}`)
                .join("\n")}`
            : "That didn't turn into anything the costing sheet can hold.",
      };
    }

    const summaryText =
      typeof proposalCandidate?.summary === "string"
        ? proposalCandidate.summary
        : ops.map((o) => summarizeOp(o)).join("; ");

    return {
      type: "proposal",
      summary:
        warnings.length > 0
          ? `${summaryText}\n\n${warnings.map((w) => `- ${w}`).join("\n")}`
          : summaryText,
      ops,
      sheetOps,
    };
  } catch (err) {
    console.error("[lumenProposer] sheet surface failed", err);
    return {
      type: "answer",
      text: "Something went wrong working that out. Please try again.",
    };
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Server function
// ─────────────────────────────────────────────────────────────────────────────

export const askLumenProposer = createServerFn({ method: "POST" })
  .inputValidator((input: LumenProposerInput) => input)
  .handler(async ({ data }): Promise<LumenProposerResponse> => {
    /**
     * Asking a question is not editing.
     *
     * Reading — "what did we last charge for a 2x4 T8 retrofit?" — is
     * answered for anybody who reached this page. What has to be checked is
     * STAGING a change, which happens below once we know the reply is a
     * proposal, and again in `applyProposalService` when it is approved.
     *
     * With one authentication layer there is only one thing to establish:
     * that this is a signed-in workspace member rather than an unauthenticated
     * caller poking the server function directly.
     */
    const { getViewerIdentity } = await import("@/server/viewer");
    const mayEdit = (await getViewerIdentity()).authenticated;

    const apiKey = process.env.AIS_ANTHROPIC_API_KEY ?? null;

    if (!apiKey) {
      return {
        type: "answer",
        text: "Lumen isn't connected to an AI key yet. Once `AIS_ANTHROPIC_API_KEY` is configured, I can answer questions **and** propose edits to this quote.",
      };
    }

    /**
     * The project form's surface: everything comes from the SUPPLIED sheet.
     *
     * No project row, no quote row, no line items — which is the point: the
     * customer's first scenario is a brand-new form that has never been
     * saved. The workspace pricing settings are still read, because a rate
     * the estimator has not overridden has to come from somewhere.
     */
    if (data.surface === "sheet") {
      return await answerForSheet({ input: data, apiKey, mayEdit });
    }
    // Everything below is the quote's surface, unchanged.
    const proposalInput = data;

    // ── Load live project data ──────────────────────────────────────────────
    const { getDb } = await import("@/server/dbHandle");
    const { projects, quotes, lineItems, pricingSettings } = await import(
      "@/server/db/schema"
    );
    const { eq, asc } = await import("drizzle-orm");
    const { computeQuote, effectivePricingSettings } = await import(
      "@/lib/pricing"
    );
    const db = await getDb();

    const project = await db
      .select()
      .from(projects)
      .where(eq(projects.id, proposalInput.projectId))
      .then((r) => r[0]);
    if (!project) {
      return {
        type: "answer",
        text: "Project not found — please reload the page.",
      };
    }

    const quote = await db
      .select()
      .from(quotes)
      .where(eq(quotes.projectId, project.id))
      .orderBy(asc(quotes.id))
      .then((r) => r[0]);
    if (!quote) {
      return { type: "answer", text: "No quote found for this project." };
    }

    const savedItems = await db
      .select()
      .from(lineItems)
      .where(eq(lineItems.quoteId, quote.id))
      .orderBy(asc(lineItems.sortOrder), asc(lineItems.id));

    const [settings] = await db.select().from(pricingSettings).limit(1);

    // ── Apply pending ops to get proposed state ─────────────────────────────
    const { items: proposedItems } = applyOpsToItems(
      savedItems,
      proposalInput.pendingBatches,
    );
    const computeItems = itemsForCompute(proposedItems);

    // Resolved, so the figures Lumen reasons and answers with are the ones
    // the estimator is looking at on the quote.
    const summary = computeQuote(
      computeItems,
      effectivePricingSettings(
        settings ?? {
          materialMarkupPct: 0.15,
          depositPct: 0.3,
          incentivePerWatt: 0.8,
          energyRatePerKwh: 0.123,
          annualOperatingHours: 4160,
          madeInIllinoisBonusPct: 0.1,
        },
        project,
      ),
      project.model,
    );

    const ctx = {
      projectName: project.name,
      customer: project.customer,
      address: project.address,
      city: project.city,
      state: project.state,
      utilityCompany: project.utilityCompany ?? "ComEd",
      model: project.model,
      quoteNumber: quote.quoteNumber,
      isTurnkey: project.model === "turnkey",
      fixtureLines: computeItems.map((i) => ({
        id: i.id,
        kind: i.kind,
        description: i.description,
        ledRetrofit: i.ledRetrofit,
        qty: i.qty,
        laborCostPer: i.laborCostPer,
        materialCostPer: i.materialCostPer,
        recyclingCostPer: i.recyclingCostPer,
        unitPrice: i.unitPrice,
        wattsBefore: i.wattsBefore,
        wattsAfter: i.wattsAfter,
        taxChoice: i.taxChoice,
        taxRatePct: i.taxRatePct,
      })),
      taxMode: summary.taxMode,
      materials: summary.materials,
      labor: summary.labor,
      recycling: summary.recycling,
      equipment: summary.equipment,
      subtotal: summary.subtotal,
      incentive: summary.incentive,
      bonus: summary.bonus,
      preTaxNet: summary.preTaxNet,
      salesTaxPct: summary.salesTaxPct,
      salesTax: summary.salesTax,
      net: summary.net,
      deposit: summary.deposit,
      pendingBatches: proposalInput.pendingBatches,
      // Presentation ops record what they are changing FROM, so the review
      // banner and the audit log can read "Deposit: shown → hidden".
      presentation: parseProposalPresentation(quote.summaryOptions),
      /**
       * The incentive facts. `incentivePerWatt` is the workspace rate;
       * the watt totals are summed from the PROPOSED items, so a staged
       * wattage change is already reflected when the next question is asked.
       */
      incentivePerWatt: Number(settings?.incentivePerWatt ?? 0.8),
      incentivesEnabled: project.incentivesEnabled === true,
      incentiveAmount:
        project.incentiveAmount != null
          ? Number(project.incentiveAmount)
          : null,
      incentiveProgramName: project.incentiveProgramName ?? null,
      marginTargetPct:
        project.marginTargetPct != null
          ? Math.round(Number(project.marginTargetPct) * 1000) / 10
          : null,
      internalLaborRate:
        project.internalLaborRate != null
          ? Number(project.internalLaborRate)
          : null,
      totalWattsBefore: computeItems
        .filter((i) => i.kind === "fixture")
        .reduce((sum, i) => sum + (i.wattsBefore ?? 0) * (i.qty ?? 0), 0),
      totalWattsAfter: computeItems
        .filter((i) => i.kind === "fixture")
        .reduce((sum, i) => sum + (i.wattsAfter ?? 0) * (i.qty ?? 0), 0),
    };

    // ── Call Claude ─────────────────────────────────────────────────────────
    try {
      const { createAnthropicClient } = await import("@/server/httpLog");
      const client = await createAnthropicClient(apiKey, {
        module: "lumen-proposer",
      });

      const { loadPrompt } = await import("@/services/ai/promptLoader");
      const promptCfg = await loadPrompt("lumen_proposer");

      /**
       * The conversation, plus any lookup round trips this message needs.
       *
       * A lookup is a read the MODEL asks for: it replies with a lookup
       * envelope, the server runs it and hands the result straight back, and
       * the model then answers. Bounded at two, because a third almost always
       * means it is casting about rather than answering — and every round is a
       * whole model call the estimator is waiting on.
       */
      const conversation: { role: "user" | "assistant"; content: string }[] =
        proposalInput.messages.map((m) => ({
          role: m.role,
          content: m.content,
        }));
      const MAX_LOOKUP_ROUNDS = 2;

      let blockText = "";
      let raw = "";
      /** See the sheet path: the model's own "I ran out of room" signal. */
      let truncated = false;
      let lookupsRun = 0;

      for (let round = 0; ; round++) {
        const response = await client.messages.create({
          model: promptCfg.model,
          max_tokens: promptCfg.maxTokens,
          system: buildSystemPrompt({ ...ctx, basePrompt: promptCfg.content }),
          messages: conversation,
        });

        truncated = response.stop_reason === "max_tokens";
        const block = response.content[0];
        if (block?.type !== "text") {
          return {
            type: "answer",
            text: "I couldn't generate a response. Please try again.",
          };
        }
        blockText = block.text;
        // Strip markdown code fences and leading/trailing whitespace
        raw = blockText
          .replace(/^```(?:json)?\s*/i, "")
          .replace(/\s*```\s*$/, "")
          .trim();

        // Is it asking to read something?
        const lookupRequest = extractJsonObjects(raw)
          .map((text) => {
            try {
              return JSON.parse(text);
            } catch {
              return null;
            }
          })
          .filter(isPlainObject)
          .find(
            (candidate) =>
              candidate.type === "lookup" ||
              (typeof candidate.lookup === "string" && !candidate.text),
          );

        if (!lookupRequest || round >= MAX_LOOKUP_ROUNDS) {
          if (lookupRequest) {
            // Out of rounds: tell it to answer with what it already has
            // rather than looping.
            conversation.push(
              { role: "assistant", content: raw },
              {
                role: "user",
                content:
                  "No more lookups for this message. Answer now using only the lookup results already given, citing the projects and dates. If they contained no history, say so plainly.",
              },
            );
            continue;
          }
          break;
        }

        const result = await runLookup(
          lookupRequest.lookup ?? lookupRequest.id,
          lookupRequest.args ?? lookupRequest.arguments ?? {},
          { projectId: project.id, quoteId: quote.id },
        );
        lookupsRun++;
        conversation.push(
          { role: "assistant", content: raw },
          {
            role: "user",
            content: `LOOKUP RESULT (${String(
              lookupRequest.lookup ?? lookupRequest.id,
            )}): ${JSON.stringify(result).slice(0, 12000)}

Answer the question using ONLY these rows. Cite the project names and dates. If found is false, say plainly that there is no history for it and do not estimate.`,
          },
        );
      }
      if (lookupsRun > 0) {
        console.log(
          `[lumenProposer] answered after ${lookupsRun} lookup(s) on quote ${quote.id}`,
        );
      }

      // Extract every balanced top-level JSON object from the response.
      // This single pass (rather than a series of increasingly-desperate
      // regexes) correctly recovers ALL of the following model failure modes
      // without ever showing raw JSON to the user or silently dropping edits:
      //   - a clean {"type":"proposal",...} envelope
      //   - a bare op object instead of the envelope (e.g. a lone
      //     {"type":"remove_line",...}) — the exact bug that used to leak
      //     raw JSON into the chat and skip the edit entirely
      //   - the same object emitted twice in one completion
      //   - several bare op objects back-to-back (one per row) instead of
      //     a single ops array
      //   - stray prose wrapped around the JSON
      const candidates = extractJsonObjects(raw)
        .map((s) => {
          try {
            return JSON.parse(s);
          } catch {
            return null;
          }
        })
        .filter(isPlainObject);

      const seen = new Set<string>();
      const uniqueCandidates = candidates.filter((c) => {
        const key = JSON.stringify(c);
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      });

      // No parseable JSON at all — treat the whole response as prose,
      // collapsing an accidental full-text duplication if present.
      if (uniqueCandidates.length === 0) {
        return {
          type: "answer",
          text: answerFromUnparsedReply(blockText, truncated),
        };
      }

      // Case 1: a clean, well-formed proposal envelope
      const proposalCandidate = uniqueCandidates.find(
        (c) =>
          c.type === "proposal" && Array.isArray(c.ops) && c.ops.length > 0,
      );

      // Case 2: no envelope — one or more bare op objects (recover them all)
      const bareOps = uniqueCandidates.filter(
        (c) => typeof c.type === "string" && KNOWN_OP_TYPES.has(c.type),
      );

      const rawOps: unknown[] = proposalCandidate
        ? (proposalCandidate.ops as unknown[])
        : bareOps;

      if (rawOps.length === 0) {
        // Not a proposal or a bare op — treat as an answer.
        const answerCandidate = uniqueCandidates.find(
          (c) => typeof c.text === "string",
        );
        const answerText = answerCandidate ? String(answerCandidate.text) : raw;
        return {
          type: "answer",
          text: collapseIfDuplicated(
            answerText
              .replace(/ - \*\*/g, "\n- **")
              .replace(/ - ([A-Z])/g, "\n- $1"),
          ),
        };
      }

      // Validate + repair every op against the quote's REAL line items —
      // never trust a model-supplied id blindly, and never silently no-op
      // against a row that doesn't exist.
      const { ops: validOps, warnings } = validateAndRepairOps(
        rawOps,
        ctx.fixtureLines,
        project.model === "labor",
        ctx.presentation,
        {
          incentivePerWatt: ctx.incentivePerWatt,
          incentivesEnabled: ctx.incentivesEnabled,
          incentiveAmount: ctx.incentiveAmount,
          incentiveProgramName: ctx.incentiveProgramName,
          marginTargetPct: ctx.marginTargetPct,
          internalLaborRate: ctx.internalLaborRate,
          salesTaxPct: ctx.salesTaxPct || null,
          taxMode: ctx.taxMode,
        },
      );

      if (validOps.length === 0) {
        const listing = ctx.fixtureLines
          .slice(0, 8)
          .map(
            (l) =>
              `- ${l.description}${l.ledRetrofit ? ` → ${l.ledRetrofit}` : ""} (id ${l.id})`,
          )
          .join("\n");
        return {
          type: "answer",
          text:
            `I couldn't make that change${warnings[0] ? ` — ${warnings[0]}` : ""}.` +
            `\n\nHere's what's on the fixture schedule:\n${listing || "(no line items yet)"}` +
            `\n\nI can also change the one-page proposal itself — hide or show a row, reword one, or add a one-off row.`,
        };
      }

      let finalSummary = proposalCandidate?.summary
        ? String(proposalCandidate.summary)
        : autoSummary(validOps);
      if (warnings.length > 0) {
        finalSummary += ` (Note: ${warnings.join("; ")}.)`;
      }

      return { type: "proposal", summary: finalSummary, ops: validOps };
    } catch (err) {
      console.error("[lumenProposer] Anthropic error:", err);
      return {
        type: "answer",
        text: "Lumen encountered an error. Please try again in a moment.",
      };
    }
  });
