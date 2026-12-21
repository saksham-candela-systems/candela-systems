/**
 * Versioned company estimating defaults, plus the per-project diff and the
 * explicit, idempotent apply of selected fields onto the project's DRAFT
 * estimating settings (the takeoff's live settings). Issued estimate
 * snapshots are never touched; wage and bond stay unconfirmed.
 */
import { createServerFn } from "@tanstack/react-start";
import type {
  CompanyDefaultValues,
  SettingValue,
} from "@/lib/company/settingsMap";

async function deps() {
  const { getDb } = await import("@/server/dbHandle");
  const S = await import("@/server/db/schema");
  const o = await import("drizzle-orm");
  return { db: await getDb(), S, ...o };
}

const errText = (e: unknown): string => {
  const x = e as { message?: string; cause?: unknown };
  return `${x?.message ?? String(e)} ${x?.cause ? errText(x.cause) : ""}`;
};

export const getCompanyDefaults = createServerFn({ method: "GET" }).handler(
  async () => {
    const { requireViewer } = await import("@/server/viewer");
    await requireViewer("view company defaults");
    const { ensureDefaults, AUTOMATIC_IMPORT } = await import(
      "@/server/company/ensure"
    );
    await ensureDefaults(AUTOMATIC_IMPORT);
    const { SETTINGS_MAP } = await import("@/lib/company/settingsMap");
    const { db, S, eq, desc } = await deps();
    const versions = await db
      .select()
      .from(S.companyDefaultVersions)
      .where(eq(S.companyDefaultVersions.workspaceKey, "default"))
      .orderBy(desc(S.companyDefaultVersions.version));
    return {
      defs: SETTINGS_MAP.map((d) => ({
        legacyKey: d.legacyKey,
        path: d.path,
        group: d.group,
        label: d.label,
        unit: d.unit,
        target: d.target,
        requiresConfirmation: !!d.requiresConfirmation,
        codeValue: d.codeValue(),
      })),
      versions: versions.map((v) => ({
        id: v.id,
        version: v.version,
        values: JSON.parse(v.values) as CompanyDefaultValues,
        source: v.source,
        reason: v.reason,
        actorKey: v.actorKey,
        actorName: v.actorName,
        createdAt: v.createdAt.toISOString(),
      })),
    };
  },
);

export const saveCompanyDefaults = createServerFn({ method: "POST" })
  .inputValidator(
    (input: {
      requestId: string;
      baseVersion: number;
      values: Record<string, SettingValue>;
      reason: string;
    }) => input,
  )
  .handler(async ({ data }) => {
    const { sessionActor, validRequestId } = await import("@/server/cellEdits");
    const actor = await sessionActor("change company defaults");
    const requestId = validRequestId(data.requestId);
    const reason = (data.reason ?? "").trim().slice(0, 2000);
    if (!reason) throw new Error("A reason for the change is required.");
    const { validateDefaultValues } = await import("@/lib/company/settingsMap");
    const edits = validateDefaultValues(data.values);
    const { latestDefaults } = await import("@/server/company/ensure");
    const { db, S, eq } = await deps();
    const [dup] = await db
      .select()
      .from(S.companyDefaultVersions)
      .where(eq(S.companyDefaultVersions.requestId, requestId));
    if (dup) return { status: "duplicate" as const, version: dup.version };
    const latest = await latestDefaults();
    const current = latest?.version ?? 0;
    if (current !== data.baseVersion)
      throw new Error(
        `Company defaults changed (now version ${current}) after you opened them. Nothing was saved — reload and try again.`,
      );
    const values = {
      ...(latest ? (JSON.parse(latest.values) as CompanyDefaultValues) : {}),
      ...edits,
    };
    try {
      await db.insert(S.companyDefaultVersions).values({
        workspaceKey: "default",
        version: current + 1,
        values: JSON.stringify(values),
        source: `edited from version ${current}`,
        reason,
        requestId,
        actorKey: actor.id,
        actorName: actor.name,
      });
    } catch (e) {
      if (/company_default_versions_ver_idx|duplicate key/.test(errText(e)))
        throw new Error(
          "Someone else saved company defaults at the same moment. Nothing was saved — reload and try again.",
        );
      throw e;
    }
    return { status: "saved" as const, version: current + 1 };
  });

async function ownedRun(projectId: number, takeoffId: number) {
  const { db, S, eq } = await deps();
  const [run] = await db
    .select()
    .from(S.lightingTakeoffs)
    .where(eq(S.lightingTakeoffs.id, takeoffId));
  if (!run) throw new Error("That takeoff no longer exists.");
  if (run.projectId !== projectId)
    throw new Error("That takeoff belongs to another project.");
  return run;
}

async function companyValues() {
  const { latestDefaults } = await import("@/server/company/ensure");
  const latest = await latestDefaults();
  if (!latest) throw new Error("No company defaults have been set yet.");
  return {
    version: latest.version,
    values: JSON.parse(latest.values) as CompanyDefaultValues,
  };
}

export const companyDefaultsDiff = createServerFn({ method: "GET" })
  .inputValidator((input: { projectId: number; takeoffId: number }) => input)
  .handler(async ({ data }) => {
    const { requireViewer } = await import("@/server/viewer");
    await requireViewer("compare company defaults");
    const run = await ownedRun(data.projectId, data.takeoffId);
    const { adaptEstimating } = await import("@/lib/estimating/config");
    const { diffDefaults } = await import("@/lib/company/applyDefaults");
    const { currentRevisions } = await import("@/server/cellEdits");
    const saved = JSON.parse(run.settings || "{}");
    const company = await companyValues();
    const rid = `lt:${run.id}`;
    return {
      companyVersion: company.version,
      revision: (await currentRevisions("estimating_config", [rid]))[rid] ?? 0,
      rows: diffDefaults(adaptEstimating(saved.estimating), company.values),
    };
  });

export const applyCompanyDefaults = createServerFn({ method: "POST" })
  .inputValidator(
    (input: {
      projectId: number;
      takeoffId: number;
      requestId: string;
      baseRevision: number;
      companyVersion: number;
      paths: string[];
    }) => input,
  )
  .handler(async ({ data }) => {
    const { sessionActor, commitEdits, validRequestId } = await import(
      "@/server/cellEdits"
    );
    const actor = await sessionActor("apply company defaults");
    const requestId = validRequestId(data.requestId);
    if (!Array.isArray(data.paths) || !data.paths.length)
      throw new Error("Select at least one setting to apply.");
    const run = await ownedRun(data.projectId, data.takeoffId);
    const company = await companyValues();
    if (company.version !== data.companyVersion)
      throw new Error(
        "Company defaults changed since you opened the comparison — reload and review again.",
      );
    const { adaptEstimating, validateEstimating, flattenConfig } = await import(
      "@/lib/estimating/config"
    );
    const { adaptSettings } = await import(
      "@/lib/takeoff/est/settingsContract"
    );
    const { applyDefaults } = await import("@/lib/company/applyDefaults");
    const saved = adaptSettings(JSON.parse(run.settings || "{}"));
    const before = adaptEstimating(saved.estimating);
    const { config } = applyDefaults(before, company.values, [
      ...new Set(data.paths),
    ]);
    const next = validateEstimating(config);
    const a = flattenConfig(before);
    const b = flattenConfig(next);
    const keys = [...new Set([...Object.keys(a), ...Object.keys(b)])].filter(
      (k) => a[k] !== b[k],
    );
    const tv = (v: unknown) =>
      v === null || v === undefined
        ? null
        : typeof v === "number"
          ? { n: v }
          : { s: String(v) };
    const { db, S, eq } = await deps();
    const res = await commitEdits({
      entityTable: "estimating_config",
      scopeKey: `estimating:takeoff:${run.id}`,
      projectId: run.projectId,
      requestId,
      actor,
      rows: [
        {
          rowId: `lt:${run.id}`,
          rowLabel: `Estimating policy — takeoff ${run.id} (company defaults v${company.version})`,
          baseRevision: data.baseRevision,
          domainWrite: db
            .update(S.lightingTakeoffs)
            .set({
              settings: JSON.stringify({ ...saved, estimating: next }),
              updatedAt: new Date(),
            })
            .where(eq(S.lightingTakeoffs.id, run.id)),
          cells: [],
          events: keys.slice(0, 200).map((k) => ({
            field: k.slice(0, 200),
            operation: "update" as const,
            beforeRaw: a[k] === undefined ? null : String(a[k]),
            afterRaw: b[k] === undefined ? null : String(b[k]),
            beforeValue: tv(a[k]),
            afterValue: tv(b[k]),
            unit: null,
          })),
        },
      ],
    });
    return {
      status: res.status,
      revision: res.revisions[`lt:${run.id}`] ?? data.baseRevision,
      applied: keys.length,
    };
  });
