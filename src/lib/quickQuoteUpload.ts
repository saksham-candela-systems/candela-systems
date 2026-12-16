/**
 * src/lib/quickQuoteUpload.ts
 *
 * Quick Quote: applying what an uploaded photo/scan says to the intake.
 *
 * Pure and shared by server and client. The rules:
 *   - Nothing is applied until the user reviews it and clicks Apply.
 *   - A value the document leaves out or can't be read stays empty and is
 *     listed as unclear — never invented, never a 0.
 *   - An empty field is filled; a field that already holds a DIFFERENT value
 *     (typed, from the request, or reviewed) is a conflict the user resolves.
 *     The default is to keep what is there.
 *   - Applying the same document again (retry / reprocess) updates the rows it
 *     created instead of adding new ones: rows carry the attachment and a key.
 */

import {
  type AdditionalCost,
  type AdditionalCostBasis,
  type QuickQuoteIntake,
  type QuickQuoteLine,
  type UploadOrigin,
  emptyLine,
  newId,
  pruneResolvedQuestions,
  withUnitQuestions,
  routeCharges,
} from "@/lib/quickQuote";

export const UPLOAD_ACCEPT = ".png,.jpg,.jpeg,.webp,.gif,.pdf";
export const UPLOAD_EXTENSIONS = ["png", "jpg", "jpeg", "webp", "gif", "pdf"];
/** Bytes. Photos from a phone are typically 2–6 MB. */
export const UPLOAD_MAX_BYTES = 10 * 1024 * 1024;

export function uploadTypeError(filename: string, size: number): string | null {
  const ext = filename.split(".").pop()?.toLowerCase() ?? "";
  if (!UPLOAD_EXTENSIONS.includes(ext))
    return `“${filename}” isn't a supported photo or scan. Use a PNG, JPG, WEBP or GIF photo, or a PDF scan.`;
  if (size <= 0) return `“${filename}” is empty.`;
  if (size > UPLOAD_MAX_BYTES)
    return `“${filename}” is ${(size / 1024 / 1024).toFixed(1)} MB — the limit is 10 MB. Try a smaller photo or a PDF.`;
  return null;
}

export type UploadLine = {
  /** Stable within one reading: its position in the document. */
  key: string;
  existingFixture: string | null;
  product: string | null;
  quantity: number | null;
  materialPerFixture: number | null;
  laborPerFixture: number | null;
  laborMinutesPerFixture: number | null;
  recyclingPerFixture: number | null;
};

export type UploadCost = {
  key: string;
  description: string;
  amount: number | null;
  basis: AdditionalCostBasis | null;
  /** Keys of `lines` in this reading a per-fixture charge belongs to. */
  lineKeys?: string[];
};

/** What one photo/scan says, after the demo-data and zero-means-unknown rules. */
export type UploadReading = {
  documentType: string | null;
  notes: string | null;
  questions: string[];
  failed: boolean;
  failureReason: string | null;
  customer: string | null;
  location: string | null;
  scope: "turnkey" | "labor_only" | null;
  lines: UploadLine[];
  costs: UploadCost[];
  /** Plain-language list of values the document didn't state or couldn't be read. */
  unclear: string[];
};

/** A stated, positive number, or null. The reader uses 0 for "not stated". */
export function statedNumber(v: unknown): number | null {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? Math.round(n * 100) / 100 : null;
}

const norm = (s: string | null | undefined) =>
  (s ?? "").toLowerCase().replace(/\s+/g, " ").trim();
const money = (n: number) =>
  `$${n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

export type UploadConflict = {
  /** Unique within a plan; the decision map is keyed by it. */
  key: string;
  label: string;
  current: string;
  fromDocument: string;
};

export type UploadLineAction = {
  key: string;
  name: string;
  /** "add" a new line, or "update" the existing one with this id. */
  kind: "add" | "update";
  targetId: string | null;
  /** Fields that are empty now and will be filled from the document. */
  fills: string[];
  conflicts: UploadConflict[];
};

export type UploadCostAction = {
  key: string;
  name: string;
  kind: "add" | "update";
  targetId: string | null;
  fills: string[];
  conflicts: UploadConflict[];
  total: string;
};

export type UploadPlan = {
  fields: { fills: string[]; conflicts: UploadConflict[] };
  lines: UploadLineAction[];
  costs: UploadCostAction[];
};

export type UploadDecisions = {
  /** Conflict key → which value wins. Missing = keep the current value. */
  conflicts: Record<string, "keep" | "document">;
  /** Line/cost keys the user unticked. */
  skip: string[];
};

const lineName = (
  l: { product?: string | null; existingFixture?: string | null },
  fallback: string,
) => l.product || l.existingFixture || fallback;

function matchLine(
  intake: QuickQuoteIntake,
  origin: UploadOrigin,
  u: UploadLine,
): QuickQuoteLine | null {
  const key = `${origin.attachmentId}:${u.key}`;
  const byKey = intake.lines.find((l) => l.upload?.key === key);
  if (byKey) return byKey;
  const names = [norm(u.product), norm(u.existingFixture)].filter(Boolean);
  if (names.length === 0) return null;
  return (
    intake.lines.find((l) =>
      [norm(l.product), norm(l.existingFixture)]
        .filter(Boolean)
        .some((n) => names.includes(n)),
    ) ?? null
  );
}

function matchCost(
  intake: QuickQuoteIntake,
  origin: UploadOrigin,
  u: UploadCost,
): AdditionalCost | null {
  const key = `${origin.attachmentId}:${u.key}`;
  const list = intake.additionalCosts ?? [];
  return (
    list.find((c) => c.upload?.key === key) ??
    list.find((c) => norm(c.description) === norm(u.description)) ??
    null
  );
}

/** What applying a reading would do — shown to the user before anything changes. */
export function planUpload(
  intake: QuickQuoteIntake,
  reading: UploadReading,
  origin: UploadOrigin,
): UploadPlan {
  const plan: UploadPlan = {
    fields: { fills: [], conflicts: [] },
    lines: [],
    costs: [],
  };

  for (const [field, label] of [
    ["customer", "Customer"],
    ["location", "Location"],
  ] as const) {
    const doc = reading[field];
    if (!doc) continue;
    const cur = intake[field].value;
    if (!cur) plan.fields.fills.push(label);
    else if (norm(cur) !== norm(doc))
      plan.fields.conflicts.push({
        key: `field:${field}`,
        label,
        current: cur,
        fromDocument: doc,
      });
  }
  if (reading.scope) {
    const cur = intake.scope.value;
    const show = (s: string) => (s === "labor_only" ? "Labor-only" : "Turnkey");
    if (!cur) plan.fields.fills.push("Turnkey or labor-only");
    else if (cur !== reading.scope)
      plan.fields.conflicts.push({
        key: "field:scope",
        label: "Turnkey or labor-only",
        current: show(cur),
        fromDocument: show(reading.scope),
      });
  }

  reading.lines.forEach((u, i) => {
    const target = matchLine(intake, origin, u);
    const name = lineName(u, `Document line ${i + 1}`);
    const action: UploadLineAction = {
      key: u.key,
      name,
      kind: target ? "update" : "add",
      targetId: target?.id ?? null,
      fills: [],
      conflicts: [],
    };
    const compare = (
      label: string,
      field: string,
      cur: number | null | undefined,
      doc: number | null,
      show: (n: number) => string,
    ) => {
      if (doc === null) return;
      if (cur === null || cur === undefined) action.fills.push(label);
      else if (Math.abs(cur - doc) > 0.0049)
        action.conflicts.push({
          key: `line:${u.key}:${field}`,
          label: `${name} — ${label}`,
          current: show(cur),
          fromDocument: show(doc),
        });
    };
    if (!target) {
      if (u.quantity !== null) action.fills.push("Qty");
      if (u.materialPerFixture !== null) action.fills.push("Material");
      if (u.laborPerFixture !== null) action.fills.push("Labor");
    } else {
      compare("Qty", "quantity", target.quantity, u.quantity, String);
      const perFixture = (c: QuickQuoteLine["material"]) =>
        c.amount !== null &&
        (c.unit === "per_fixture" || c.unit === null || c.unit === "unknown")
          ? c.amount
          : c.amount === null
            ? null
            : Number.NaN;
      const curMat = perFixture(target.material);
      const curLab = perFixture(target.labor);
      // A cost held in another unit (per hour, total) always conflicts with a
      // per-fixture figure rather than being silently compared.
      compare(
        "Material per fixture",
        "material",
        Number.isNaN(curMat) ? -1 : curMat,
        u.materialPerFixture,
        (n) => (n < 0 ? "a non-per-fixture amount" : money(n)),
      );
      compare(
        "Labor per fixture",
        "labor",
        Number.isNaN(curLab) ? -1 : curLab,
        u.laborPerFixture,
        (n) => (n < 0 ? "a non-per-fixture amount" : money(n)),
      );
    }
    plan.lines.push(action);
  });

  for (const u of reading.costs) {
    const target = matchCost(intake, origin, u);
    const basisLabel = (b: AdditionalCostBasis | null) =>
      b === "per_fixture"
        ? "per fixture"
        : b === "lump_sum"
          ? "lump sum"
          : "unclear";
    const action: UploadCostAction = {
      key: u.key,
      name: u.description,
      kind: target ? "update" : "add",
      targetId: target?.id ?? null,
      fills: [],
      conflicts: [],
      total:
        u.amount === null
          ? "amount unclear"
          : `${money(u.amount)} ${basisLabel(u.basis)}`,
    };
    if (target) {
      if (u.amount !== null) {
        if (target.amount === null) action.fills.push("Amount");
        else if (Math.abs(target.amount - u.amount) > 0.0049)
          action.conflicts.push({
            key: `cost:${u.key}:amount`,
            label: `${u.description} — amount`,
            current: money(target.amount),
            fromDocument: money(u.amount),
          });
      }
      if (u.basis) {
        if (target.basis === null) action.fills.push("Basis");
        else if (target.basis !== u.basis)
          action.conflicts.push({
            key: `cost:${u.key}:basis`,
            label: `${u.description} — basis`,
            current: basisLabel(target.basis),
            fromDocument: basisLabel(u.basis),
          });
      }
    }
    plan.costs.push(action);
  }
  return plan;
}

/**
 * Applies a reviewed reading. Typed instructions, clarifications and every
 * value not named in a "document" decision are left exactly as they were.
 */
export function applyUpload(
  intake: QuickQuoteIntake,
  reading: UploadReading,
  origin: UploadOrigin,
  decisions: UploadDecisions,
): QuickQuoteIntake {
  const skip = new Set(decisions.skip);
  const takeDoc = (k: string) => decisions.conflicts[k] === "document";
  const up = (key: string): UploadOrigin => ({
    ...origin,
    key: `${origin.attachmentId}:${key}`,
  });
  let next: QuickQuoteIntake = {
    ...intake,
    lines: [...intake.lines],
    additionalCosts: [...(intake.additionalCosts ?? [])],
  };

  for (const field of ["customer", "location"] as const) {
    const doc = reading[field];
    if (!doc) continue;
    if (!next[field].value || takeDoc(`field:${field}`))
      next = {
        ...next,
        [field]: { value: doc, source: "upload", upload: up(field) },
      };
  }
  if (reading.scope && (!next.scope.value || takeDoc("field:scope")))
    next = { ...next, scope: { value: reading.scope, source: "upload" } };

  const lineIdByKey = new Map<string, string>();
  reading.lines.forEach((u) => {
    const target = matchLine(next, origin, u);
    if (target) lineIdByKey.set(u.key, target.id);
    if (skip.has(u.key)) return;
    const perFixture = (amount: number) => ({
      amount,
      unit: "per_fixture" as const,
      source: "upload" as const,
      upload: up(u.key),
    });
    if (!target) {
      const line: QuickQuoteLine = {
        ...emptyLine(),
        product: u.product,
        existingFixture: u.existingFixture,
        productSource: "upload",
        quantity: u.quantity,
        quantitySource: u.quantity !== null ? "upload" : "missing",
        upload: up(u.key),
      };
      if (u.materialPerFixture !== null)
        line.material = perFixture(u.materialPerFixture);
      if (u.laborPerFixture !== null)
        line.labor = perFixture(u.laborPerFixture);
      else if (u.laborMinutesPerFixture !== null)
        line.laborHours = {
          value: Math.round((u.laborMinutesPerFixture / 60) * 10000) / 10000,
          basis: "per_fixture",
        };
      next.lines.push(line);
      lineIdByKey.set(u.key, line.id);
      return;
    }
    const k = (f: string) => `line:${u.key}:${f}`;
    const updated: QuickQuoteLine = {
      ...target,
      upload: target.upload ?? up(u.key),
    };
    if (!updated.product && u.product) {
      updated.product = u.product;
      updated.productSource = "upload";
    }
    if (!updated.existingFixture && u.existingFixture)
      updated.existingFixture = u.existingFixture;
    if (
      u.quantity !== null &&
      (target.quantity === null || takeDoc(k("quantity")))
    ) {
      updated.quantity = u.quantity;
      updated.quantitySource = "upload";
      updated.quantityEdited = false;
    }
    if (
      u.materialPerFixture !== null &&
      (target.material.amount === null || takeDoc(k("material")))
    )
      updated.material = perFixture(u.materialPerFixture);
    if (
      u.laborPerFixture !== null &&
      (target.labor.amount === null || takeDoc(k("labor")))
    )
      updated.labor = perFixture(u.laborPerFixture);
    next.lines = next.lines.map((l) => (l.id === target.id ? updated : l));
  });

  for (const u of reading.costs) {
    if (skip.has(u.key)) continue;
    const target = matchCost(next, origin, u);
    const appliesTo: AdditionalCost["appliesTo"] =
      u.basis === "per_fixture" && u.lineKeys?.length
        ? u.lineKeys
            .map((k) => lineIdByKey.get(k))
            .filter((x): x is string => !!x)
        : null;
    if (!target) {
      next.additionalCosts?.push({
        id: newId("cost"),
        description: u.description,
        amount: u.amount,
        basis: u.basis,
        appliesTo: appliesTo?.length ? appliesTo : null,
        source: "upload",
        upload: up(u.key),
      });
      continue;
    }
    const k = (f: string) => `cost:${u.key}:${f}`;
    const updated: AdditionalCost = {
      ...target,
      upload: target.upload ?? up(u.key),
    };
    if (u.amount !== null && (target.amount === null || takeDoc(k("amount")))) {
      updated.amount = u.amount;
      updated.source = "upload";
      updated.edited = false;
    }
    if (u.basis && (target.basis === null || takeDoc(k("basis"))))
      updated.basis = u.basis;
    if (appliesTo?.length && updated.appliesTo === null)
      updated.appliesTo = appliesTo;
    next.additionalCosts = (next.additionalCosts ?? []).map((c) =>
      c.id === target.id ? updated : c,
    );
  }
  if (next.additionalCosts?.length === 0) delete next.additionalCosts;
  // Charges with a costing-sheet home (line misc/recycling, project budgets)
  // go there, exactly as when they are typed — never counted twice.
  const routed = routeCharges(next);
  return pruneResolvedQuestions(
    withUnitQuestions({ ...routed, questions: routed.questions }),
  );
}

/** Short status line for an attachment card. */
export function readingSummary(r: UploadReading): string {
  if (r.failed) return r.failureReason ?? "This document couldn't be read.";
  const parts = [
    `${r.lines.length} fixture line${r.lines.length === 1 ? "" : "s"}`,
    `${r.costs.length} additional cost${r.costs.length === 1 ? "" : "s"}`,
  ];
  if (r.unclear.length) parts.push(`${r.unclear.length} unclear`);
  return `Found ${parts.join(" · ")}`;
}

/** The mapping from the shared document reader's result. Kept here so it is testable. */
export function readingFromAudit(
  result: {
    isDemo: boolean;
    demoReason: "no_key" | "parse_error" | null;
    notes: string | null;
    documentType: string | null;
    isQuoteSource: boolean;
    questions?: string[];
    customer: string | null;
    address: string | null;
    city: string | null;
    state: string | null;
    suggestedModel: "turnkey" | "labor" | null;
    fixtures: {
      description: string;
      existingLamp: string | null;
      ledRetrofit: string;
      qty: number;
      laborCostPer: number;
      materialCostPer: number;
      recyclingCostPer: number;
      laborMinutesPerFixture: number | null;
    }[];
    equipmentLines?: { description: string; qty: number; unitPrice: number }[];
  },
  fixtureColumns: (f: {
    description?: string | null;
    existingLamp?: string | null;
    ledRetrofit?: string | null;
  }) => { existing: string; retrofit: string },
): UploadReading {
  const empty: UploadReading = {
    documentType: null,
    notes: result.notes,
    questions: [],
    failed: true,
    failureReason: null,
    customer: null,
    location: null,
    scope: null,
    lines: [],
    costs: [],
    unclear: [],
  };
  // Demo data is NOT a reading: never let sample fixtures into a real quote.
  if (result.isDemo) {
    return {
      ...empty,
      failureReason:
        result.demoReason === "no_key"
          ? "Scanning isn't available: the AI assistant isn't configured on this app. The file is saved — you can still type the details in by hand."
          : (result.notes ??
            "This document couldn't be read. Try again, or type the details in by hand."),
    };
  }
  const unclear: string[] = [];
  const lines: UploadLine[] = result.fixtures
    .map((f, i): UploadLine => {
      const { existing, retrofit } = fixtureColumns(f);
      const name = retrofit || existing || `Document line ${i + 1}`;
      const line: UploadLine = {
        key: `l${i}`,
        existingFixture: existing.trim() || null,
        product: retrofit.trim() || null,
        quantity:
          statedNumber(f.qty) === null ? null : Math.round(Number(f.qty)),
        materialPerFixture: statedNumber(f.materialCostPer),
        laborPerFixture: statedNumber(f.laborCostPer),
        laborMinutesPerFixture: statedNumber(f.laborMinutesPerFixture),
        recyclingPerFixture: statedNumber(f.recyclingCostPer),
      };
      if (line.quantity === null) unclear.push(`${name}: quantity`);
      if (line.materialPerFixture === null)
        unclear.push(`${name}: material cost`);
      if (line.laborPerFixture === null)
        unclear.push(
          line.laborMinutesPerFixture !== null
            ? `${name}: labor cost (the document gives ${line.laborMinutesPerFixture} min per fixture but no rate)`
            : `${name}: labor cost`,
        );
      if (!line.product) unclear.push(`${name}: replacement product`);
      return line;
    })
    .filter((l) => l.existingFixture || l.product || l.quantity !== null);

  const costs: UploadCost[] = [];
  // Per-fixture recycling the document states, grouped by amount.
  const byAmount = new Map<number, string[]>();
  for (const l of lines) {
    if (l.recyclingPerFixture === null) continue;
    byAmount.set(l.recyclingPerFixture, [
      ...(byAmount.get(l.recyclingPerFixture) ?? []),
      l.key,
    ]);
  }
  for (const [amount, keys] of byAmount) {
    costs.push({
      key: `recycling-${amount}`,
      description: "Recycling",
      amount,
      basis: "per_fixture",
      lineKeys: keys,
    });
  }
  (result.equipmentLines ?? []).forEach((e, i) => {
    const unit = Number(e.unitPrice);
    const qty = Number(e.qty) || 1;
    const amount =
      Number.isFinite(unit) && unit !== 0
        ? Math.round(unit * qty * 100) / 100
        : null;
    const description =
      String(e.description ?? "").trim() || `Document cost ${i + 1}`;
    if (amount === null) unclear.push(`${description}: amount`);
    costs.push({ key: `e${i}`, description, amount, basis: "lump_sum" });
  });

  const location = [result.address, result.city, result.state]
    .map((s) => (s ?? "").trim())
    .filter(Boolean)
    .join(", ");
  return {
    documentType: result.documentType,
    notes: result.notes,
    questions: (result.questions ?? []).slice(0, 4),
    failed: false,
    failureReason: null,
    customer: result.customer?.trim() || null,
    location: location || null,
    scope:
      result.suggestedModel === "labor"
        ? "labor_only"
        : result.suggestedModel === "turnkey"
          ? "turnkey"
          : null,
    lines,
    costs,
    unclear,
  };
}
