/**
 * Shared equipment & materials library — server functions.
 *
 * Access: the app has one access level (signed-in workspace member); every
 * function calls `requireViewer`. The library is workspace-wide.
 *
 * Projects never read library values live: a takeoff row stores a SNAPSHOT
 * (`takeoff_rows.catalogue_match`) when the reviewer confirms a selection, and
 * the costing sheet stores the copied numbers. Editing or archiving a library
 * record therefore never reprices an existing estimate; `previewLibraryUpdate`
 * + `applyLibraryUpdate` is the only, explicit, way to refresh.
 */
import { createServerFn, createServerOnlyFn } from "@tanstack/react-start";
import type { CatalogueSelection, LibraryItem } from "@/lib/catalogue/match";
import type {
  CatalogueCategory,
  CatalogueLaborStatus,
  CataloguePriceStatus,
  ImportLineFlag,
} from "@/server/db/schema";
import type { Discipline } from "@/lib/takeoff/types";

async function deps() {
  const { getDb } = await import("@/server/dbHandle");
  const S = await import("@/server/db/schema");
  const o = await import("drizzle-orm");
  return { db: await getDb(), S, ...o };
}

async function requireViewerName(action: string) {
  const { requireViewer } = await import("@/server/viewer");
  const v = await requireViewer(action);
  return v.name ?? v.email ?? null;
}

const clean = (s: string | null | undefined) => {
  const t = (s ?? "").trim();
  return t === "" ? null : t;
};

function finiteOrNull(n: number | null | undefined, what: string) {
  if (n === null || n === undefined) return null;
  if (!Number.isFinite(n) || n < 0)
    throw new Error(`${what} must be zero or more.`);
  return n;
}

// ─── Library read ──────────────────────────────────────────────────────────

export type LibraryRow = Omit<LibraryItem, "prices" | "labor"> & {
  prices: (LibraryItem["prices"][number] & {
    archived: boolean;
    currency: string;
  })[];
  labor: (LibraryItem["labor"][number] & { archived: boolean })[];
  category: CatalogueCategory;
  active: boolean;
  notes: string | null;
  updatedAt: string;
};

async function loadLibrary(
  opts: { includeArchived?: boolean } = {},
): Promise<LibraryRow[]> {
  const { db, S, asc } = await deps();
  const [items, prices, labor] = await Promise.all([
    db
      .select()
      .from(S.catalogueItems)
      .orderBy(asc(S.catalogueItems.description)),
    db.select().from(S.cataloguePrices),
    db.select().from(S.catalogueLabor),
  ]);
  return items
    .filter((i) => opts.includeArchived || i.active)
    .map((i) => ({
      id: i.id,
      code: i.code,
      description: i.description,
      category: i.category,
      discipline: i.discipline,
      manufacturer: i.manufacturer,
      model: i.model,
      material: i.material,
      size: i.size,
      ratings: i.ratings,
      unit: i.unit,
      aliases: JSON.parse(i.aliases) as string[],
      active: i.active,
      notes: i.notes,
      updatedAt: i.updatedAt.toISOString(),
      prices: prices
        .filter(
          (p) => p.itemId === i.id && (opts.includeArchived || !p.archived),
        )
        .map((p) => ({
          id: p.id,
          unit: p.unit,
          unitCost: p.unitCost,
          status: p.status,
          supplier: p.supplier,
          effectiveDate: p.effectiveDate,
          source: p.source,
          sourceRef: p.sourceRef,
          currency: p.currency,
          archived: p.archived,
        })),
      labor: labor
        .filter(
          (l) => l.itemId === i.id && (opts.includeArchived || !l.archived),
        )
        .map((l) => ({
          id: l.id,
          task: l.task,
          method: l.method,
          unit: l.unit,
          hoursPerUnit: l.hoursPerUnit,
          status: l.status,
          effectiveDate: l.effectiveDate,
          source: l.source,
          sourceRef: l.sourceRef,
          archived: l.archived,
        })),
    }));
}

export const listLibrary = createServerFn({ method: "GET" })
  .inputValidator((input: { includeArchived?: boolean }) => input)
  .handler(async ({ data }) => {
    await requireViewerName("view the equipment library");
    return loadLibrary(data);
  });

// ─── Items ────────────────────────────────────────────────────────────────

export type ItemInput = {
  id?: number;
  description: string;
  category: CatalogueCategory;
  discipline: Discipline | null;
  manufacturer?: string | null;
  model?: string | null;
  material?: string | null;
  size?: string | null;
  ratings?: string | null;
  unit: string;
  aliases?: string[];
  notes?: string | null;
};

async function insertItem(input: ItemInput, by: string | null) {
  const { db, S, eq } = await deps();
  const description = clean(input.description);
  if (!description) throw new Error("Enter a description.");
  const unit = clean(input.unit)?.toUpperCase();
  if (!unit) throw new Error("Enter a unit (e.g. EA or LF).");
  const values = {
    description,
    category: input.category,
    discipline: input.discipline,
    manufacturer: clean(input.manufacturer),
    model: clean(input.model),
    material: clean(input.material),
    size: clean(input.size),
    ratings: clean(input.ratings),
    unit,
    aliases: JSON.stringify(
      (input.aliases ?? []).map((a) => a.trim()).filter(Boolean),
    ),
    notes: clean(input.notes),
  };
  if (input.id) {
    const [row] = await db
      .update(S.catalogueItems)
      .set({ ...values, updatedAt: new Date() })
      .where(eq(S.catalogueItems.id, input.id))
      .returning();
    if (!row) throw new Error("That library item no longer exists.");
    return row;
  }
  // Insert with a temporary unique code, then derive the stable code from the id.
  const tmp = `TMP-${crypto.randomUUID()}`;
  const [row] = await db
    .insert(S.catalogueItems)
    .values({ ...values, code: tmp, createdBy: by })
    .returning();
  const [done] = await db
    .update(S.catalogueItems)
    .set({ code: `EQ-${String(row.id).padStart(6, "0")}` })
    .where(eq(S.catalogueItems.id, row.id))
    .returning();
  return done;
}

export const saveLibraryItem = createServerFn({ method: "POST" })
  .inputValidator((input: ItemInput) => input)
  .handler(async ({ data }) =>
    insertItem(data, await requireViewerName("edit the equipment library")),
  );

export const setLibraryItemActive = createServerFn({ method: "POST" })
  .inputValidator((input: { id: number; active: boolean }) => input)
  .handler(async ({ data }) => {
    await requireViewerName("archive library items");
    const { db, S, eq } = await deps();
    await db
      .update(S.catalogueItems)
      .set({ active: data.active, updatedAt: new Date() })
      .where(eq(S.catalogueItems.id, data.id));
    return { ok: true };
  });

// ─── Prices ───────────────────────────────────────────────────────────────

export type PriceInput = {
  id?: number;
  itemId: number;
  unit: string;
  unitCost: number | null;
  currency?: string;
  supplier?: string | null;
  effectiveDate?: string | null;
  source?: string | null;
  status: CataloguePriceStatus;
};

export const saveLibraryPrice = createServerFn({ method: "POST" })
  .inputValidator((input: PriceInput) => input)
  .handler(async ({ data }) => {
    const by = await requireViewerName("edit library prices");
    const { db, S, eq } = await deps();
    const unitCost = finiteOrNull(data.unitCost, "Unit cost");
    if (data.status !== "quote_required" && unitCost === null)
      throw new Error(
        "Enter a unit cost, or mark the price as quote required.",
      );
    const values = {
      itemId: data.itemId,
      unit: (clean(data.unit) ?? "EA").toUpperCase(),
      unitCost,
      currency: clean(data.currency) ?? "USD",
      supplier: clean(data.supplier),
      effectiveDate: clean(data.effectiveDate),
      source: clean(data.source),
      status: data.status,
    };
    if (data.id) {
      const [row] = await db
        .update(S.cataloguePrices)
        .set({ ...values, updatedAt: new Date() })
        .where(eq(S.cataloguePrices.id, data.id))
        .returning();
      return row;
    }
    const [row] = await db
      .insert(S.cataloguePrices)
      .values({
        ...values,
        source: values.source ?? "Entered manually",
        createdBy: by,
      })
      .returning();
    return row;
  });

export const archiveLibraryPrice = createServerFn({ method: "POST" })
  .inputValidator((input: { id: number; archived: boolean }) => input)
  .handler(async ({ data }) => {
    await requireViewerName("archive library prices");
    const { db, S, eq } = await deps();
    await db
      .update(S.cataloguePrices)
      .set({ archived: data.archived, updatedAt: new Date() })
      .where(eq(S.cataloguePrices.id, data.id));
    return { ok: true };
  });

// ─── Installation standards ───────────────────────────────────────────────

export type LaborInput = {
  id?: number;
  itemId: number;
  task: string;
  method?: string | null;
  unit: string;
  hoursPerUnit: number | null;
  source?: string | null;
  effectiveDate?: string | null;
  status: CatalogueLaborStatus;
};

export const saveLibraryLabor = createServerFn({ method: "POST" })
  .inputValidator((input: LaborInput) => input)
  .handler(async ({ data }) => {
    const by = await requireViewerName("edit installation times");
    const { db, S, eq } = await deps();
    const hoursPerUnit = finiteOrNull(data.hoursPerUnit, "Hours per unit");
    if (data.status === "approved" && hoursPerUnit === null)
      throw new Error("An approved installation time needs hours per unit.");
    const values = {
      itemId: data.itemId,
      task: clean(data.task) ?? "Install",
      method: clean(data.method),
      unit: (clean(data.unit) ?? "EA").toUpperCase(),
      hoursPerUnit,
      source: clean(data.source),
      effectiveDate: clean(data.effectiveDate),
      status: data.status,
    };
    if (data.id) {
      const [row] = await db
        .update(S.catalogueLabor)
        .set({ ...values, updatedAt: new Date() })
        .where(eq(S.catalogueLabor.id, data.id))
        .returning();
      return row;
    }
    const [row] = await db
      .insert(S.catalogueLabor)
      .values({
        ...values,
        source: values.source ?? "Entered manually",
        createdBy: by,
      })
      .returning();
    return row;
  });

export const archiveLibraryLabor = createServerFn({ method: "POST" })
  .inputValidator((input: { id: number; archived: boolean }) => input)
  .handler(async ({ data }) => {
    await requireViewerName("archive installation times");
    const { db, S, eq } = await deps();
    await db
      .update(S.catalogueLabor)
      .set({ archived: data.archived, updatedAt: new Date() })
      .where(eq(S.catalogueLabor.id, data.id));
    return { ok: true };
  });

// ─── Hourly labour rates per discipline ───────────────────────────────────

export type DisciplineRates = Record<
  Discipline,
  { rate: number; source: string; scope: "project" | "workspace" | "default" }
>;

export const resolveDisciplineRates = createServerOnlyFn(
  async (projectId: number | null): Promise<DisciplineRates> => {
    const { db, S } = await deps();
    const { DEFAULT_DISCIPLINE_RATES } = await import("@/lib/catalogue/match");
    const rows = await db.select().from(S.laborRates);
    const out = {} as DisciplineRates;
    for (const d of ["electrical", "fire_alarm", "communications"] as const) {
      const p = projectId
        ? rows.find((r) => r.projectId === projectId && r.discipline === d)
        : undefined;
      const w = rows.find((r) => r.projectId === null && r.discipline === d);
      out[d] = p
        ? {
            rate: p.hourlyRate,
            source: p.source ?? "Project rate",
            scope: "project",
          }
        : w
          ? {
              rate: w.hourlyRate,
              source: w.source ?? "Workspace rate",
              scope: "workspace",
            }
          : {
              rate: DEFAULT_DISCIPLINE_RATES[d],
              source: "Reference workbook default",
              scope: "default",
            };
    }
    return out;
  },
);

export const getDisciplineRates = createServerFn({ method: "GET" })
  .inputValidator((input: { projectId: number | null }) => input)
  .handler(async ({ data }) => {
    await requireViewerName("view labour rates");
    return resolveDisciplineRates(data.projectId);
  });

export const setDisciplineRate = createServerFn({ method: "POST" })
  .inputValidator(
    (input: {
      projectId: number | null;
      discipline: Discipline;
      hourlyRate: number | null;
    }) => input,
  )
  .handler(async ({ data }) => {
    const by = await requireViewerName("set labour rates");
    const { db, S, and, eq, isNull } = await deps();
    const scope = and(
      data.projectId === null
        ? isNull(S.laborRates.projectId)
        : eq(S.laborRates.projectId, data.projectId),
      eq(S.laborRates.discipline, data.discipline),
    );
    await db.delete(S.laborRates).where(scope);
    if (data.hourlyRate !== null) {
      const rate = finiteOrNull(data.hourlyRate, "Hourly rate");
      await db.insert(S.laborRates).values({
        projectId: data.projectId,
        discipline: data.discipline,
        hourlyRate: rate!,
        source: `Set by ${by ?? "a workspace member"}`,
      });
    }
    return resolveDisciplineRates(data.projectId);
  });

// ─── Reviewed workbook import ─────────────────────────────────────────────

export const listLibraryImports = createServerFn({ method: "GET" }).handler(
  async () => {
    await requireViewerName("view library imports");
    const { db, S, desc, sql } = await deps();
    return db
      .select({
        id: S.catalogueImports.id,
        filename: S.catalogueImports.filename,
        status: S.catalogueImports.status,
        createdAt: S.catalogueImports.createdAt,
        appliedAt: S.catalogueImports.appliedAt,
        createdBy: S.catalogueImports.createdBy,
        lines: sql<number>`(select count(*)::int from catalogue_import_lines l where l.import_id = "catalogue_imports"."id")`,
      })
      .from(S.catalogueImports)
      .orderBy(desc(S.catalogueImports.id));
  },
);

export const stageLibraryImport = createServerFn({ method: "POST" })
  .inputValidator((input: { fileId: number }) => input)
  .handler(async ({ data }) => {
    const by = await requireViewerName("import a price workbook");
    const { db, S, eq } = await deps();
    const [file] = await db
      .select()
      .from(S.files)
      .where(eq(S.files.id, data.fileId));
    if (!file?.s3Key || file.purpose !== "rate_source")
      throw new Error("Upload the workbook first.");
    const ext = file.filename.split(".").pop()?.toLowerCase() ?? "";
    if (!["xlsx", "xls", "ods"].includes(ext))
      throw new Error("The workbook must be .xlsx, .xls or .ods.");
    const { downloadFile } = await import("@/server/s3/client");
    const raw = await downloadFile(file.s3Key);
    if (!raw) throw new Error("The workbook is empty in storage.");
    if (raw.byteLength > 15 * 1024 * 1024)
      throw new Error("The workbook is larger than 15 MB.");
    const XLSX = await import("xlsx");
    const wb = XLSX.read(Buffer.from(raw), {
      type: "buffer",
      cellFormula: true,
      cellNF: false,
      cellHTML: false,
    });
    const { gridsFromSheetJs, importTemplate } = await import(
      "@/lib/takeoff/templateImport"
    );
    const summary = importTemplate(
      gridsFromSheetJs(
        wb as unknown as {
          SheetNames: string[];
          Sheets: Record<string, Record<string, unknown>>;
        },
        XLSX.utils.decode_range,
        XLSX.utils.encode_cell,
      ),
    );
    if (!summary.rates.length)
      throw new Error(
        "No Electrical, FA or Communications price rows were found in that workbook.",
      );
    const { stageLines } = await import("@/lib/catalogue/importReview");
    const existing = await db
      .select({ d: S.catalogueItems.description })
      .from(S.catalogueItems);
    const lines = stageLines(
      summary.rates,
      existing.map((e) => e.d),
    );
    const [imp] = await db
      .insert(S.catalogueImports)
      .values({
        fileId: file.id,
        filename: file.filename,
        createdBy: by,
        summary: JSON.stringify({
          sheets: summary.sheets.map(({ name, tab, headerRow, mapping }) => ({
            name,
            tab,
            headerRow,
            mapping,
          })),
          laborRate: summary.laborRate,
          markups: summary.markups,
          warnings: summary.warnings,
        }),
      })
      .returning();
    for (let i = 0; i < lines.length; i += 100) {
      await db.insert(S.catalogueImportLines).values(
        lines.slice(i, i + 100).map((l) => ({
          importId: imp.id,
          sheet: l.sheet,
          sourceRow: l.sourceRow,
          discipline: l.discipline,
          description: l.description,
          unit: l.unit,
          unitCost: l.unitCost,
          hoursPerUnit: l.hoursPerUnit,
          historicalQty: l.historicalQty,
          flags: JSON.stringify(l.flags),
          category: l.category,
          csiRaw: l.csiRaw,
          sortOrder: l.sortOrder,
          sourceKey: `${l.sheet}!${l.sourceRow}`,
        })),
      );
    }
    return { importId: imp.id, lines: lines.length };
  });

export const getLibraryImport = createServerFn({ method: "GET" })
  .inputValidator((input: { importId: number }) => input)
  .handler(async ({ data }) => {
    await requireViewerName("review a library import");
    const { db, S, eq, asc } = await deps();
    const [imp] = await db
      .select()
      .from(S.catalogueImports)
      .where(eq(S.catalogueImports.id, data.importId));
    if (!imp) throw new Error("That import no longer exists.");
    const lines = await db
      .select()
      .from(S.catalogueImportLines)
      .where(eq(S.catalogueImportLines.importId, imp.id))
      .orderBy(
        asc(S.catalogueImportLines.sortOrder),
        asc(S.catalogueImportLines.id),
      );
    return {
      import: {
        ...imp,
        summary: JSON.parse(imp.summary) as {
          sheets?: {
            name: string;
            tab: string | null;
            headerRow: number | null;
          }[];
          laborRates?: {
            tab: string | null;
            value: number;
            sheetName: string;
            sourceRow: number;
          }[];
          laborRate?: {
            value: number;
            sheetName: string;
            sourceRow: number;
          } | null;
          markups?: {
            label: string;
            pct: number;
            basis: string;
            warning?: string | null;
          }[];
          warnings?: string[];
        },
      },
      lines: lines.map((l) => ({
        ...l,
        flags: JSON.parse(l.flags) as ImportLineFlag[],
      })),
    };
  });

export const decideImportLines = createServerFn({ method: "POST" })
  .inputValidator(
    (input: {
      importId: number;
      lineIds: number[];
      decision: "pending" | "create" | "link" | "skip";
      matchItemId?: number | null;
      category?: CatalogueCategory;
    }) => input,
  )
  .handler(async ({ data }) => {
    await requireViewerName("review a library import");
    const { db, S, and, eq, inArray } = await deps();
    const [imp] = await db
      .select()
      .from(S.catalogueImports)
      .where(eq(S.catalogueImports.id, data.importId));
    if (imp?.status !== "review")
      throw new Error("This import is no longer open for review.");
    if (data.decision === "link" && !data.matchItemId)
      throw new Error("Choose the library item to link to.");
    if (!data.lineIds.length) return { updated: 0 };
    await db
      .update(S.catalogueImportLines)
      .set({
        decision: data.decision,
        matchItemId: data.decision === "link" ? data.matchItemId : null,
        ...(data.category ? { category: data.category } : {}),
      })
      .where(
        and(
          eq(S.catalogueImportLines.importId, imp.id),
          inArray(S.catalogueImportLines.id, data.lineIds),
        ),
      );
    return { updated: data.lineIds.length };
  });

export const discardLibraryImport = createServerFn({ method: "POST" })
  .inputValidator((input: { importId: number }) => input)
  .handler(async ({ data }) => {
    await requireViewerName("discard a library import");
    const { db, S, and, eq } = await deps();
    await db
      .update(S.catalogueImports)
      .set({ status: "discarded" })
      .where(
        and(
          eq(S.catalogueImports.id, data.importId),
          eq(S.catalogueImports.status, "review"),
        ),
      );
    return { ok: true };
  });

/**
 * Applies reviewed lines. Lines still `pending` block the apply. Each applied
 * line keeps its workbook › sheet › row reference; flagged lines land as
 * provisional / quote-required, never approved.
 */
export const applyLibraryImport = createServerFn({ method: "POST" })
  .inputValidator((input: { importId: number }) => input)
  .handler(async ({ data }) => {
    const by = await requireViewerName("apply a library import");
    const { db, S, eq, and } = await deps();
    const [imp] = await db
      .select()
      .from(S.catalogueImports)
      .where(eq(S.catalogueImports.id, data.importId));
    if (imp?.status !== "review")
      throw new Error("This import is no longer open for review.");
    const lines = await db
      .select()
      .from(S.catalogueImportLines)
      .where(eq(S.catalogueImportLines.importId, imp.id));
    const pending = lines.filter((l) => l.decision === "pending").length;
    if (pending)
      throw new Error(
        `Decide the remaining ${pending} line${pending === 1 ? "" : "s"} first (create, link or skip).`,
      );
    const { importedLaborStatus, importedPriceStatus } = await import(
      "@/lib/catalogue/importReview"
    );
    const today = new Date().toISOString().slice(0, 10);
    let created = 0;
    let linked = 0;
    for (const l of lines) {
      if (l.decision === "skip" || l.appliedItemId) continue;
      const flags = JSON.parse(l.flags) as ImportLineFlag[];
      const unit = (l.unit ?? "EA").toUpperCase();
      let itemId = l.matchItemId;
      if (l.decision === "create") {
        const item = await insertItem(
          {
            description: l.description,
            category: l.category ?? "other",
            discipline: l.discipline,
            unit,
            notes:
              l.historicalQty !== null
                ? `Reference estimate qty ${l.historicalQty} ${unit} (comparison only)`
                : null,
          },
          by,
        );
        itemId = item.id;
        created++;
      } else linked++;
      if (!itemId) continue;
      const sourceRef = `${imp.filename} › ${l.sheet} › row ${l.sourceRow}`;
      await db.insert(S.cataloguePrices).values({
        itemId,
        unit,
        unitCost: l.unitCost,
        status: importedPriceStatus(flags, l.unitCost),
        source: "Estimate workbook import",
        sourceRef,
        effectiveDate: today,
        createdBy: by,
      });
      if (l.hoursPerUnit !== null || flags.includes("missing_labor"))
        await db.insert(S.catalogueLabor).values({
          itemId,
          task: l.task ?? "Install",
          unit,
          hoursPerUnit: l.hoursPerUnit,
          status:
            l.hoursPerUnit === null
              ? "provisional"
              : importedLaborStatus(flags),
          source: "Estimate workbook import (UNIT LAB, hours/unit)",
          sourceRef,
          effectiveDate: today,
          createdBy: by,
        });
      await db
        .update(S.catalogueImportLines)
        .set({ appliedItemId: itemId })
        .where(and(eq(S.catalogueImportLines.id, l.id)));
    }
    // Workbook labour rates become workspace defaults only where none is set.
    const summary = JSON.parse(imp.summary) as {
      laborRates?: {
        tab: Discipline | null;
        value: number;
        sheetName: string;
        sourceRow: number;
      }[];
      laborRate?: {
        value: number;
        sheetName: string;
        sourceRow: number;
      } | null;
    };
    const existing = await db.select().from(S.laborRates);
    for (const r of summary.laborRates ?? []) {
      if (
        !r.tab ||
        existing.some((e) => e.projectId === null && e.discipline === r.tab)
      )
        continue;
      await db.insert(S.laborRates).values({
        projectId: null,
        discipline: r.tab,
        hourlyRate: r.value,
        source: `${imp.filename} › ${r.sheetName} › row ${r.sourceRow}`,
      });
    }
    await db
      .update(S.catalogueImports)
      .set({ status: "applied", appliedAt: new Date() })
      .where(eq(S.catalogueImports.id, imp.id));
    return { created, linked };
  });

// ─── Drawing rows ↔ library ───────────────────────────────────────────────

async function loadRunInScope(projectId: number, runId: number) {
  const { db, S, eq } = await deps();
  const [run] = await db
    .select()
    .from(S.takeoffRuns)
    .where(eq(S.takeoffRuns.id, runId));
  const { runScope } = await import("@/services/db/takeoffService");
  if (!run || runScope(run) !== projectId)
    throw new Error("That drawing read is not part of this project.");
  return run;
}

/**
 * Suggests library matches for every open row of a drawing read. Suggestions
 * are stored unconfirmed and do NOT reach the costing sheet until the
 * reviewer confirms them (`selectLibraryMatch`). Rows the estimator priced by
 * hand, or already confirmed, are left alone.
 */
export const matchRunToLibrary = createServerFn({ method: "POST" })
  .inputValidator((input: { projectId: number; runId: number }) => input)
  .handler(async ({ data }) => {
    await requireViewerName("match drawing items to the library");
    const run = await loadRunInScope(data.projectId, data.runId);
    const { db, S, eq } = await deps();
    const { matchCatalogue } = await import("@/lib/catalogue/match");
    const library = await loadLibrary();
    const rows = await db
      .select()
      .from(S.takeoffRows)
      .where(eq(S.takeoffRows.runId, run.id));
    const out = { auto: 0, ambiguous: 0, none: 0, skipped: 0 };
    for (const r of rows) {
      const prev = r.catalogueMatch
        ? (JSON.parse(r.catalogueMatch) as CatalogueSelection)
        : null;
      if (
        r.rateStatus === "manual" ||
        prev?.confirmed ||
        ["rejected", "merged"].includes(r.reviewStatus)
      ) {
        out.skipped++;
        continue;
      }
      const [tag, qualifier] = (r.rowKey.split("|")[1] ?? "").split(":");
      const m = matchCatalogue(
        {
          tag:
            /^unmapped/i.test(r.description) || r.itemKind !== "fixture"
              ? null
              : tag,
          description: r.description,
          unit: r.unit,
          discipline: r.tab,
          manufacturer: r.manufacturer,
          model: r.model,
          spec: [r.spec, qualifier].filter(Boolean).join(" "),
        },
        library,
      );
      out[m.status]++;
      const sel: CatalogueSelection | null =
        m.status === "auto" && m.item
          ? {
              itemId: m.item.itemId,
              code: m.item.code,
              description: m.item.description,
              price: m.price && {
                id: m.price.id,
                unitCost: m.price.unitCost,
                unit: m.price.unit,
                status: m.price.status,
                supplier: m.price.supplier,
                effectiveDate: m.price.effectiveDate,
                sourceRef: m.price.sourceRef,
              },
              labor: m.labor && {
                id: m.labor.id,
                hoursPerUnit: m.labor.hoursPerUnit,
                unit: m.labor.unit,
                task: m.labor.task,
                method: m.labor.method,
                effectiveDate: m.labor.effectiveDate,
                sourceRef: m.labor.sourceRef,
              },
              confirmed: false,
              scope: "library",
              selectedAt: new Date().toISOString(),
            }
          : null;
      await db
        .update(S.takeoffRows)
        .set({
          catalogueMatch: sel
            ? JSON.stringify({
                ...sel,
                candidates: m.candidates,
                priceIssue: m.priceIssue,
                laborIssue: m.laborIssue,
              })
            : JSON.stringify({
                candidates: m.candidates,
                priceIssue: m.priceIssue,
                laborIssue: m.laborIssue,
                confirmed: false,
              }),
          updatedAt: new Date(),
        })
        .where(eq(S.takeoffRows.id, r.id));
    }
    return out;
  });

/**
 * Reviewer confirms a library item (and optionally a specific price / labour
 * standard) for a drawing row. Values are snapshotted onto the row.
 */
export const selectLibraryMatch = createServerFn({ method: "POST" })
  .inputValidator(
    (input: {
      projectId: number;
      runId: number;
      rowId: string;
      itemId: number | null;
      priceId?: number | null;
      laborId?: number | null;
    }) => input,
  )
  .handler(async ({ data }) => {
    await requireViewerName("confirm a library match");
    const run = await loadRunInScope(data.projectId, data.runId);
    const { db, S, and, eq } = await deps();
    const [row] = await db
      .select()
      .from(S.takeoffRows)
      .where(
        and(eq(S.takeoffRows.id, data.rowId), eq(S.takeoffRows.runId, run.id)),
      );
    if (!row) throw new Error("That drawing item no longer exists.");
    if (data.itemId === null) {
      await db
        .update(S.takeoffRows)
        .set({ catalogueMatch: null, updatedAt: new Date() })
        .where(eq(S.takeoffRows.id, row.id));
      return { ok: true };
    }
    const { pickLabor, pickPrice, specAttributes, specConflicts, unitsMatch } =
      await import("@/lib/catalogue/match");
    const item = (await loadLibrary()).find((i) => i.id === data.itemId);
    if (!item)
      throw new Error("That library item is archived or no longer exists.");
    if (!unitsMatch(item.unit, row.unit))
      throw new Error(
        `The library item is priced per ${item.unit}; this drawing item is in ${row.unit}. Correct the unit first.`,
      );
    const conflicts = specConflicts(
      specAttributes(
        [row.description, row.manufacturer, row.model, row.spec]
          .filter(Boolean)
          .join(" "),
      ),
      specAttributes(
        [
          item.description,
          item.manufacturer,
          item.model,
          item.material,
          item.size,
          item.ratings,
        ]
          .filter(Boolean)
          .join(" "),
      ),
    );
    if (conflicts.length)
      throw new Error(
        `Specifications differ (${conflicts.join("; ")}). Choose a compatible item or add a new one.`,
      );
    const price =
      data.priceId !== undefined
        ? (item.prices.find(
            (p) => p.id === data.priceId && p.status === "approved",
          ) ?? null)
        : pickPrice(item, row.unit).price;
    const labor =
      data.laborId !== undefined
        ? (item.labor.find(
            (l) => l.id === data.laborId && l.status === "approved",
          ) ?? null)
        : pickLabor(item, row.unit).labor;
    const sel: CatalogueSelection = {
      itemId: item.id,
      code: item.code,
      description: item.description,
      price: price && {
        id: price.id,
        unitCost: price.unitCost,
        unit: price.unit,
        status: price.status,
        supplier: price.supplier,
        effectiveDate: price.effectiveDate,
        sourceRef: price.sourceRef,
      },
      labor: labor && {
        id: labor.id,
        hoursPerUnit: labor.hoursPerUnit,
        unit: labor.unit,
        task: labor.task,
        method: labor.method,
        effectiveDate: labor.effectiveDate,
        sourceRef: labor.sourceRef,
      },
      confirmed: true,
      scope: "library",
      selectedAt: new Date().toISOString(),
    };
    await db
      .update(S.takeoffRows)
      .set({
        catalogueMatch: JSON.stringify(sel),
        rateSource: `Library ${item.code}`,
        updatedAt: new Date(),
      })
      .where(eq(S.takeoffRows.id, row.id));
    return sel;
  });

/** Creates a library item from a drawing row (or a project-only selection). */
export const addRowToLibrary = createServerFn({ method: "POST" })
  .inputValidator(
    (input: {
      projectId: number;
      runId: number;
      rowId: string;
      scope: "library" | "project";
      category: CatalogueCategory;
      unitCost: number | null;
      hoursPerUnit: number | null;
    }) => input,
  )
  .handler(async ({ data }) => {
    const by = await requireViewerName("add an item to the library");
    const run = await loadRunInScope(data.projectId, data.runId);
    const { db, S, and, eq } = await deps();
    const [row] = await db
      .select()
      .from(S.takeoffRows)
      .where(
        and(eq(S.takeoffRows.id, data.rowId), eq(S.takeoffRows.runId, run.id)),
      );
    if (!row) throw new Error("That drawing item no longer exists.");
    const unitCost = finiteOrNull(data.unitCost, "Unit cost");
    const hours = finiteOrNull(data.hoursPerUnit, "Hours per unit");
    if (data.scope === "project") {
      const sel: CatalogueSelection = {
        itemId: 0,
        code: "PROJECT",
        description: row.description,
        price:
          unitCost === null
            ? null
            : {
                id: 0,
                unitCost,
                unit: row.unit,
                status: "approved",
                supplier: null,
                effectiveDate: null,
                sourceRef: "Project-only entry",
              },
        labor:
          hours === null
            ? null
            : {
                id: 0,
                hoursPerUnit: hours,
                unit: row.unit,
                task: "Install",
                method: null,
                effectiveDate: null,
                sourceRef: "Project-only entry",
              },
        confirmed: true,
        scope: "project",
        selectedAt: new Date().toISOString(),
      };
      await db
        .update(S.takeoffRows)
        .set({
          catalogueMatch: JSON.stringify(sel),
          rateSource: "Project-only item",
          updatedAt: new Date(),
        })
        .where(eq(S.takeoffRows.id, row.id));
      return sel;
    }
    const item = await insertItem(
      {
        description: row.description,
        category: data.category,
        discipline: row.tab,
        manufacturer: row.manufacturer,
        model: row.model,
        unit: row.unit,
      },
      by,
    );
    const ref = `Drawing read #${run.id}${row.dwg ? ` · ${row.dwg}` : ""}`;
    const today = new Date().toISOString().slice(0, 10);
    const [price] = await db
      .insert(S.cataloguePrices)
      .values({
        itemId: item.id,
        unit: row.unit,
        unitCost,
        status: unitCost === null ? "quote_required" : "approved",
        source: "Entered during drawing review",
        sourceRef: ref,
        effectiveDate: today,
        createdBy: by,
      })
      .returning();
    const [labor] =
      hours === null
        ? [null]
        : await db
            .insert(S.catalogueLabor)
            .values({
              itemId: item.id,
              unit: row.unit,
              hoursPerUnit: hours,
              status: "approved",
              source: "Entered during drawing review",
              sourceRef: ref,
              effectiveDate: today,
              createdBy: by,
            })
            .returning();
    const sel: CatalogueSelection = {
      itemId: item.id,
      code: item.code,
      description: item.description,
      price:
        unitCost === null
          ? null
          : {
              id: price.id,
              unitCost,
              unit: row.unit,
              status: "approved",
              supplier: null,
              effectiveDate: today,
              sourceRef: ref,
            },
      labor: labor
        ? {
            id: labor.id,
            hoursPerUnit: hours,
            unit: row.unit,
            task: "Install",
            method: null,
            effectiveDate: today,
            sourceRef: ref,
          }
        : null,
      confirmed: true,
      scope: "library",
      selectedAt: new Date().toISOString(),
    };
    await db
      .update(S.takeoffRows)
      .set({
        catalogueMatch: JSON.stringify(sel),
        rateSource: `Library ${item.code}`,
        updatedAt: new Date(),
      })
      .where(eq(S.takeoffRows.id, row.id));
    return sel;
  });

// ─── Explicit update-from-library on the costing sheet ────────────────────

export type LibraryChange = {
  rowId: string;
  description: string;
  code: string;
  field: "materialCost" | "laborMinutes";
  current: number | null;
  library: number;
  sourceRef: string | null;
};

async function computeLibraryChanges(
  projectId: number,
): Promise<{ changes: LibraryChange[]; revision: number }> {
  const { readProjectSheet } = await import("@/services/db/sheetWriteService");
  const { sheet, revision } = await readProjectSheet(projectId);
  const library = await loadLibrary();
  const { hoursToMinutes, pickLabor, pickPrice } = await import(
    "@/lib/catalogue/match"
  );
  const changes: LibraryChange[] = [];
  for (const row of sheet.rows) {
    const src =
      typeof row.drawingSource === "string" && row.drawingSource
        ? (JSON.parse(row.drawingSource) as {
            catalogue?: CatalogueSelection | null;
          })
        : null;
    const sel = src?.catalogue;
    if (!sel || sel.scope !== "library") continue;
    const item = library.find((i) => i.id === sel.itemId);
    if (!item) continue;
    const unit = String(row.unit ?? item.unit);
    const p = pickPrice(item, unit).price;
    const l = pickLabor(item, unit).labor;
    const curCost =
      typeof row.materialCost === "number" ? row.materialCost : null;
    const curMin =
      typeof row.laborMinutes === "number" ? row.laborMinutes : null;
    if (p?.unitCost != null && p.unitCost !== curCost)
      changes.push({
        rowId: String(row.id),
        description: String(row.description ?? ""),
        code: item.code,
        field: "materialCost",
        current: curCost,
        library: p.unitCost,
        sourceRef: p.sourceRef,
      });
    if (l?.hoursPerUnit != null && hoursToMinutes(l.hoursPerUnit) !== curMin)
      changes.push({
        rowId: String(row.id),
        description: String(row.description ?? ""),
        code: item.code,
        field: "laborMinutes",
        current: curMin,
        library: hoursToMinutes(l.hoursPerUnit),
        sourceRef: l.sourceRef,
      });
  }
  return { changes, revision };
}

export const previewLibraryUpdate = createServerFn({ method: "GET" })
  .inputValidator((input: { projectId: number }) => input)
  .handler(async ({ data }) => {
    await requireViewerName("preview library changes");
    return computeLibraryChanges(data.projectId);
  });

export const applyLibraryUpdate = createServerFn({ method: "POST" })
  .inputValidator(
    (input: { projectId: number; baseRevision: number; keys: string[] }) =>
      input,
  )
  .handler(async ({ data }) => {
    const by = await requireViewerName("update the estimate from the library");
    const { changes } = await computeLibraryChanges(data.projectId);
    const chosen = changes.filter((c) =>
      data.keys.includes(`${c.rowId}:${c.field}`),
    );
    if (!chosen.length) throw new Error("Choose at least one change to apply.");
    const { applySheetOpsToProject } = await import(
      "@/services/db/sheetWriteService"
    );
    return applySheetOpsToProject({
      projectId: data.projectId,
      baseRevision: data.baseRevision,
      source: "manual",
      userName: by ?? undefined,
      description: `Updated ${chosen.length} value${chosen.length === 1 ? "" : "s"} from the equipment library`,
      ops: chosen.flatMap((c) => [
        {
          type: "set_row_field" as const,
          rowId: c.rowId,
          field: c.field,
          value: c.library,
        },
      ]),
    });
  });
