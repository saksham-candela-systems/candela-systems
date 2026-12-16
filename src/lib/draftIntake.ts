/**
 * src/lib/draftIntake.ts
 *
 * The Lumen draft-quote flow's pure core, shared by server and client.
 *
 *   combineEvidence   prompt extraction + document readings → one intake,
 *                     keeping contradictions as conflicts (never silently
 *                     picking one) unless the supervisor said which source
 *                     to use.
 *   collectDraftIssues  the durable, structured list of what is missing,
 *                     conflicting, invalid or unread — saved with the quote.
 *   evaluateReadiness the ONE readiness rule: used by the draft page and by
 *                     every send/finalize path on the server.
 *   introMessage / questionsMessage  what Lumen says, generated from saved
 *                     facts and issues (deterministic).
 *   pickIssueForReply / opsForAnswer  map a clear reply to one of Lumen's own
 *                     questions onto validated sheet operations.
 *   resolveByEdit     manual edits resolve the issues they answer.
 *
 * Two separate validations: creating an INTERNAL draft needs only an
 * authorised, confirmed, well-formed request; SENDING needs no open blocking
 * issue. Only the second lives here.
 */

import type { SheetOp } from "@/lib/sheetModel";
import {
  type QuickQuoteIntake,
  type QuickQuoteLine,
  laborHoursValue,
} from "@/lib/quickQuote";
import type {
  UploadDecisions,
  UploadLine,
  UploadReading,
} from "@/lib/quickQuoteUpload";
import { applyUpload, planUpload } from "@/lib/quickQuoteUpload";
import type { DraftPayload } from "@/services/db/draftService";

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export type Provenance = {
  source: "prompt" | "context" | "attachment";
  attachmentId?: string;
  filename?: string;
  /** Page, sheet/cell or row reference when the reader gives one. */
  ref?: string;
};

export type IssueTarget =
  | {
      type: "sheet";
      field:
        | "customer"
        | "projectName"
        | "address"
        | "city"
        | "state"
        | "materialMode"
        | "salesTaxPct"
        | "internalLaborRate";
    }
  | {
      type: "row";
      rowId: string;
      field:
        | "qty"
        | "materialCost"
        | "laborMinutes"
        | "laborPerFixture"
        | "miscCost";
      /** laborMinutes only: minutes on the sheet per stated minute. */
      scale?: number;
    }
  | { type: "markup" }
  | { type: "none" };

export type IssueChoice = { label: string; value: string | number };

export type DraftIssue = {
  id: string;
  kind:
    | "missing"
    | "conflict"
    | "invalid"
    | "unreadable"
    | "unresolved_reference"
    | "question"
    | "notice";
  severity: "blocking" | "advisory";
  /** True when a complete price can't be calculated until this is resolved. */
  affectsPrice: boolean;
  /** Short noun phrase: "the project address". */
  label: string;
  message: string;
  question: string;
  target: IssueTarget;
  answer:
    | "text"
    | "money"
    | "integer"
    | "percent"
    | "minutes"
    | "choice"
    | "none";
  choices?: IssueChoice[];
  provenance?: Provenance[];
  status: "open" | "resolved";
  resolvedAt?: string;
  resolution?: string;
};

export type AttachmentOutcome = {
  id: string;
  filename: string;
  status: "read" | "partial" | "failed";
  error?: string | null;
  /** Sections, pages, sheets or rows the reader left out. */
  omitted?: string[];
  /** Outlook attachments the .msg reader does not open. */
  unreadEmailAttachments?: string[];
  /** Values the reader couldn't make out (e.g. unclear handwriting). */
  unclear?: string[];
};

export type EvidenceReading = {
  attachmentId: string;
  filename: string;
  reading: UploadReading;
};

export type EvidenceConflict = {
  key: string;
  label: string;
  /** Kept on the draft until the supervisor chooses. */
  current: {
    display: string;
    value: string | number | null;
    provenance: Provenance;
  };
  other: {
    display: string;
    value: string | number | null;
    provenance: Provenance;
  };
  lineId?: string;
  field: "quantity" | "material" | "labor" | "customer" | "location" | "scope";
};

// ---------------------------------------------------------------------------
// Evidence reconciliation
// ---------------------------------------------------------------------------

const money = (n: number) =>
  `$${n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const lineName = (
  l: { product?: string | null; existingFixture?: string | null },
  i: number,
) => l.product || l.existingFixture || `Line ${i + 1}`;

/**
 * Which source the supervisor told us to trust, per kind of fact. "Use the
 * attached supplier prices and handwritten counts" → documents win prices
 * and quantities. Only an explicit instruction counts.
 */
export function sourcePreference(request: string): {
  prices: "document" | null;
  quantities: "document" | null;
} {
  const t = request.toLowerCase();
  const doc =
    /\b(attached|attachment|supplier|vendor|document|spreadsheet|sheet|notes?|handwritten|photo|scan|file|pdf|quote from)\b/;
  const use = /\b(use|take|go with|go by|from|per|according to|based on)\b/;
  const prices =
    /\b(prices?|pricing|costs?|rates?)\b/.test(t) && doc.test(t) && use.test(t)
      ? ("document" as const)
      : null;
  const quantities =
    /\b(counts?|quantit(?:y|ies)|qty|numbers of fixtures)\b/.test(t) &&
    doc.test(t) &&
    use.test(t)
      ? ("document" as const)
      : null;
  return { prices, quantities };
}

function provOf(
  l: QuickQuoteLine | undefined,
  field: "quantity" | "material" | "labor",
): Provenance {
  const up =
    field === "quantity"
      ? l?.quantitySource === "upload"
        ? l.upload
        : undefined
      : l?.[field].source === "upload"
        ? (l[field].upload ?? l.upload)
        : undefined;
  return up
    ? {
        source: "attachment",
        attachmentId: up.attachmentId,
        filename: up.filename,
      }
    : { source: "prompt" };
}

const perFixtureOf = (c: QuickQuoteLine["material"]): number | null =>
  c.amount !== null &&
  (c.unit === "per_fixture" || c.unit === "unknown" || c.unit === null)
    ? c.amount
    : null;

/**
 * Prompt facts first, then each readable document in order. A document fills
 * what is unknown; where it contradicts a known value the known value stays
 * on the draft and the contradiction becomes a conflict — unless the request
 * explicitly says to use the documents for that kind of fact.
 */
export function combineEvidence(
  promptIntake: QuickQuoteIntake,
  readings: EvidenceReading[],
  request: string,
): { intake: QuickQuoteIntake; conflicts: EvidenceConflict[] } {
  const pref = sourcePreference(request);
  let intake = promptIntake;
  const conflicts: EvidenceConflict[] = [];
  for (const r of readings) {
    if (r.reading.failed) continue;
    const origin = { attachmentId: r.attachmentId, filename: r.filename };
    const plan = planUpload(intake, r.reading, origin);
    const decisions: UploadDecisions = { conflicts: {}, skip: [] };
    const docProv: Provenance = {
      source: "attachment",
      attachmentId: r.attachmentId,
      filename: r.filename,
    };
    for (const c of plan.fields.conflicts) {
      const field = c.key.replace("field:", "") as
        | "customer"
        | "location"
        | "scope";
      conflicts.push({
        key: `${r.attachmentId}:${c.key}`,
        label: c.label,
        field,
        current: {
          display: c.current,
          value: field === "scope" ? intake.scope.value : intake[field].value,
          provenance:
            field !== "scope" && intake[field].upload
              ? {
                  source: "attachment",
                  attachmentId: intake[field].upload?.attachmentId,
                  filename: intake[field].upload?.filename,
                }
              : { source: "prompt" },
        },
        other: {
          display: c.fromDocument,
          value: field === "scope" ? r.reading.scope : r.reading[field],
          provenance: docProv,
        },
      });
    }
    for (const a of plan.lines) {
      const u = r.reading.lines.find((x) => x.key === a.key) as UploadLine;
      const target = intake.lines.find((l) => l.id === a.targetId);
      for (const c of a.conflicts) {
        const field = c.key.split(":").pop() as
          | "quantity"
          | "material"
          | "labor";
        const wantsDoc =
          field === "quantity"
            ? pref.quantities === "document"
            : pref.prices === "document";
        if (wantsDoc) {
          decisions.conflicts[c.key] = "document";
          continue;
        }
        const docValue =
          field === "quantity"
            ? u.quantity
            : field === "material"
              ? u.materialPerFixture
              : u.laborPerFixture;
        const curValue =
          field === "quantity"
            ? (target?.quantity ?? null)
            : target
              ? perFixtureOf(target[field])
              : null;
        conflicts.push({
          key: `${r.attachmentId}:${c.key}`,
          label: c.label,
          field,
          lineId: a.targetId ?? undefined,
          current: {
            display: c.current,
            value: curValue,
            provenance: provOf(target, field),
          },
          other: {
            display: c.fromDocument,
            value: docValue,
            provenance: docProv,
          },
        });
      }
    }
    for (const a of plan.costs) {
      for (const c of a.conflicts) {
        if (pref.prices === "document") decisions.conflicts[c.key] = "document";
        else
          conflicts.push({
            key: `${r.attachmentId}:${c.key}`,
            label: c.label,
            field: "material",
            current: {
              display: c.current,
              value: null,
              provenance: { source: "prompt" },
            },
            other: {
              display: c.fromDocument,
              value: null,
              provenance: docProv,
            },
          });
      }
    }
    intake = applyUpload(intake, r.reading, origin, decisions);
  }
  return { intake, conflicts };
}

// ---------------------------------------------------------------------------
// Issues
// ---------------------------------------------------------------------------

export const rowIdFor = (index: number) => `qq-row-${index}`;

export type IssueContext = {
  intake: QuickQuoteIntake;
  conflicts: EvidenceConflict[];
  attachments: AttachmentOutcome[];
  aiConfigured: boolean;
  extractionError: string | null;
  /** The labor rate the sheet stores labor minutes against. */
  laborRate: number;
  /** A prior quote the supervisor mentioned that nothing resolved. */
  unresolvedReference?: string | null;
};

function issue(p: Omit<DraftIssue, "status">): DraftIssue {
  return { ...p, status: "open" };
}

/** " (the pasted text reads as $52 or $523)" when a cell had several readings. */
function readAs(
  l: QuickQuoteIntake["lines"][number],
  f: "material" | "labor" | "misc" | "quantity",
): string {
  const ev = l.evidence?.[f];
  if (!ev?.candidates?.length) return "";
  const fmt = (v: number) => (f === "quantity" ? String(v) : money(v));
  return ` (the run-together text “${ev.raw}” in ${ev.ref} reads as ${ev.candidates.map(fmt).join(" or ")})`;
}

function moneyChoices(
  l: QuickQuoteIntake["lines"][number],
  f: "material" | "labor" | "misc",
): { choices?: IssueChoice[] } {
  const c = l.evidence?.[f]?.candidates;
  return c?.length
    ? {
        choices: c.map((v) => ({ label: `${money(v)} per fixture`, value: v })),
      }
    : {};
}

export function collectDraftIssues(ctx: IssueContext): DraftIssue[] {
  const { intake } = ctx;
  const out: DraftIssue[] = [];
  const turnkey = intake.scope.value !== "labor_only";

  if (!intake.customer.value)
    out.push(
      issue({
        id: "field:customer",
        kind: "missing",
        severity: "blocking",
        affectsPrice: false,
        label: "the customer name",
        message: "Customer not provided",
        question: "Who is the customer for this job?",
        target: { type: "sheet", field: "customer" },
        answer: "text",
      }),
    );
  if (!intake.projectName.value)
    out.push(
      issue({
        id: "field:projectName",
        kind: "missing",
        severity: "advisory",
        affectsPrice: false,
        label: "a project name",
        message:
          "Project name not provided — the draft uses a placeholder title",
        question: "What should this project be called?",
        target: { type: "sheet", field: "projectName" },
        answer: "text",
      }),
    );
  const hasAddress =
    !!intake.project?.address?.value ||
    /^\s*\d+\s+\S/.test(intake.location.value ?? "");
  if (!hasAddress)
    out.push(
      issue({
        id: "field:address",
        kind: "missing",
        severity: "blocking",
        affectsPrice: false,
        label: "the project address",
        message: intake.location.value
          ? `Street address not provided (location given: ${intake.location.value})`
          : "Project address not provided",
        question: "What is the project address?",
        target: { type: "sheet", field: "address" },
        answer: "text",
      }),
    );
  if (!intake.scope.value)
    out.push(
      issue({
        id: "field:scope",
        kind: "missing",
        severity: "blocking",
        affectsPrice: true,
        label: "whether we supply material (turnkey) or labor only",
        message: "Turnkey or labor-only not stated — drafted as turnkey",
        question:
          "Are we supplying the material (turnkey), or is this labor only?",
        target: { type: "sheet", field: "materialMode" },
        answer: "choice",
        choices: [
          { label: "Turnkey (material and labor)", value: "material_supply" },
          { label: "Labor only", value: "labor_only" },
        ],
      }),
    );

  if (intake.lines.length === 0)
    out.push(
      issue({
        id: "lines:none",
        kind: "missing",
        severity: "blocking",
        affectsPrice: true,
        label: "the fixtures and quantities",
        message: "No fixture lines yet",
        question: "Which fixtures are in this job, and how many of each?",
        target: { type: "none" },
        answer: "none",
      }),
    );

  const hourlyRates = new Set(
    intake.lines
      .filter((l) => l.labor.unit === "per_hour" && l.labor.amount)
      .map((l) => l.labor.amount as number),
  );

  intake.lines.forEach((l, i) => {
    const name = lineName(l, i);
    const rowId = rowIdFor(i);
    const qty = l.quantity;
    if (qty === null)
      out.push(
        issue({
          id: `row:${rowId}:qty`,
          kind: "missing",
          severity: "blocking",
          affectsPrice: true,
          label: `the quantity of ${name}`,
          message: `${name}: quantity not provided${readAs(l, "quantity")}`,
          question: `How many ${name} fixtures are there?`,
          target: { type: "row", rowId, field: "qty" },
          answer: "integer",
        }),
      );
    else if (qty <= 0)
      out.push(
        issue({
          id: `row:${rowId}:qty`,
          kind: "invalid",
          severity: "blocking",
          affectsPrice: true,
          label: `the quantity of ${name}`,
          message: `${name}: quantity must be at least 1`,
          question: `How many ${name} fixtures are there?`,
          target: { type: "row", rowId, field: "qty" },
          answer: "integer",
        }),
      );

    if (turnkey) {
      const m = l.material;
      if (m.amount === null)
        out.push(
          issue({
            id: `row:${rowId}:materialCost`,
            kind: "missing",
            severity: "blocking",
            affectsPrice: true,
            label: `the material cost for ${name}`,
            message: `${name}: material cost not provided${readAs(l, "material")}`,
            question: `What is the material cost per fixture for ${name}?${readAs(l, "material")}`,
            target: { type: "row", rowId, field: "materialCost" },
            answer: "money",
            ...moneyChoices(l, "material"),
          }),
        );
      else if (m.unit === "per_hour")
        out.push(
          issue({
            id: `row:${rowId}:materialCost`,
            kind: "invalid",
            severity: "blocking",
            affectsPrice: true,
            label: `the material cost for ${name}`,
            message: `${name}: material cost ${money(m.amount)} was given per hour`,
            question: `Material can't be priced per hour — what is the material cost per fixture for ${name}?`,
            target: { type: "row", rowId, field: "materialCost" },
            answer: "money",
          }),
        );
      else if (
        m.unit === "unknown" ||
        m.unit === null ||
        (m.unit === "total" && qty === null)
      ) {
        const choices: IssueChoice[] = [
          { label: `${money(m.amount)} per fixture`, value: m.amount },
        ];
        if (qty && qty > 0)
          choices.push({
            label: `${money(m.amount)} total for the line`,
            value: Math.round((m.amount / qty) * 100) / 100,
          });
        out.push(
          issue({
            id: `row:${rowId}:materialCost`,
            kind: "invalid",
            severity: "blocking",
            affectsPrice: true,
            label: `whether ${money(m.amount)} material for ${name} is per fixture or the total`,
            message: `${name}: material ${money(m.amount)} — unit unclear`,
            question: `Is ${money(m.amount)} material for ${name} per fixture or the total for the line?`,
            target: { type: "row", rowId, field: "materialCost" },
            answer: "choice",
            choices,
          }),
        );
      }
    }

    const lab = l.labor;
    const time = laborHoursValue(l.laborHours);
    if (lab.amount === null && time !== null && l.laborHours?.basis)
      // Installation time was given; only the hourly rate is unknown. One
      // question for the whole job — the time is kept, never erased.
      out.push(
        issue({
          id: "field:laborRate",
          kind: "missing",
          severity: "blocking",
          affectsPrice: true,
          label: "the hourly labor rate",
          message:
            "Installation time is given per fixture, but no hourly labor rate was stated — labor can't be priced yet",
          question:
            "What hourly labor rate should the installation minutes be priced at?",
          target: { type: "sheet", field: "internalLaborRate" },
          answer: "money",
        }),
      );
    else if (lab.amount === null)
      out.push(
        issue({
          id: `row:${rowId}:labor`,
          kind: "missing",
          severity: "blocking",
          affectsPrice: true,
          label: `the installation labor for ${name}`,
          message: `${name}: installation labor not provided${readAs(l, "labor")}`,
          question: `What is the installation labor per fixture for ${name}?${readAs(l, "labor")}`,
          target: { type: "row", rowId, field: "laborPerFixture" },
          answer: "money",
          ...moneyChoices(l, "labor"),
        }),
      );
    else if (
      lab.unit === "per_hour" &&
      (laborHoursValue(l.laborHours) === null || !l.laborHours?.basis)
    ) {
      const scale =
        hourlyRates.size === 1 && ctx.laborRate === lab.amount
          ? 1
          : Math.round((lab.amount / ctx.laborRate) * 1e6) / 1e6;
      out.push(
        issue({
          id: `row:${rowId}:labor`,
          kind: "missing",
          severity: "blocking",
          affectsPrice: true,
          label: `the installation time for ${name}`,
          message: `${name}: labor is ${money(lab.amount)}/hr but no installation time was given`,
          question: `How many minutes does each ${name} take to install at ${money(lab.amount)}/hr?`,
          target: { type: "row", rowId, field: "laborMinutes", scale },
          answer: "minutes",
        }),
      );
    } else if (
      lab.unit === "unknown" ||
      lab.unit === null ||
      (lab.unit === "total" && qty === null)
    ) {
      const choices: IssueChoice[] = [
        { label: `${money(lab.amount)} per fixture`, value: lab.amount },
      ];
      if (qty && qty > 0)
        choices.push({
          label: `${money(lab.amount)} total for the line`,
          value: Math.round((lab.amount / qty) * 100) / 100,
        });
      out.push(
        issue({
          id: `row:${rowId}:labor`,
          kind: "invalid",
          severity: "blocking",
          affectsPrice: true,
          label: `whether ${money(lab.amount)} labor is per fixture or the total`,
          message: `${name}: labor ${money(lab.amount)} — unit unclear`,
          question: `Is ${money(lab.amount)} labor for ${name} per fixture or the total for the line?`,
          target: { type: "row", rowId, field: "laborPerFixture" },
          answer: "choice",
          choices,
        }),
      );
    }

    // A misc allowance the pasted text gives more than one reading for:
    // left out of the price until answered, never counted as $0.
    if (!l.misc && (l.evidence?.misc?.candidates || l.evidence?.misc?.missing))
      out.push(
        issue({
          id: `row:${rowId}:miscCost`,
          kind: "unreadable",
          severity: "blocking",
          affectsPrice: true,
          label: `the miscellaneous allowance for ${name}`,
          message: l.evidence?.misc?.missing
            ? `${name}: miscellaneous allowance not supplied (you confirmed it was left out) — not included yet`
            : `${name}: miscellaneous allowance unclear${readAs(l, "misc")} — not included yet`,
          question: `What is the miscellaneous allowance per fixture for ${name}?${readAs(l, "misc")}`,
          target: { type: "row", rowId, field: "miscCost" },
          answer: "money",
          ...moneyChoices(l, "misc"),
        }),
      );

    for (const k of ["misc", "recycling", "incentive"] as const) {
      const c = l[k];
      if (
        c &&
        c.amount !== null &&
        (c.unit === "unknown" || c.unit === null || c.unit === "per_hour")
      )
        out.push(
          issue({
            id: `row:${rowId}:${k}`,
            kind: "invalid",
            severity: "blocking",
            affectsPrice: true,
            label: `whether the ${c.label ?? k} charge on ${name} is per fixture or a line total`,
            message: `${name}: ${c.label ?? k} ${money(c.amount)} — not included until its unit is clear`,
            question: `Is the ${money(c.amount)} ${c.label ?? k} charge on ${name} per fixture or a total for the line?`,
            target: { type: "none" },
            answer: "none",
          }),
        );
    }
  });

  (intake.additionalCosts ?? []).forEach((c) => {
    if (c.amount === null || c.basis === null)
      out.push(
        issue({
          id: `cost:${c.id}`,
          kind: c.amount === null ? "missing" : "invalid",
          severity: "blocking",
          affectsPrice: true,
          label: `the ${c.description} charge`,
          message:
            c.amount === null
              ? `${c.description}: amount not provided — not included yet`
              : `${c.description}: ${money(c.amount)} — per fixture or lump sum? Not included yet`,
          question:
            c.amount === null
              ? `How much is the ${c.description} charge?`
              : `Is the ${money(c.amount)} ${c.description} charge per fixture or a one-time lump sum?`,
          target: { type: "none" },
          answer: "none",
        }),
      );
  });

  if (turnkey && (intake.pricing?.markupPct ?? null) === null)
    out.push(
      issue({
        id: "pricing:markup",
        kind: "missing",
        severity: "blocking",
        affectsPrice: true,
        label: "the material markup",
        message:
          "Material markup not confirmed — the draft shows cost with 0% markup",
        question: "What material markup should I apply? (0% is allowed.)",
        target: { type: "markup" },
        answer: "percent",
      }),
    );
  if (intake.pricing?.taxSource !== "user")
    out.push(
      issue({
        id: "pricing:salesTax",
        kind: "missing",
        severity: "advisory",
        affectsPrice: false,
        label: "the sales tax rate",
        message:
          "Sales tax not confirmed — not included (this is not a tax exemption)",
        question: "Should sales tax apply? If so, what rate?",
        target: { type: "sheet", field: "salesTaxPct" },
        answer: "percent",
      }),
    );

  for (const c of ctx.conflicts) {
    const line = c.lineId
      ? intake.lines.findIndex((l) => l.id === c.lineId)
      : -1;
    const rowId = line >= 0 ? rowIdFor(line) : null;
    const target: IssueTarget =
      rowId && c.field === "quantity"
        ? { type: "row", rowId, field: "qty" }
        : rowId && c.field === "material"
          ? { type: "row", rowId, field: "materialCost" }
          : rowId && c.field === "labor"
            ? { type: "row", rowId, field: "laborPerFixture" }
            : c.field === "customer"
              ? { type: "sheet", field: "customer" }
              : c.field === "location"
                ? { type: "sheet", field: "address" }
                : c.field === "scope"
                  ? { type: "sheet", field: "materialMode" }
                  : { type: "none" };
    const where = (p: Provenance) =>
      p.source === "attachment"
        ? `“${p.filename}”`
        : p.source === "context"
          ? "your earlier message"
          : "your request";
    const mapScope = (v: string | number | null) =>
      v === "labor_only"
        ? "labor_only"
        : v === "turnkey"
          ? "material_supply"
          : v;
    const mapped = (v: string | number | null) =>
      c.field === "scope" ? mapScope(v) : v;
    const usable =
      target.type !== "none" &&
      c.current.value !== null &&
      c.other.value !== null;
    out.push(
      issue({
        id: `conflict:${c.key}`,
        kind: "conflict",
        severity: "blocking",
        affectsPrice:
          c.field === "quantity" ||
          c.field === "material" ||
          c.field === "labor" ||
          c.field === "scope",
        label: `${c.label}`,
        message: `${c.label}: ${where(c.current.provenance)} says ${c.current.display}; ${where(c.other.provenance)} says ${c.other.display}. The draft uses ${c.current.display} until you choose.`,
        question: `${c.label}: ${where(c.current.provenance)} says ${c.current.display}, but ${where(c.other.provenance)} appears to say ${c.other.display}. Which is correct?`,
        target: usable ? target : { type: "none" },
        answer: usable ? "choice" : "none",
        choices: usable
          ? [
              {
                label: c.current.display,
                value: mapped(c.current.value) as string | number,
              },
              {
                label: c.other.display,
                value: mapped(c.other.value) as string | number,
              },
            ]
          : undefined,
        provenance: [c.current.provenance, c.other.provenance],
      }),
    );
  }

  for (const a of ctx.attachments) {
    const prov: Provenance[] = [
      { source: "attachment", attachmentId: a.id, filename: a.filename },
    ];
    if (a.status === "failed")
      out.push(
        issue({
          id: `attachment:${a.id}`,
          kind: "unreadable",
          severity: "blocking",
          affectsPrice: false,
          label: `“${a.filename}”, which I couldn't read`,
          message: `“${a.filename}” couldn't be read${a.error ? `: ${a.error}` : ""}. Nothing from it is in the draft.`,
          question: `I couldn't read “${a.filename}”. Should I ignore it, or will you type in what it says?`,
          target: { type: "none" },
          answer: "choice",
          choices: [{ label: "Ignore this file", value: "ignore" }],
          provenance: prov,
        }),
      );
    else if (a.omitted?.length)
      out.push(
        issue({
          id: `attachment:${a.id}:partial`,
          kind: "unreadable",
          severity: "advisory",
          affectsPrice: false,
          label: `parts of “${a.filename}”`,
          message: `“${a.filename}” was only partly read — left out: ${a.omitted.join("; ")}`,
          question: `Part of “${a.filename}” wasn't read (${a.omitted.join("; ")}). Does that part matter for this quote?`,
          target: { type: "none" },
          answer: "none",
          provenance: prov,
        }),
      );
    for (const name of a.unreadEmailAttachments ?? [])
      out.push(
        issue({
          id: `attachment:${a.id}:email:${name}`,
          kind: "unreadable",
          severity: "blocking",
          affectsPrice: false,
          label: `the email attachment “${name}”`,
          message: `The email “${a.filename}” has an attachment “${name}” that wasn't read. Upload it separately if it matters.`,
          question: `The email “${a.filename}” has an attachment “${name}” I couldn't open. Should I ignore it?`,
          target: { type: "none" },
          answer: "choice",
          choices: [{ label: "Ignore this attachment", value: "ignore" }],
          provenance: prov,
        }),
      );
  }

  if (!ctx.aiConfigured)
    out.push(
      issue({
        id: "notice:ai",
        kind: "notice",
        severity: "advisory",
        affectsPrice: false,
        label: "automatic reading",
        message:
          "AI reading isn't configured for this workspace, so details weren't extracted automatically. Your request and files are saved with the draft.",
        question: "",
        target: { type: "none" },
        answer: "none",
      }),
    );
  else if (ctx.extractionError)
    out.push(
      issue({
        id: "notice:extraction",
        kind: "notice",
        severity: "advisory",
        affectsPrice: false,
        label: "reading your request",
        message: `Your request couldn't be fully read automatically (${ctx.extractionError}). It's saved with the draft.`,
        question: "",
        target: { type: "none" },
        answer: "none",
      }),
    );

  const ref =
    ctx.unresolvedReference ??
    (intake.sourceQuote?.status === "pending_selection"
      ? intake.sourceQuote.ref
      : null);
  if (ref)
    out.push(
      issue({
        id: "reference:sourceQuote",
        kind: "unresolved_reference",
        severity: "advisory",
        affectsPrice: false,
        label: `the earlier quote you mentioned (${ref})`,
        message: `You mentioned ${ref}. Nothing was copied from it — prices from earlier quotes are never used unless you confirm them.`,
        question: `You mentioned ${ref}. Which details from it should this draft use?`,
        target: { type: "none" },
        answer: "none",
      }),
    );

  // A pricing question (an instruction the total can't honor yet, e.g. a
  // requested labor markup) blocks a complete price and sending; an
  // informational one never does.
  for (const q of intake.questions)
    out.push(
      issue({
        id: `question:${q.field}:${q.question.slice(0, 40)}`,
        kind: "question",
        severity: q.affectsPrice ? "blocking" : "advisory",
        affectsPrice: q.affectsPrice === true,
        label: q.question,
        message: q.question,
        question: q.question,
        target: { type: "none" },
        answer: "none",
      }),
    );

  // How the request was read — e.g. rows Lumen's first reading got wrong and
  // that were re-read from their own row. Advisory: the values are corrected.
  for (const n of intake.notices ?? [])
    out.push(
      issue({
        id: `notice:reading:${n.slice(0, 48)}`,
        kind: "notice",
        severity: "advisory",
        affectsPrice: false,
        label: "how your request was read",
        message: n,
        question: "",
        target: { type: "none" },
        answer: "none",
      }),
    );

  // A conflict on a cell supersedes a plain "missing/unit" issue on the same cell.
  const conflictCells = new Set(
    out
      .filter((i) => i.kind === "conflict" && i.target.type === "row")
      .map((i) =>
        i.target.type === "row" ? `${i.target.rowId}:${i.target.field}` : "",
      ),
  );
  const seen = new Set<string>();
  return out.filter((i) => {
    if (seen.has(i.id)) return false;
    seen.add(i.id);
    if (
      i.kind !== "conflict" &&
      i.target.type === "row" &&
      conflictCells.has(`${i.target.rowId}:${i.target.field}`)
    )
      return false;
    return true;
  });
}

// ---------------------------------------------------------------------------
// Readiness
// ---------------------------------------------------------------------------

export type Readiness = {
  ready: boolean;
  blocking: DraftIssue[];
  advisory: DraftIssue[];
  /** False while any open issue affects the price: totals are provisional. */
  priceComplete: boolean;
  priceBlockers: DraftIssue[];
};

/** THE readiness rule. No saved issues (e.g. an older quote) = ready. */
export function evaluateReadiness(
  issues: DraftIssue[] | null | undefined,
): Readiness {
  const open = (issues ?? []).filter((i) => i.status === "open");
  const blocking = open.filter((i) => i.severity === "blocking");
  const priceBlockers = open.filter((i) => i.affectsPrice);
  return {
    ready: blocking.length === 0,
    blocking,
    advisory: open.filter((i) => i.severity === "advisory"),
    priceComplete: priceBlockers.length === 0,
    priceBlockers,
  };
}

export function readinessError(r: Readiness): string | null {
  if (r.ready) return null;
  const list = r.blocking.slice(0, 4).map((i) => i.message);
  return `This draft still needs details before it can be sent or finalized: ${list.join("; ")}${r.blocking.length > 4 ? `; and ${r.blocking.length - 4} more` : ""}.`;
}

/** Cells whose stored number is NOT a confirmed value. */
export function unknownCells(issues: DraftIssue[]): Set<string> {
  const s = new Set<string>();
  for (const i of issues)
    if (i.status === "open" && i.target.type === "row")
      s.add(`${i.target.rowId}:${i.target.field}`);
  return s;
}

export function parseIssues(raw: string | null | undefined): DraftIssue[] {
  try {
    const v = JSON.parse(raw ?? "[]");
    return Array.isArray(v) ? (v as DraftIssue[]) : [];
  } catch {
    return [];
  }
}

// ---------------------------------------------------------------------------
// What Lumen says
// ---------------------------------------------------------------------------

/** Conflicts first, then whatever affects price, then the rest. */
export function nextQuestions(issues: DraftIssue[], max = 3): DraftIssue[] {
  const rank = (i: DraftIssue) =>
    (i.kind === "conflict"
      ? 0
      : i.affectsPrice
        ? 1
        : i.severity === "blocking"
          ? 2
          : 3) + (i.answer === "none" && i.kind !== "conflict" ? 0.5 : 0);
  return issues
    .filter(
      (i) =>
        i.status === "open" &&
        i.question &&
        (i.severity === "blocking" || i.kind === "unresolved_reference"),
    )
    .sort((a, b) => rank(a) - rank(b))
    .slice(0, max);
}

const joinList = (xs: string[]) =>
  xs.length <= 1
    ? (xs[0] ?? "")
    : `${xs.slice(0, -1).join(", ")} and ${xs[xs.length - 1]}`;

export type IntroFacts = {
  customer: string | null;
  fixtures: number;
  lines: number;
  files: number;
};

export function introMessage(
  facts: IntroFacts,
  issues: DraftIssue[],
  /** "form": the details were filled into a New Project form draft. */
  where: "quote" | "form" = "quote",
): { text: string; asked: string[] } {
  const r = evaluateReadiness(issues);
  if (where === "form") {
    const parts = ["I've filled in the form with the details you provided."];
    const included: string[] = [];
    if (facts.lines > 0)
      included.push(
        facts.fixtures > 0
          ? `${facts.fixtures} fixture${facts.fixtures === 1 ? "" : "s"} across ${facts.lines} line${facts.lines === 1 ? "" : "s"}`
          : `${facts.lines} fixture line${facts.lines === 1 ? "" : "s"}`,
      );
    if (facts.customer) included.push(`the customer (${facts.customer})`);
    if (facts.files > 0)
      included.push(
        `${facts.files} attached document${facts.files === 1 ? "" : "s"}`,
      );
    if (included.length) parts.push(`Included: ${joinList(included)}.`);
    if (r.ready) {
      parts.push(
        "Nothing required is missing — review it and click Create Project when you're ready.",
      );
      return { text: parts.join(" "), asked: [] };
    }
    const asks = nextQuestions(issues, 3);
    const missing = asks
      .filter((i) => i.kind !== "conflict")
      .map((i) => i.label);
    const conflicts = asks.filter((i) => i.kind === "conflict");
    if (missing.length) parts.push(`I still need ${joinList(missing)}.`);
    for (const c of conflicts) parts.push(c.question);
    const rest = r.blocking.length - asks.length;
    if (rest > 0)
      parts.push(
        `There ${rest === 1 ? "is 1 more item" : `are ${rest} more items`} under “Needs details” above the form.`,
      );
    return { text: parts.join(" "), asked: asks.map((a) => a.id) };
  }
  if (r.ready) {
    return {
      text: "Your draft is ready for review. I've included the details and documents you provided.",
      asked: [],
    };
  }
  const what =
    facts.fixtures > 0
      ? ` with ${facts.fixtures} fixture${facts.fixtures === 1 ? "" : "s"}`
      : "";
  const who = facts.customer ? ` for ${facts.customer}` : "";
  const parts = [`I've created your draft${what}${who}.`];
  const asks = nextQuestions(issues, 3);
  const missing = asks.filter((i) => i.kind !== "conflict").map((i) => i.label);
  const conflicts = asks.filter((i) => i.kind === "conflict");
  if (missing.length) parts.push(`I still need ${joinList(missing)}.`);
  for (const c of conflicts) parts.push(c.question);
  const rest = r.blocking.length - asks.length;
  if (rest > 0)
    parts.push(
      `There ${rest === 1 ? "is 1 more item" : `are ${rest} more items`} in “Needs details” on the page.`,
    );
  return { text: parts.join(" "), asked: asks.map((a) => a.id) };
}

export function questionsMessage(issues: DraftIssue[]): {
  text: string;
  asked: string[];
} {
  const asks = nextQuestions(issues, 3);
  if (asks.length === 0) {
    const r = evaluateReadiness(issues);
    return {
      text: r.ready
        ? "That's everything I needed — the draft is ready for review."
        : "The remaining items are listed under “Needs details” on the page.",
      asked: [],
    };
  }
  return {
    text:
      asks.length === 1
        ? asks[0].question
        : asks.map((a) => `- ${a.question}`).join("\n"),
    asked: asks.map((a) => a.id),
  };
}

// ---------------------------------------------------------------------------
// Replies to Lumen's own questions
// ---------------------------------------------------------------------------

const QUESTIONISH =
  /\?\s*$|^(?:how|what|why|when|where|which|who|can|could|should|would|is|are|do|does|explain|tell me)\b/i;
const UNSURE =
  /\b(not sure|no idea|don'?t know|dunno|maybe|later|skip|unsure|tbd|let me check)\b/i;

function numbersIn(t: string): number[] {
  return (t.replace(/,(?=\d{3})/g, "").match(/-?\d+(?:\.\d+)?/g) ?? []).map(
    Number,
  );
}

export type Interpreted = { ok: true; value: string | number } | { ok: false };

/** Strictly reads `text` as an answer to `issue`; anything unclear → not ok. */
export function interpretAnswer(issue: DraftIssue, text: string): Interpreted {
  const t = text.trim();
  if (!t || t.length > 300 || QUESTIONISH.test(t) || UNSURE.test(t))
    return { ok: false };
  const nums = numbersIn(t);
  switch (issue.answer) {
    case "money": {
      if (nums.length !== 1 || nums[0] < 0) return { ok: false };
      // A different basis than asked ("$45/hr", "total") isn't a clear answer.
      if (
        /\b(per\s+hour|\/\s*h(ou)?r|hourly|an hour|total|lump|for the (line|job|whole))\b/i.test(
          t,
        )
      )
        return { ok: false };
      return { ok: true, value: Math.round(nums[0] * 100) / 100 };
    }
    case "integer":
      if (nums.length !== 1 || !Number.isInteger(nums[0]) || nums[0] <= 0)
        return { ok: false };
      return { ok: true, value: nums[0] };
    case "percent":
      if (/\b(no|none|zero)\b/i.test(t) && nums.length === 0)
        return { ok: true, value: 0 };
      if (nums.length !== 1 || nums[0] < 0 || nums[0] > 100)
        return { ok: false };
      return { ok: true, value: nums[0] };
    case "minutes": {
      if (nums.length !== 1 || nums[0] <= 0) return { ok: false };
      const hours = /\b(h|hr|hrs|hours?)\b/i.test(t) && !/\bmin/i.test(t);
      return {
        ok: true,
        value: Math.round((hours ? nums[0] * 60 : nums[0]) * 10000) / 10000,
      };
    }
    case "text": {
      const v = t
        .replace(
          /^(?:it'?s|it is|that'?s|the\s+\w+(?:\s+\w+)?\s+is|\w+(?:\s+\w+)?\s*:)\s*/i,
          "",
        )
        .replace(/[.!]\s*$/, "")
        .trim();
      if (v.length < 2 || v.length > 200) return { ok: false };
      return { ok: true, value: v };
    }
    case "choice": {
      const choices = issue.choices ?? [];
      const lower = t.toLowerCase();
      if (
        /\b(ignore|skip it|leave it out|doesn'?t matter|not needed)\b/i.test(t)
      ) {
        const ig = choices.find((c) => c.value === "ignore");
        if (ig) return { ok: true, value: "ignore" };
      }
      const hits = choices.filter((c) => {
        if (typeof c.value === "number") {
          const shown = numbersIn(c.label);
          return (
            nums.length === 1 &&
            (nums[0] === c.value || shown.includes(nums[0]))
          );
        }
        return (
          lower.includes(c.label.toLowerCase()) ||
          lower.includes(String(c.value).toLowerCase().replace("_", " "))
        );
      });
      const byWords = choices.filter((c) =>
        /per fixture/i.test(c.label)
          ? /\b(per|each|a)\s+(fixture|unit|light)\b|\beach\b/i.test(t)
          : /total/i.test(c.label)
            ? /\b(total|whole line|for the line|lump)\b/i.test(t)
            : /labor only/i.test(c.label)
              ? /\blabou?r[\s-]*only\b/i.test(t)
              : /turnkey/i.test(c.label)
                ? /\bturn[\s-]*key\b|\bsupply\b/i.test(t)
                : false,
      );
      const pick =
        hits.length === 1 ? hits[0] : byWords.length === 1 ? byWords[0] : null;
      return pick ? { ok: true, value: pick.value } : { ok: false };
    }
    default:
      return { ok: false };
  }
}

const KEYWORDS: Record<string, RegExp> = {
  "field:customer": /\b(customer|client)\b/i,
  "field:projectName": /\b(project|job)\s*(name|title|called)\b/i,
  "field:address": /\b(address|street|located|site)\b/i,
  "pricing:markup": /\b(markup|margin)\b/i,
  "pricing:salesTax": /\btax\b/i,
};

/**
 * The single issue a reply clearly answers, among those Lumen asked about,
 * or null (→ the normal Lumen conversation, with its proposal/staging).
 */
export function pickIssueForReply(
  issues: DraftIssue[],
  askedIds: string[],
  text: string,
): { issue: DraftIssue; value: string | number } | null {
  const asked = issues.filter(
    (i) =>
      i.status === "open" && askedIds.includes(i.id) && i.answer !== "none",
  );
  if (asked.length === 0) return null;
  const parsed = asked
    .map((issue) => ({ issue, r: interpretAnswer(issue, text) }))
    .filter(
      (
        x,
      ): x is { issue: DraftIssue; r: { ok: true; value: string | number } } =>
        x.r.ok,
    );
  if (parsed.length === 0) return null;
  if (parsed.length === 1) {
    const only = parsed[0];
    // Text answers are permissive; accept one only when it is the sole open
    // question or the reply names its subject.
    if (
      only.issue.answer === "text" &&
      asked.length > 1 &&
      !KEYWORDS[only.issue.id]?.test(text)
    )
      return null;
    return { issue: only.issue, value: only.r.value };
  }
  const named = parsed.filter((p) => KEYWORDS[p.issue.id]?.test(text));
  if (named.length === 1)
    return { issue: named[0].issue, value: named[0].r.value };
  // "25%" or "$45" is a number, not an address: when exactly one non-text
  // question accepts it and the reply carries no other words, use that one.
  const nonText = parsed.filter((p) => p.issue.answer !== "text");
  const words = text
    .replace(
      /\b(percent|dollars?|minutes?|mins?|hours?|hrs?|per|fixture|each|it'?s|is)\b/gi,
      "",
    )
    .match(/[a-z]{3,}/gi);
  if (nonText.length === 1 && !words)
    return { issue: nonText[0].issue, value: nonText[0].r.value };
  return null;
}

/** Validated sheet operations for one answer. Empty = resolve without a change. */
export function opsForAnswer(
  issue: DraftIssue,
  value: string | number,
  sheet: Pick<DraftPayload, "rows" | "internalLaborRate">,
): SheetOp[] {
  if (value === "ignore") return [];
  const t = issue.target;
  if (t.type === "sheet")
    return [{ type: "set_sheet_field", field: t.field, value }];
  if (t.type === "markup") {
    if (typeof value !== "number") throw new Error("Markup must be a number.");
    return sheet.rows.map((r) => ({
      type: "set_row_field",
      rowId: r.id,
      field: "markupPct",
      value,
    }));
  }
  if (t.type === "row") {
    if (!sheet.rows.some((r) => r.id === t.rowId))
      throw new Error("That line is no longer on the sheet.");
    if (typeof value !== "number" || !Number.isFinite(value) || value < 0)
      throw new Error("That isn't a valid amount.");
    if (t.field === "laborPerFixture") {
      const rate = Number(sheet.internalLaborRate) || 0;
      if (rate <= 0)
        throw new Error(
          "The sheet has no internal labor rate to store labor against.",
        );
      return [
        {
          type: "set_row_field",
          rowId: t.rowId,
          field: "laborMinutes",
          value: Math.round((value / rate) * 60 * 10000) / 10000,
        },
      ];
    }
    if (t.field === "laborMinutes")
      return [
        {
          type: "set_row_field",
          rowId: t.rowId,
          field: "laborMinutes",
          value: Math.round(value * (t.scale ?? 1) * 10000) / 10000,
        },
      ];
    return [{ type: "set_row_field", rowId: t.rowId, field: t.field, value }];
  }
  return [];
}

export function resolveIssue(
  issues: DraftIssue[],
  id: string,
  resolution: string,
  now = new Date(),
): DraftIssue[] {
  return issues.map((i) =>
    i.id === id && i.status === "open"
      ? { ...i, status: "resolved", resolvedAt: now.toISOString(), resolution }
      : i,
  );
}

type SheetLike = Pick<DraftPayload, "rows"> & Record<string, unknown>;

/**
 * Issues a sheet edit answers: the targeted cell (or field) now holds a
 * different, non-empty value, or its line is gone. Lumen won't ask again.
 */
export function resolveByEdit(
  issues: DraftIssue[],
  before: SheetLike,
  after: SheetLike,
  resolution = "Updated on the sheet",
  now = new Date(),
): DraftIssue[] {
  const rowOf = (s: SheetLike, id: string) =>
    s.rows.find((r) => r.id === id) as Record<string, unknown> | undefined;
  const filled = (v: unknown) => v !== null && v !== undefined && v !== "";
  return issues.map((i) => {
    if (i.status !== "open") return i;
    const done = (why = resolution): DraftIssue => ({
      ...i,
      status: "resolved",
      resolvedAt: now.toISOString(),
      resolution: why,
    });
    const t = i.target;
    if (i.id === "lines:none")
      return after.rows.length > 0 ? done("Fixture lines added") : i;
    if (t.type === "sheet") {
      const b = before[t.field];
      const a = after[t.field];
      return a !== b && filled(a) ? done() : i;
    }
    if (t.type === "markup") {
      const changed = after.rows.some((r) => {
        const prev = rowOf(before, r.id);
        return (
          prev && prev.markupPct !== (r as Record<string, unknown>).markupPct
        );
      });
      return changed ? done() : i;
    }
    if (t.type === "row") {
      const a = rowOf(after, t.rowId);
      if (!a) return done("Line removed");
      const b = rowOf(before, t.rowId);
      const field = t.field === "laborPerFixture" ? "laborMinutes" : t.field;
      if (!b) return i;
      if (
        a[field] !== b[field] &&
        filled(a[field]) &&
        !(t.field === "qty" && Number(a[field]) <= 0)
      )
        return done();
    }
    return i;
  });
}

/**
 * Cells the user explicitly filled in the form (`${rowId}:${field}`, with the
 * sheet's field names). Resolves their issues even when the typed value
 * equals the stored placeholder — an explicit 0 is an answer. Placeholders
 * written by normalisation or unrelated saves never arrive here.
 */
export function resolveTouchedCells(
  issues: DraftIssue[],
  touched: string[],
  now = new Date(),
): DraftIssue[] {
  if (touched.length === 0) return issues;
  const set = new Set(touched);
  return issues.map((i) => {
    if (i.status !== "open" || i.target.type !== "row") return i;
    const f =
      i.target.field === "laborPerFixture" ? "laborMinutes" : i.target.field;
    return set.has(`${i.target.rowId}:${f}`)
      ? {
          ...i,
          status: "resolved",
          resolvedAt: now.toISOString(),
          resolution: "Entered on the form",
        }
      : i;
  });
}

/** Sheet field names (as the form's columns use them) for unknown cells. */
export function unknownSheetCells(issues: DraftIssue[]): Set<string> {
  const out = new Set<string>();
  for (const k of unknownCells(issues)) {
    const i = k.lastIndexOf(":");
    const f = k.slice(i + 1);
    out.add(`${k.slice(0, i)}:${f === "laborPerFixture" ? "laborMinutes" : f}`);
  }
  return out;
}
