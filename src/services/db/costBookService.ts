/**
 * Price Books — named, versioned historical rate sets (e.g. the Lumen starter
 * book). Every call requires a signed-in workspace member; project calls also
 * check the project exists. Starter rows are immutable; company changes are
 * new versions. Nothing is applied to a project until it is selected.
 */
import { createServerFn } from "@tanstack/react-start";
import type { HeaderMapping } from "@/lib/costBook/parse";
import type { RateResolution } from "@/lib/costBook/resolve";

async function deps() {
  const { getDb } = await import("@/server/dbHandle");
  const S = await import("@/server/db/schema");
  const o = await import("drizzle-orm");
  return { db: await getDb(), S, ...o };
}

async function requireProject(projectId: number) {
  const { db, S, eq } = await deps();
  const [p] = await db
    .select({ id: S.projects.id })
    .from(S.projects)
    .where(eq(S.projects.id, projectId));
  if (!p) throw new Error("That project does not exist.");
}

function who(v: { name?: string | null; email?: string | null }) {
  return v.name ?? v.email ?? "unknown user";
}

export type CostBookSetSummary = {
  id: number;
  code: string;
  title: string;
  label: string;
  rowCount: number;
  sourceFileName: string | null;
  sourceSha256: string | null;
  importedAt: string;
  importedBy: string | null;
};

export const listCostBookSets = createServerFn({ method: "GET" }).handler(
  async (): Promise<CostBookSetSummary[]> => {
    await (await import("@/server/viewer")).requireViewer("view Price Books");
    const { db, S, asc } = await deps();
    const rows = await db
      .select()
      .from(S.costBookSets)
      .orderBy(asc(S.costBookSets.id));
    return rows.map((r) => ({
      id: r.id,
      code: r.code,
      title: r.title,
      label: r.label,
      rowCount: r.rowCount,
      sourceFileName: r.sourceFileName,
      sourceSha256: r.sourceSha256,
      importedAt: r.importedAt.toISOString(),
      importedBy: r.importedBy,
    }));
  },
);

/** Imports the bundled Lumen starter book (idempotent; never auto-selected). */
export const importLumenStarter = createServerFn({ method: "POST" }).handler(
  async () => {
    const v = await (await import("@/server/viewer")).requireViewer(
      "import a Price Book",
    );
    const { ensureLumenStarter } = await import("@/server/costBook/store");
    return ensureLumenStarter(who(v));
  },
);

export type CostBookEntryView = {
  id: number;
  key: string;
  trade: string;
  csi: string | null;
  description: string;
  unit: string;
  unitNormalized: string;
  material: number | null;
  laborHours: number | null;
  package: string | null;
  budgetEquipment: number | null;
  source: string | null;
  notes: string | null;
  system: string;
  action: string;
  size: string | null;
  sourceRow: number;
  company: {
    rateKey: string;
    version: number;
    material: number | null;
    laborHours: number | null;
    author: string;
    effectiveDate: string;
    reason: string;
    projectId: number | null;
  }[];
};

export const listCostBookEntries = createServerFn({ method: "GET" })
  .inputValidator(
    (input: { setId: number; q?: string; trade?: string; unit?: string }) =>
      input,
  )
  .handler(async ({ data }): Promise<CostBookEntryView[]> => {
    await (await import("@/server/viewer")).requireViewer("view Price Books");
    const { loadCostBook } = await import("@/server/costBook/store");
    const { applicableVersion } = await import("@/lib/costBook/resolve");
    const { entries, company } = await loadCostBook(data.setId);
    const q = (data.q ?? "").trim().toLowerCase();
    return entries
      .filter(
        (e) =>
          (!data.trade || e.trade === data.trade) &&
          (!data.unit || e.unit === data.unit) &&
          (!q ||
            e.key.toLowerCase().includes(q) ||
            e.description.toLowerCase().includes(q)),
      )
      .sort((a, b) => a.sourceRow - b.sourceRow)
      .map((e) => ({
        id: e.id,
        key: e.key,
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
        size: e.size ? `${e.size.label} (${e.size.kind})` : null,
        sourceRow: e.sourceRow,
        company: (() => {
          // Version applying today (company-wide and per project).
          const today = new Date().toISOString().slice(0, 10);
          const mine = company.filter((c) => c.seedKey === e.key);
          const projects = [...new Set(mine.map((c) => c.projectId))];
          return projects
            .map((p) =>
              applicableVersion(
                mine.filter((c) => c.projectId === p),
                today,
                p,
              ),
            )
            .filter((c): c is NonNullable<typeof c> => !!c);
        })().map((c) => ({
          rateKey: c.rateKey,
          version: c.version,
          material: c.material,
          laborHours: c.laborHours,
          author: c.author,
          effectiveDate: c.effectiveDate,
          reason: c.reason,
          projectId: c.projectId,
        })),
      }));
  });

export type ProjectCostBookView = {
  setId: number;
  code: string;
  title: string;
  label: string;
  wagePerHour: number | null;
  selectedBy: string | null;
  selectedAt: string;
} | null;

export const getProjectCostBook = createServerFn({ method: "GET" })
  .inputValidator((projectId: number) => projectId)
  .handler(async ({ data: projectId }): Promise<ProjectCostBookView> => {
    await (await import("@/server/viewer")).requireViewer("view Price Books");
    await requireProject(projectId);
    const { db, S, eq } = await deps();
    const [row] = await db
      .select({
        setId: S.projectCostBooks.setId,
        wagePerHour: S.projectCostBooks.wagePerHour,
        selectedBy: S.projectCostBooks.selectedBy,
        selectedAt: S.projectCostBooks.selectedAt,
        code: S.costBookSets.code,
        title: S.costBookSets.title,
        label: S.costBookSets.label,
      })
      .from(S.projectCostBooks)
      .innerJoin(
        S.costBookSets,
        eq(S.costBookSets.id, S.projectCostBooks.setId),
      )
      .where(eq(S.projectCostBooks.projectId, projectId));
    return row ? { ...row, selectedAt: row.selectedAt.toISOString() } : null;
  });

/** Explicit per-project selection; setId null returns to the catalogue. */
export const selectProjectCostBook = createServerFn({ method: "POST" })
  // The labour wage is NOT taken here: the estimate's labour rate comes
  // from the one settings contract (Rates & markups), so a wage stored with
  // the book would be an input the pricing/export path never reads.
  .inputValidator((input: { projectId: number; setId: number | null }) => input)
  .handler(async ({ data }) => {
    const v = await (await import("@/server/viewer")).requireViewer(
      "select a Price Book",
    );
    await requireProject(data.projectId);
    const { db, S, eq } = await deps();
    if (data.setId === null) {
      await db
        .delete(S.projectCostBooks)
        .where(eq(S.projectCostBooks.projectId, data.projectId));
      return { ok: true, ...(await repriceAfterRateChange(data.projectId)) };
    }
    const [set] = await db
      .select()
      .from(S.costBookSets)
      .where(eq(S.costBookSets.id, data.setId));
    if (!set) throw new Error("That Price Book does not exist.");
    await db
      .insert(S.projectCostBooks)
      .values({
        projectId: data.projectId,
        setId: data.setId,
        wagePerHour: null,
        selectedBy: who(v),
      })
      .onConflictDoUpdate({
        target: S.projectCostBooks.projectId,
        set: {
          setId: data.setId,
          wagePerHour: null,
          selectedBy: who(v),
          selectedAt: new Date(),
        },
      });
    // Saved takeoffs are repriced now from their stored quantities.
    return { ok: true, ...(await repriceAfterRateChange(data.projectId)) };
  });

/** Shows exactly how a description would resolve, with match reasons. */
export const previewCostBookMatch = createServerFn({ method: "POST" })
  .inputValidator(
    (input: {
      setId: number;
      description: string;
      unit: string;
      system: string;
      action: string;
      projectId?: number | null;
    }) => input,
  )
  .handler(async ({ data }): Promise<RateResolution> => {
    await (await import("@/server/viewer")).requireViewer("view Price Books");
    const { loadCostBook } = await import("@/server/costBook/store");
    const R = await import("@/lib/costBook/resolve");
    const { entries, company } = await loadCostBook(data.setId);
    const system = data.system as Parameters<typeof R.resolveRate>[0]["system"];
    const action = data.action as Parameters<typeof R.resolveRate>[0]["action"];
    const { categoryOf } = await import("@/lib/takeoff/itemCategory");
    const installFamily = R.familyFor({
      category: categoryOf({
        trade: data.system,
        description: data.description,
      }),
      description: data.description,
      unit: data.unit,
    });
    const family = R.actionFamilyFor({
      action,
      system,
      installFamily,
      unit: data.unit,
    });
    return R.resolveRate(
      {
        unit: data.unit,
        system,
        action,
        family,
        size: R.sizeFor(installFamily, data.description),
        description: data.description,
        projectId: data.projectId ?? null,
      },
      entries,
      company,
    );
  });

export type CompanyRateInput = {
  setId: number;
  /** Seed key to override, or null for a new custom entry. */
  seedKey: string | null;
  customKey?: string;
  description?: string;
  unit?: "EA" | "FT" | "LS";
  system?: string;
  action?: string;
  material: number | null;
  laborHours: number | null;
  effectiveDate: string;
  reason: string;
  projectId?: number | null;
  fromLine?: string | null;
  /**
   * Raw cell entries (e.g. "12.5+3"). When given, the SERVER evaluates them
   * and ignores `material` / `laborHours` from the caller.
   */
  materialRaw?: string | null;
  laborHoursRaw?: string | null;
  /** Version the editor saw (stale saves are refused). */
  baseVersion?: number | null;
  requestId?: string | null;
};

function validateCompany(input: CompanyRateInput) {
  if (!input.reason?.trim()) throw new Error("A reason is required.");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input.effectiveDate))
    throw new Error("Effective date must be YYYY-MM-DD.");
  for (const [k, v] of [
    ["material", input.material],
    ["labour hours", input.laborHours],
  ] as const)
    if (v !== null && !(Number.isFinite(v) && v >= 0))
      throw new Error(`${k} must be blank, zero or a positive number.`);
  if (
    !input.seedKey &&
    !(
      input.customKey &&
      input.description &&
      input.unit &&
      input.system &&
      input.action
    )
  )
    throw new Error(
      "A custom entry needs a key, description, unit, system and action.",
    );
  return input;
}

/** Saves a new company version; the previous version is superseded, not edited. */
export const saveCompanyRate = createServerFn({ method: "POST" })
  .inputValidator(validateCompany)
  .handler(async ({ data }) => {
    const v = await (await import("@/server/viewer")).requireViewer(
      "edit company rates",
    );
    if (data.projectId) await requireProject(data.projectId);
    const { saveCompanyRateVersion } = await import("@/server/costBook/store");
    if (data.materialRaw === undefined && data.laborHoursRaw === undefined) {
      const saved = await saveCompanyRateVersion(data, who(v));
      await repriceAfterRateChange(data.projectId ?? null);
      return saved;
    }
    // Arithmetic entry: evaluate on the server (authoritative).
    const { evaluateCell } = await import("@/lib/numericExpression");
    const { EDITABLE_TABLES } = await import("@/lib/editableFields");
    const F = EDITABLE_TABLES.cost_book_company_rates.fields;
    const m = evaluateCell(data.materialRaw ?? "", F.material);
    const h = evaluateCell(data.laborHoursRaw ?? "", F.laborHours);
    if (!m.ok) throw new Error(`Material: ${m.error}`);
    if (!h.ok) throw new Error(`Hours: ${h.error}`);
    const { sessionActor, validRequestId } = await import("@/server/cellEdits");
    const saved = await saveCompanyRateVersion(
      { ...data, material: m.stored, laborHours: h.stored },
      who(v),
      {
        actor: await sessionActor("edit company rates"),
        requestId: validRequestId(data.requestId),
        baseVersion: data.baseVersion ?? null,
        raws: { material: m.raw || null, laborHours: h.raw || null },
      },
    );
    await repriceAfterRateChange(data.projectId ?? null);
    return saved;
  });

/**
 * Draft takeoffs priced from a Price Book pick up a changed company rate at
 * once (stored quantities, no re-reading). A repricing failure never undoes
 * the saved rate.
 */
async function repriceAfterRateChange(projectId: number | null): Promise<{
  /** "repriced" only when every draft was repriced now. */
  repriceStatus: "repriced" | "pending" | "failed" | "none";
  repriced: number;
  pending: number;
  failed: number;
  repriceError: string | null;
}> {
  const sum = { repriced: 0, pending: 0, failed: 0 };
  let repriceError: string | null = null;
  try {
    const { repriceProjectTakeoffs } = await import(
      "@/server/takeoff/lightingPackage"
    );
    let ids: number[] = projectId ? [projectId] : [];
    if (!projectId) {
      const { db, S } = await deps();
      ids = (
        await db
          .select({ projectId: S.projectCostBooks.projectId })
          .from(S.projectCostBooks)
      ).map((r) => r.projectId);
    }
    for (const id of ids) {
      const r = await repriceProjectTakeoffs(id);
      sum.repriced += r.repriced;
      sum.pending += r.pending;
      sum.failed += r.failed.length;
      repriceError ??= r.failed[0]?.error ?? null;
    }
  } catch (e) {
    sum.failed++;
    repriceError = e instanceof Error ? e.message : String(e);
    console.error("Reprice after rate change failed:", repriceError);
  }
  return {
    repriceStatus: sum.failed
      ? "failed"
      : sum.pending
        ? "pending"
        : sum.repriced
          ? "repriced"
          : "none",
    ...sum,
    repriceError,
  };
}

export const listCompanyRateHistory = createServerFn({ method: "GET" })
  .inputValidator((input: { setId: number; rateKey?: string }) => input)
  .handler(async ({ data }) => {
    await (await import("@/server/viewer")).requireViewer("view Price Books");
    const { db, S, and, eq, desc } = await deps();
    const rows = await db
      .select()
      .from(S.costBookCompanyRates)
      .where(
        data.rateKey
          ? and(
              eq(S.costBookCompanyRates.setId, data.setId),
              eq(S.costBookCompanyRates.rateKey, data.rateKey),
            )
          : eq(S.costBookCompanyRates.setId, data.setId),
      )
      .orderBy(desc(S.costBookCompanyRates.createdAt));
    const { cellInputsFor } = await import("@/server/cellEdits");
    const raws = await cellInputsFor("cost_book_company_rates", [
      ...new Set(rows.map((r) => `${r.setId}:${r.rateKey}`)),
    ]);
    const latest = new Map<string, number>();
    for (const r of rows)
      latest.set(r.rateKey, Math.max(latest.get(r.rateKey) ?? 0, r.version));
    return rows.map((r) => {
      const rid = `${r.setId}:${r.rateKey}`;
      // Only the latest version can carry the saved entry, and only while
      // it still evaluates to the stored value.
      const raw = (f: "material" | "laborHours") => {
        if (latest.get(r.rateKey) !== r.version) return null;
        const c = raws.find((x) => x.rowId === rid && x.field === f);
        return c && (c.evaluatedValue ?? null) === (r[f] ?? null)
          ? c.rawText
          : null;
      };
      return {
        ...r,
        materialRaw: raw("material"),
        laborHoursRaw: raw("laborHours"),
        supersededAt: r.supersededAt?.toISOString() ?? null,
        createdAt: r.createdAt.toISOString(),
      };
    });
  });

// ─── file import / export ───────────────────────────────────────────────

function gridFromFile(fileName: string, bytes: Buffer) {
  return import("@/lib/costBook/grid").then((m) =>
    m.gridFromUpload(fileName, bytes),
  );
}

export type CostBookImportPreview = {
  rows: number;
  errors: { line: number; message: string }[];
  duplicates: { key: string; lines: number[] }[];
  header: string[];
  sample: {
    key: string;
    description: string;
    unit: string;
    material: number | null;
    laborHours: number | null;
    sourceRow: number;
  }[];
  /** Existing set with this code: which keys are new / unchanged / differ. */
  versus: { created: number; unchanged: number; conflicts: number } | null;
  sha256: string;
};

export const previewCostBookImport = createServerFn({ method: "POST" })
  .inputValidator(
    (input: {
      fileName: string;
      base64: string;
      code?: string;
      mapping?: HeaderMapping;
    }) => {
      if (input.base64.length > 14_000_000)
        throw new Error("File is too large (max ~10 MB).");
      return input;
    },
  )
  .handler(async ({ data }): Promise<CostBookImportPreview> => {
    await (await import("@/server/viewer")).requireViewer(
      "import a Price Book",
    );
    const bytes = Buffer.from(data.base64, "base64");
    const grid = await gridFromFile(data.fileName, bytes);
    const { parseCostBookRows } = await import("@/lib/costBook/parse");
    const parsed = parseCostBookRows(grid, data.mapping);
    const { sha256Hex } = await import("@/server/costBook/store");
    let versus: CostBookImportPreview["versus"] = null;
    if (data.code) {
      const { db, S, eq } = await deps();
      const [set] = await db
        .select()
        .from(S.costBookSets)
        .where(eq(S.costBookSets.code, data.code));
      if (set) {
        const { loadCostBook } = await import("@/server/costBook/store");
        const { entries } = await loadCostBook(set.id);
        const have = new Map(entries.map((e) => [e.key, e]));
        let created = 0;
        let unchanged = 0;
        let conflicts = 0;
        for (const e of parsed.entries) {
          const o = have.get(e.key);
          if (!o) created++;
          else if (
            o.material === e.material &&
            o.laborHours === e.laborHours &&
            o.description === e.description &&
            o.unit === e.unit
          )
            unchanged++;
          else conflicts++;
        }
        versus = { created, unchanged, conflicts };
      }
    }
    return {
      rows: parsed.entries.length,
      errors: parsed.errors,
      duplicates: parsed.duplicates,
      header: grid[0]?.cells ?? [],
      sample: parsed.entries.slice(0, 20).map((e) => ({
        key: e.key,
        description: e.description,
        unit: e.unit,
        material: e.material,
        laborHours: e.laborHours,
        sourceRow: e.sourceRow,
      })),
      versus,
      sha256: sha256Hex(bytes),
    };
  });

/** Imports a reviewed file as a NEW named set (or adds missing keys to it). */
export const commitCostBookImport = createServerFn({ method: "POST" })
  .inputValidator(
    (input: {
      fileName: string;
      base64: string;
      code: string;
      title: string;
      mapping?: HeaderMapping;
    }) => {
      if (!/^[a-z0-9][a-z0-9-]{2,60}$/.test(input.code))
        throw new Error(
          "Set code must be 3-60 lowercase letters, digits or dashes.",
        );
      if (!input.title.trim()) throw new Error("A title is required.");
      return input;
    },
  )
  .handler(async ({ data }) => {
    const v = await (await import("@/server/viewer")).requireViewer(
      "import a Price Book",
    );
    const bytes = Buffer.from(data.base64, "base64");
    const grid = await gridFromFile(data.fileName, bytes);
    const { parseCostBookRows } = await import("@/lib/costBook/parse");
    const parsed = parseCostBookRows(grid, data.mapping);
    if (parsed.errors.length || parsed.duplicates.length)
      throw new Error(
        `Fix ${parsed.errors.length} error(s) and ${parsed.duplicates.length} duplicate key(s) before importing.`,
      );
    const { importCostBookSet, sha256Hex } = await import(
      "@/server/costBook/store"
    );
    return importCostBookSet({
      code: data.code,
      title: data.title.trim(),
      label: "Imported data — requires review",
      sourceFileName: data.fileName,
      sourceSha256: sha256Hex(bytes),
      entries: parsed.entries,
      actor: who(v),
    });
  });

/** CSV of the seed rows plus the active company version for each key. */
export const exportCostBookCsv = createServerFn({ method: "GET" })
  .inputValidator((setId: number) => setId)
  .handler(async ({ data: setId }) => {
    await (await import("@/server/viewer")).requireViewer(
      "export a Price Book",
    );
    const { loadCostBook } = await import("@/server/costBook/store");
    const { set, entries, company } = await loadCostBook(setId);
    const q = (v: unknown) => {
      if (v === null || v === undefined) return "";
      const s = String(v);
      return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
    };
    const head = [
      "key",
      "trade",
      "csi",
      "description",
      "unit",
      "material",
      "labor_hours",
      "package",
      "budget_equipment",
      "source",
      "notes",
      "company_rate_key",
      "company_version",
      "company_material",
      "company_labor_hours",
      "company_author",
      "company_effective_date",
      "company_reason",
    ];
    const lines = [head.join(",")];
    const today = new Date().toISOString().slice(0, 10);
    const { applicableVersion } = await import("@/lib/costBook/resolve");
    for (const e of [...entries].sort((a, b) => a.sourceRow - b.sourceRow)) {
      const c = applicableVersion(
        company.filter((x) => x.seedKey === e.key && x.projectId === null),
        today,
        null,
      );
      lines.push(
        [
          ...Object.values(e.raw),
          c?.rateKey,
          c?.version,
          c?.material,
          c?.laborHours,
          c?.author,
          c?.effectiveDate,
          c?.reason,
        ]
          .map(q)
          .join(","),
      );
    }
    const customKeys = [
      ...new Set(
        company
          .filter((x) => !x.seedKey && x.projectId === null)
          .map((x) => x.rateKey),
      ),
    ];
    for (const c of customKeys
      .map((k) =>
        applicableVersion(
          company.filter((x) => x.rateKey === k && x.projectId === null),
          today,
          null,
        ),
      )
      .filter((x): x is NonNullable<typeof x> => !!x))
      lines.push(
        [
          c.rateKey.replace(/^custom:/, ""),
          "",
          "",
          c.description,
          c.unitNormalized,
          "",
          "",
          "",
          "",
          "company custom entry",
          "",
          c.rateKey,
          c.version,
          c.material,
          c.laborHours,
          c.author,
          c.effectiveDate,
          c.reason,
        ]
          .map(q)
          .join(","),
      );
    return { fileName: `${set.code}.csv`, csv: `${lines.join("\r\n")}\r\n` };
  });
