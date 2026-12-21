/**
 * Project Estimating Policy / Adjustments / Assemblies (bid takeoff
 * estimate). Saves go through the shared revision guard + append-only change
 * history (one transaction); the acting user comes from the server session.
 * Issued snapshots freeze the prepared lines, settings and trace.
 */
import { createServerFn } from "@tanstack/react-start";

async function deps() {
  const { getDb } = await import("@/server/dbHandle");
  const S = await import("@/server/db/schema");
  const o = await import("drizzle-orm");
  return { db: await getDb(), S, ...o };
}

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

const ENTITY = "estimating_config";
const rowIdOf = (takeoffId: number) => `lt:${takeoffId}`;
export const estimatingScope = (takeoffId: number) =>
  `estimating:takeoff:${takeoffId}`;

export const getEstimating = createServerFn({ method: "GET" })
  .inputValidator((input: { projectId: number; takeoffId: number }) => input)
  .handler(async ({ data }) => {
    const { requireViewer } = await import("@/server/viewer");
    await requireViewer("view the estimating policy");
    const run = await ownedRun(data.projectId, data.takeoffId);
    const { adaptEstimating } = await import("@/lib/estimating/config");
    const { PRESETS } = await import("@/lib/estimating/policy");
    const { RULES } = await import("@/lib/estimating/adjustments");
    const { ASSEMBLIES } = await import("@/lib/estimating/assemblies");
    const { currentRevisions } = await import("@/server/cellEdits");
    const saved = JSON.parse(run.settings || "{}");
    const prep = await (await import("@/server/estimating")).preparedForRun(
      run,
    );
    const { summarizeEstimate } = await import("@/lib/takeoff/est/workbook");
    const { db, S, eq, desc } = await deps();
    const snaps = await db
      .select({
        id: S.estimateSnapshots.id,
        label: S.estimateSnapshots.label,
        baseBid: S.estimateSnapshots.baseBid,
        calcVersion: S.estimateSnapshots.calcVersion,
        createdByName: S.estimateSnapshots.createdByName,
        createdByKey: S.estimateSnapshots.createdByKey,
        createdAt: S.estimateSnapshots.createdAt,
      })
      .from(S.estimateSnapshots)
      .where(eq(S.estimateSnapshots.takeoffId, run.id))
      .orderBy(desc(S.estimateSnapshots.createdAt));
    const rid = rowIdOf(run.id);
    return {
      config: adaptEstimating(saved.estimating),
      revision: (await currentRevisions(ENTITY, [rid]))[rid] ?? 0,
      presets: Object.values(PRESETS).map((p) => ({
        id: p.id,
        label: p.label,
        provenance: p.provenance,
        version: p.version,
      })),
      ruleDefs: RULES.map((r) => ({
        id: r.id,
        label: r.label,
        kind: r.kind,
        basis: r.basis,
        source: r.source,
      })),
      assemblyDefs: ASSEMBLIES.map((a) => ({
        id: a.id,
        label: a.label,
        route: a.route,
        constituents: a.constituents.map((c) => ({
          id: `${a.id}.${c.id}`,
          label: c.label,
          perPoint: c.perPoint,
          key: c.key,
          optional: !!c.optional,
        })),
      })),
      prepared: prep
        ? {
            trace: prep.trace,
            rules: prep.rules,
            assemblies: prep.assemblies,
            costBookRef: prep.costBookRef,
            vendor: prep.vendor,
            summary: summarizeEstimate(prep.lines, prep.st),
          }
        : null,
      snapshots: snaps.map((x) => ({
        ...x,
        createdAt: new Date(x.createdAt).toISOString(),
      })),
    };
  });

export const saveEstimating = createServerFn({ method: "POST" })
  .inputValidator(
    (input: {
      projectId: number;
      takeoffId: number;
      requestId: string;
      baseRevision: number;
      config: unknown;
    }) => input,
  )
  .handler(async ({ data }) => {
    const { sessionActor, commitEdits, validRequestId } = await import(
      "@/server/cellEdits"
    );
    const actor = await sessionActor("change the estimating policy");
    const requestId = validRequestId(data.requestId);
    if (!Number.isInteger(data.baseRevision) || data.baseRevision < 0)
      throw new Error("Revision missing — reload and try again.");
    const run = await ownedRun(data.projectId, data.takeoffId);
    const { validateEstimating, adaptEstimating, flattenConfig } = await import(
      "@/lib/estimating/config"
    );
    const { adaptSettings } = await import(
      "@/lib/takeoff/est/settingsContract"
    );
    const saved = adaptSettings(JSON.parse(run.settings || "{}"));
    const before = adaptEstimating(saved.estimating);
    const next = validateEstimating(data.config);
    // Confirmation stamps come from the session, never the request body.
    const who = actor.name ?? actor.email ?? actor.id ?? "signed-in user";
    const now = new Date().toISOString();
    if (next.policy) {
      const pw = before.policy?.wage;
      const w = next.policy.wage;
      if (!w.confirmed) {
        w.confirmedBy = null;
        w.confirmedAt = null;
      } else if (!pw?.confirmed || pw.value !== w.value) {
        w.confirmedBy = who;
        w.confirmedAt = now;
      } else {
        w.confirmedBy = pw.confirmedBy ?? null;
        w.confirmedAt = pw.confirmedAt ?? null;
      }
      const pb = before.policy?.bond;
      const b = next.policy.bond;
      if (b.required === null) {
        b.decidedBy = null;
        b.decidedAt = null;
      } else if (pb?.required !== b.required) {
        b.decidedBy = who;
        b.decidedAt = now;
      } else {
        b.decidedBy = pb.decidedBy ?? null;
        b.decidedAt = pb.decidedAt ?? null;
      }
    }
    for (const r of next.rules) {
      const prev = before.rules.find((x) => x.id === r.id);
      const changed =
        JSON.stringify({ ...prev, by: null, at: null }) !==
        JSON.stringify({ ...r, by: null, at: null });
      r.by = changed ? who : (prev?.by ?? null);
      r.at = changed ? now : (prev?.at ?? null);
    }
    const a = flattenConfig(before);
    const b = flattenConfig(next);
    const keys = [...new Set([...Object.keys(a), ...Object.keys(b)])].filter(
      (k) =>
        !/\.(by|at|confirmedBy|confirmedAt|decidedBy|decidedAt)$/.test(k) &&
        a[k] !== b[k],
    );
    const tv = (v: unknown) =>
      v === null || v === undefined
        ? null
        : typeof v === "number"
          ? { n: v }
          : { s: String(v) };
    const { db, S, eq } = await deps();
    const settings = { ...saved, estimating: next };
    const res = await commitEdits({
      entityTable: ENTITY,
      scopeKey: estimatingScope(run.id),
      projectId: run.projectId,
      requestId,
      actor,
      rows: [
        {
          rowId: rowIdOf(run.id),
          rowLabel: `Estimating policy — takeoff ${run.id}`,
          baseRevision: data.baseRevision,
          domainWrite: db
            .update(S.lightingTakeoffs)
            .set({ settings: JSON.stringify(settings), updatedAt: new Date() })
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
    return { status: res.status, revision: res.revisions[rowIdOf(run.id)] };
  });

export const issueEstimateSnapshot = createServerFn({ method: "POST" })
  .inputValidator(
    (input: {
      projectId: number;
      takeoffId: number;
      requestId: string;
      label: string;
    }) => input,
  )
  .handler(async ({ data }) => {
    const { sessionActor, validRequestId } = await import("@/server/cellEdits");
    const actor = await sessionActor("issue an estimate");
    const requestId = validRequestId(data.requestId);
    {
      const { db, S, eq } = await deps();
      const [prior] = await db
        .select({
          id: S.estimateSnapshots.id,
          baseBid: S.estimateSnapshots.baseBid,
          takeoffId: S.estimateSnapshots.takeoffId,
        })
        .from(S.estimateSnapshots)
        .where(eq(S.estimateSnapshots.requestId, requestId));
      // Retried issue request: return the snapshot already issued.
      if (prior) {
        if (prior.takeoffId !== data.takeoffId)
          throw new Error("That request id belongs to another estimate.");
        return { id: prior.id, baseBid: prior.baseBid, duplicate: true };
      }
    }
    const label = String(data.label ?? "")
      .trim()
      .slice(0, 120);
    if (!label) throw new Error("Give the issued estimate a name.");
    const run = await ownedRun(data.projectId, data.takeoffId);
    const prep = await (await import("@/server/estimating")).preparedForRun(
      run,
    );
    if (!prep) throw new Error("This takeoff has no estimate yet.");
    const { summarizeEstimate } = await import("@/lib/takeoff/est/workbook");
    const { POLICY_CALC_VERSION } = await import("@/lib/estimating/policy");
    const { ADJUSTMENT_PROFILE } = await import("@/lib/estimating/adjustments");
    const { ASSEMBLY_PROFILE } = await import("@/lib/estimating/assemblies");
    const sum = summarizeEstimate(prep.lines, prep.st);
    const { db, S } = await deps();
    const [row] = await db
      .insert(S.estimateSnapshots)
      .values({
        projectId: run.projectId,
        takeoffId: run.id,
        label,
        lines: JSON.stringify(prep.lines),
        settings: JSON.stringify(prep.st),
        config: JSON.stringify(prep.config),
        trace: prep.trace ? JSON.stringify(prep.trace) : null,
        vendor: prep.vendor ? JSON.stringify(prep.vendor) : null,
        requestId,
        calcVersion: `${POLICY_CALC_VERSION}; ${ADJUSTMENT_PROFILE}; ${ASSEMBLY_PROFILE}${prep.vendor ? `; ${prep.vendor.version}` : ""}`,
        costBookRef: prep.costBookRef,
        baseBid: sum.baseBid,
        createdByKey: actor.id,
        createdByName: actor.name,
      })
      .onConflictDoNothing({ target: S.estimateSnapshots.requestId })
      .returning({ id: S.estimateSnapshots.id });
    if (!row) {
      const { eq } = await import("drizzle-orm");
      const [again] = await db
        .select({
          id: S.estimateSnapshots.id,
          baseBid: S.estimateSnapshots.baseBid,
        })
        .from(S.estimateSnapshots)
        .where(eq(S.estimateSnapshots.requestId, requestId));
      return { id: again.id, baseBid: again.baseBid, duplicate: true };
    }
    return { id: row.id, baseBid: sum.baseBid, duplicate: false };
  });
