/**
 * Server-only Price Book persistence: idempotent import, loading a set for
 * rate resolution, company-rate versions and project selection.
 */
import "@tanstack/react-start/server-only";
import type { CostBookEntryInput, SizeInfo } from "@/lib/costBook/parse";
import type { CompanyRate, CostBookEntry } from "@/lib/costBook/resolve";

async function deps() {
  const { getDb } = await import("@/lib/db");
  const S = await import("@/server/db/schema");
  const o = await import("drizzle-orm");
  return { db: await getDb(), S, ...o };
}

export function sha256Hex(text: string | Uint8Array): string {
  const { createHash } = process.getBuiltinModule(
    "node:crypto",
  ) as typeof import("node:crypto");
  return createHash("sha256").update(text).digest("hex");
}

export type ImportOutcome = {
  setId: number;
  setCode: string;
  created: number;
  unchanged: number;
  /** Existing immutable rows whose incoming values differ (not overwritten). */
  conflicts: { key: string; fields: string[] }[];
};

const COMPARE: (keyof CostBookEntryInput)[] = [
  "trade",
  "csi",
  "description",
  "unit",
  "material",
  "laborHours",
  "package",
  "budgetEquipment",
  "source",
  "notes",
];

function same(a: unknown, b: unknown) {
  if (a === null || a === undefined) return b === null || b === undefined;
  if (typeof a === "number" || typeof b === "number")
    return b !== null && b !== undefined && Number(a) === Number(b);
  return a === b;
}

/**
 * Insert-only import: re-running creates nothing; a changed value for an
 * existing key is reported as a conflict (a new set version is required)
 * rather than silently rewriting immutable starter data.
 */
export async function importCostBookSet(input: {
  code: string;
  title: string;
  label: string;
  sourceFileName: string | null;
  sourceSha256: string | null;
  entries: CostBookEntryInput[];
  actor: string | null;
}): Promise<ImportOutcome> {
  const { db, S, eq } = await deps();
  let [set] = await db
    .select()
    .from(S.costBookSets)
    .where(eq(S.costBookSets.code, input.code));
  if (!set) {
    [set] = await db
      .insert(S.costBookSets)
      .values({
        code: input.code,
        title: input.title,
        label: input.label,
        sourceFileName: input.sourceFileName,
        sourceSha256: input.sourceSha256,
        importedBy: input.actor,
      })
      .onConflictDoNothing()
      .returning();
    if (!set)
      [set] = await db
        .select()
        .from(S.costBookSets)
        .where(eq(S.costBookSets.code, input.code));
  }
  const existing = await db
    .select()
    .from(S.costBookEntries)
    .where(eq(S.costBookEntries.setId, set.id));
  const byKey = new Map(existing.map((e) => [e.key, e]));
  const conflicts: ImportOutcome["conflicts"] = [];
  const fresh: (typeof S.costBookEntries.$inferInsert)[] = [];
  let unchanged = 0;
  for (const e of input.entries) {
    const old = byKey.get(e.key);
    if (old) {
      const fields = COMPARE.filter(
        (f) => !same((old as Record<string, unknown>)[f], e[f]),
      );
      if (fields.length) conflicts.push({ key: e.key, fields });
      else unchanged++;
      continue;
    }
    fresh.push({
      setId: set.id,
      key: e.key,
      family: e.family,
      trade: e.trade,
      csi: e.csi,
      description: e.description,
      unit: e.unit,
      unitNormalized: e.unitNormalized,
      material: e.material,
      laborHours: e.laborHours,
      package: e.package,
      budgetEquipment: e.budgetEquipment,
      source: e.source,
      notes: e.notes,
      system: e.system,
      action: e.action,
      sizeLabel: e.size?.label ?? null,
      sizeKind: e.size?.kind ?? null,
      sizeOrder: e.size?.order ?? null,
      sourceRow: e.sourceRow,
      raw: JSON.stringify(e.raw),
    });
  }
  for (let i = 0; i < fresh.length; i += 200)
    await db
      .insert(S.costBookEntries)
      .values(fresh.slice(i, i + 200))
      .onConflictDoNothing();
  const total = existing.length + fresh.length;
  await db
    .update(S.costBookSets)
    .set({ rowCount: total })
    .where(eq(S.costBookSets.id, set.id));
  return {
    setId: set.id,
    setCode: set.code,
    created: fresh.length,
    unchanged,
    conflicts,
  };
}

function sizeOf(r: {
  sizeLabel: string | null;
  sizeKind: string | null;
  sizeOrder: number | null;
}): SizeInfo | null {
  return r.sizeKind && r.sizeLabel !== null && r.sizeOrder !== null
    ? {
        label: r.sizeLabel,
        kind: r.sizeKind as SizeInfo["kind"],
        order: r.sizeOrder,
      }
    : null;
}

export async function loadCostBook(setId: number): Promise<{
  set: typeof import("@/server/db/schema").costBookSets.$inferSelect;
  entries: CostBookEntry[];
  company: CompanyRate[];
}> {
  const { db, S, eq } = await deps();
  const [set] = await db
    .select()
    .from(S.costBookSets)
    .where(eq(S.costBookSets.id, setId));
  if (!set) throw new Error("That Price Book no longer exists.");
  const rows = await db
    .select()
    .from(S.costBookEntries)
    .where(eq(S.costBookEntries.setId, setId));
  const co = await db
    .select()
    .from(S.costBookCompanyRates)
    .where(eq(S.costBookCompanyRates.setId, setId));
  return {
    set,
    entries: rows.map((r) => ({
      id: r.id,
      setCode: set.code,
      key: r.key,
      family: r.family,
      trade: r.trade,
      csi: r.csi,
      description: r.description,
      unit: r.unit,
      unitNormalized: r.unitNormalized,
      material: r.material,
      laborHours: r.laborHours,
      package: r.package,
      budgetEquipment: r.budgetEquipment,
      source: r.source,
      notes: r.notes,
      system: r.system as CostBookEntry["system"],
      action: r.action as CostBookEntry["action"],
      size: sizeOf(r),
      sourceRow: r.sourceRow,
      raw: JSON.parse(r.raw),
    })),
    company: co.map((c) => ({
      id: c.id,
      rateKey: c.rateKey,
      version: c.version,
      seedKey: c.seedKey,
      setCode: set.code,
      description: c.description,
      unitNormalized: c.unitNormalized,
      system: c.system as CompanyRate["system"],
      action: c.action as CompanyRate["action"],
      family: c.family,
      size: sizeOf(c),
      material: c.material,
      laborHours: c.laborHours,
      author: c.author,
      effectiveDate: c.effectiveDate,
      reason: c.reason,
      supersededAt: c.supersededAt ? c.supersededAt.toISOString() : null,
      projectId: c.projectId,
    })),
  };
}

/** The Price Book a project explicitly selected, or null (no change in behaviour). */
export async function projectCostBook(projectId: number) {
  const { db, S, eq } = await deps();
  const [sel] = await db
    .select()
    .from(S.projectCostBooks)
    .where(eq(S.projectCostBooks.projectId, projectId));
  if (!sel) return null;
  return { ...(await loadCostBook(sel.setId)), wagePerHour: sel.wagePerHour };
}

/** Ensures the bundled Lumen starter book is imported (idempotent). */
export async function ensureLumenStarter(actor: string | null) {
  const { LUMEN_SET, parseCostBookCsv } = await import("@/lib/costBook/parse");
  const { validateLumen } = await import("@/lib/costBook/lumen");
  const text = (await import("@/lib/costBook/data/lumen-historical-v1.csv?raw"))
    .default;
  const parsed = parseCostBookCsv(text);
  const check = validateLumen(parsed, sha256Hex(text));
  if (!check.ok)
    throw new Error(
      `Lumen starter book failed validation: ${check.problems.join("; ")}`,
    );
  return importCostBookSet({
    code: LUMEN_SET.code,
    title: LUMEN_SET.title,
    label: LUMEN_SET.label,
    sourceFileName: LUMEN_SET.sourceFileName,
    sourceSha256: LUMEN_SET.sourceSha256,
    entries: parsed.entries,
    actor,
  });
}

/**
 * Saves a new company rate version (override of a seed key, or a custom
 * entry). The seed row is never edited; earlier versions stay in history.
 */
export async function saveCompanyRateVersion(
  data: import("@/services/db/costBookService").CompanyRateInput,
  actor: string,
  audited?: {
    actor: import("@/server/cellEdits").Actor;
    requestId: string;
    baseVersion: number | null;
    raws: { material: string | null; laborHours: string | null };
  },
) {
  const { db, S, and, eq, isNull, desc } = await deps();

  let base: {
    seedEntryId: number | null;
    seedKey: string | null;
    description: string;
    unitNormalized: "EA" | "FT" | "LS";
    system: string;
    action: string;
    family: string;
    sizeLabel: string | null;
    sizeKind: string | null;
    sizeOrder: number | null;
  };
  let rateKey: string;
  if (data.seedKey) {
    const [seed] = await db
      .select()
      .from(S.costBookEntries)
      .where(
        and(
          eq(S.costBookEntries.setId, data.setId),
          eq(S.costBookEntries.key, data.seedKey),
        ),
      );
    if (!seed) throw new Error(`No entry ${data.seedKey} in that Price Book.`);
    base = {
      seedEntryId: seed.id,
      seedKey: seed.key,
      description: seed.description,
      unitNormalized: seed.unitNormalized,
      system: seed.system,
      action: seed.action,
      family: seed.family,
      sizeLabel: seed.sizeLabel,
      sizeKind: seed.sizeKind,
      sizeOrder: seed.sizeOrder,
    };
    rateKey = `co:${seed.key}${data.projectId ? `#p${data.projectId}` : ""}`;
  } else {
    const { sizeFromKey } = await import("@/lib/costBook/parse");
    const key = (data.customKey as string).trim();
    const { family, size } = sizeFromKey(key);
    base = {
      seedEntryId: null,
      seedKey: null,
      description: data.description as string,
      unitNormalized: data.unit as "EA" | "FT" | "LS",
      system: data.system as string,
      action: data.action as string,
      family,
      sizeLabel: size?.label ?? null,
      sizeKind: size?.kind ?? null,
      sizeOrder: size?.order ?? null,
    };
    rateKey = `custom:${key}`;
  }
  const [prev] = await db
    .select()
    .from(S.costBookCompanyRates)
    .where(
      and(
        eq(S.costBookCompanyRates.setId, data.setId),
        eq(S.costBookCompanyRates.rateKey, rateKey),
      ),
    )
    .orderBy(desc(S.costBookCompanyRates.version))
    .limit(1);
  const version = (prev?.version ?? 0) + 1;
  if (audited)
    return auditedCompanyVersion(
      data,
      actor,
      audited,
      base,
      rateKey,
      prev ?? null,
      version,
    );
  const [row] = await db
    .insert(S.costBookCompanyRates)
    .values({
      setId: data.setId,
      rateKey,
      version,
      ...base,
      material: data.material,
      laborHours: data.laborHours,
      projectId: data.projectId ?? null,
      author: actor,
      effectiveDate: data.effectiveDate,
      reason: data.reason.trim(),
      fromLine: data.fromLine ?? null,
    })
    .returning();
  // Earlier versions are marked superseded (history) only once this one
  // is in effect; selection itself is by effective date, so a saved
  // future replacement never hides today's rate.
  if (data.effectiveDate <= new Date().toISOString().slice(0, 10))
    await db
      .update(S.costBookCompanyRates)
      .set({ supersededAt: new Date() })
      .where(
        and(
          eq(S.costBookCompanyRates.setId, data.setId),
          eq(S.costBookCompanyRates.rateKey, rateKey),
          isNull(S.costBookCompanyRates.supersededAt),
          (await import("drizzle-orm")).lt(
            S.costBookCompanyRates.version,
            version,
          ),
        ),
      );
  return { rateKey, version, id: row.id };
}

/**
 * Company version with arithmetic entry + change history in ONE transaction:
 * the version insert (unique on set/key/version = the concurrency guard),
 * superseding the earlier version, the raw entries and the change events.
 */
async function auditedCompanyVersion(
  data: import("@/services/db/costBookService").CompanyRateInput,
  author: string,
  audited: NonNullable<Parameters<typeof saveCompanyRateVersion>[2]>,
  base: Record<string, unknown>,
  rateKey: string,
  prev: {
    version: number;
    material: number | null;
    laborHours: number | null;
  } | null,
  version: number,
) {
  const { db, S, and, eq, isNull, lt } = await deps();
  const { StaleEditError, commitEdits, cellInputsFor } = await import(
    "@/server/cellEdits"
  );
  if (
    audited.baseVersion !== null &&
    (prev?.version ?? 0) !== audited.baseVersion
  )
    throw new StaleEditError({
      rowId: rateKey,
      currentRevision: prev?.version ?? 0,
      changedBy: null,
      changedAt: null,
    });
  // Row identity = the company rate (stable across versions).
  const rowId = `${data.setId}:${rateKey}`;
  const prevRaw = prev
    ? await cellInputsFor("cost_book_company_rates", [rowId])
    : [];
  const { liveRaw } = await import("@/lib/cellEditPlan");
  const { typed } = await import("@/lib/editableFields");
  const before = (f: "material" | "laborHours") => {
    const v = prev ? (prev[f] as number | null) : null;
    const c = prevRaw.find((x) => x.field === f);
    return {
      value: v,
      raw: liveRaw(
        c ? { raw: c.rawText, value: c.evaluatedValue } : undefined,
        v,
      ),
    };
  };
  const after = { material: data.material, laborHours: data.laborHours };
  const events = (["material", "laborHours"] as const).map((f) => ({
    field: f,
    operation: (prev ? "update" : "create") as "update" | "create",
    beforeRaw: before(f).raw,
    afterRaw: audited.raws[f],
    beforeValue: typed(before(f).value),
    afterValue: typed(after[f]),
    unit: f === "material" ? "USD" : "h",
  }));
  const writes: PromiseLike<unknown>[] = [
    db.insert(S.costBookCompanyRates).values({
      setId: data.setId,
      rateKey,
      version,
      ...(base as object),
      material: data.material,
      laborHours: data.laborHours,
      projectId: data.projectId ?? null,
      author,
      effectiveDate: data.effectiveDate,
      reason: data.reason.trim(),
      fromLine: data.fromLine ?? null,
    } as typeof S.costBookCompanyRates.$inferInsert),
  ];
  if (data.effectiveDate <= new Date().toISOString().slice(0, 10))
    writes.push(
      db
        .update(S.costBookCompanyRates)
        .set({ supersededAt: new Date() })
        .where(
          and(
            eq(S.costBookCompanyRates.setId, data.setId),
            eq(S.costBookCompanyRates.rateKey, rateKey),
            isNull(S.costBookCompanyRates.supersededAt),
            lt(S.costBookCompanyRates.version, version),
          ),
        ),
    );
  const r = await commitEdits({
    entityTable: "cost_book_company_rates",
    scopeKey: `cost_book:set:${data.setId}`,
    projectId: data.projectId ?? null,
    requestId: audited.requestId,
    actor: audited.actor,
    rows: [
      {
        rowId,
        rowLabel: `${rateKey} v${version}`,
        baseRevision: null,
        domainWrite: writes,
        cells: (["material", "laborHours"] as const)
          .filter((f) => audited.raws[f] !== null)
          .map((f) => ({
            field: f,
            raw: audited.raws[f],
            value: after[f],
            unit: f === "material" ? "USD" : "h",
          })),
        events,
      },
    ],
  });
  const [row] = await db
    .select({
      id: S.costBookCompanyRates.id,
      version: S.costBookCompanyRates.version,
    })
    .from(S.costBookCompanyRates)
    .where(
      and(
        eq(S.costBookCompanyRates.setId, data.setId),
        eq(S.costBookCompanyRates.rateKey, rateKey),
      ),
    )
    .orderBy((await import("drizzle-orm")).desc(S.costBookCompanyRates.version))
    .limit(1);
  return {
    rateKey,
    version: row?.version ?? version,
    id: row?.id ?? 0,
    status: r.status,
  };
}
