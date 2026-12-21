/**
 * src/services/db/quickQuoteProposalService.ts
 *
 * Quick Quote step 2: "Generate draft proposal".
 *
 * 1. Saves the caller's current hand edits (never an older saved version).
 * 2. Refuses while `proposalBlockers` reports anything.
 * 3. Claims the intake so concurrent clicks cannot both generate.
 * 4. Writes the scope wording (validated AI, or disclosed standard text).
 * 5. Creates a NORMAL project + draft quote through `createProjectFromIntake`
 *    — the same path, sheet and pricing engine as the New Project form — so
 *    the costing form, Lumen and review flows treat it like any other.
 * 6. Links the intake to the project/quote.
 *
 * Retry safety: an intake with a linked project returns it. The sheet carries
 * a `quickQuoteRef` marker, so a project created by a run that died before
 * step 6 is found and adopted (when complete) or removed (when half-written)
 * instead of being duplicated. Nothing is sent, published or approved.
 */

import { createServerFn } from "@tanstack/react-start";
import type { QuickQuotePayload } from "@/lib/quickQuote";
import type { QuickQuoteDraftView } from "@/services/db/quickQuoteService";

export type GenerateInput = {
  id: number | null;
  clientRequestId: string;
  payload: QuickQuotePayload;
};

export type GenerateResult = {
  draft: QuickQuoteDraftView;
  projectId: number;
  quoteId: number;
  alreadyGenerated: boolean;
  wordingSource: "ai" | "standard";
  notes: string[];
};

const STALE_CLAIM_MS = 3 * 60 * 1000;

export const generateQuickQuoteProposal = createServerFn({ method: "POST" })
  .inputValidator((input: GenerateInput) => {
    const clientRequestId = String(input?.clientRequestId ?? "").trim();
    if (!/^[\w-]{8,80}$/.test(clientRequestId))
      throw new Error("Invalid request id.");
    const p = input.payload;
    if (!p || typeof p.request !== "string" || !p.intake) {
      throw new Error("Nothing to generate from yet.");
    }
    return {
      id: typeof input.id === "number" ? input.id : null,
      clientRequestId,
      payload: p,
    };
  })
  .handler(async ({ data }): Promise<GenerateResult> => {
    const { requireResearchOwner } = await import("@/server/researchOwner");
    const owner = await requireResearchOwner("generate a draft proposal");
    const { getViewerIdentity } = await import("@/server/viewer");
    const { persistQuickQuoteDraft, parseQuickQuotePayload } = await import(
      "@/server/quickQuoteDrafts"
    );
    const { toDraftView } = await import("@/services/db/quickQuoteService");
    const { proposalBlockers, buildProposalSheet, intakeArgsFromSheet } =
      await import("@/lib/quickQuoteProposal");
    const { getDb } = await import("@/server/dbHandle");
    const { quickQuoteDrafts, projects, quotes, lineItems } = await import(
      "@/server/db/schema"
    );
    const { and, eq, isNull, lt, ne, or, like, count } = await import(
      "drizzle-orm"
    );
    const db = await getDb();

    // 1. Save the latest hand edits first (no-op once generated).
    let row = await persistQuickQuoteDraft(owner, data);
    const scope = and(
      eq(quickQuoteDrafts.id, row.id),
      eq(quickQuoteDrafts.ownerKey, owner.ownerKey),
    );
    const view = (r: typeof row) =>
      toDraftView(r, parseQuickQuotePayload(r.payload) ?? data.payload);

    const existingLink = async (r: typeof row) => {
      if (!r.projectId || !r.quoteId) return null;
      const [p] = await db
        .select({ id: projects.id })
        .from(projects)
        .where(eq(projects.id, r.projectId))
        .limit(1);
      return p ? { projectId: r.projectId, quoteId: r.quoteId } : null;
    };

    const linked = await existingLink(row);
    if (linked) {
      return {
        draft: view(row),
        ...linked,
        alreadyGenerated: true,
        wordingSource: row.wordingSource ?? "standard",
        notes: [],
      };
    }

    const payload = parseQuickQuotePayload(row.payload) ?? data.payload;
    const blockers = proposalBlockers(payload.intake);
    if (blockers.length) {
      throw new Error(
        `Before a proposal can be generated: ${blockers.join("; ")}`,
      );
    }

    // 2. Claim. Only one request may be generating for this intake.
    const [claimed] = await db
      .update(quickQuoteDrafts)
      .set({ generationStatus: "generating", generationStartedAt: new Date() })
      .where(
        and(
          scope,
          isNull(quickQuoteDrafts.projectId),
          or(
            ne(quickQuoteDrafts.generationStatus, "generating"),
            isNull(quickQuoteDrafts.generationStartedAt),
            lt(
              quickQuoteDrafts.generationStartedAt,
              new Date(Date.now() - STALE_CLAIM_MS),
            ),
          ),
        ),
      )
      .returning();
    if (!claimed) {
      const [now] = await db
        .select()
        .from(quickQuoteDrafts)
        .where(scope)
        .limit(1);
      const l = now ? await existingLink(now) : null;
      if (now && l) {
        return {
          draft: view(now),
          ...l,
          alreadyGenerated: true,
          wordingSource: now.wordingSource ?? "standard",
          notes: [],
        };
      }
      throw new Error(
        "This draft proposal is already being generated. Wait a moment and reopen the Quick Quote draft.",
      );
    }
    row = claimed;

    const ref = `qq:${row.id}:${row.clientRequestId}`;
    const findByRef = async () => {
      const found = await db
        .select({ id: projects.id })
        .from(projects)
        .where(like(projects.intakeSnapshot, `%"quickQuoteRef":"${ref}"%`));
      const out: {
        projectId: number;
        quoteId: number | null;
        lines: number;
      }[] = [];
      for (const f of found) {
        const [q] = await db
          .select({ id: quotes.id })
          .from(quotes)
          .where(eq(quotes.projectId, f.id))
          .limit(1);
        const [c] = q
          ? await db
              .select({ n: count() })
              .from(lineItems)
              .where(eq(lineItems.quoteId, q.id))
          : [{ n: 0 }];
        out.push({
          projectId: f.id,
          quoteId: q?.id ?? null,
          lines: Number(c?.n ?? 0),
        });
      }
      return out;
    };
    const { deleteProject } = await import("@/services/db/projectService");
    const removeHalfWritten = async (keep: number | null) => {
      for (const f of await findByRef()) {
        if (
          f.projectId !== keep &&
          (!f.quoteId || f.lines === 0 || keep !== null)
        ) {
          await deleteProject({ data: f.projectId }).catch(() => undefined);
        }
      }
    };

    const finish = async (
      projectId: number,
      quoteId: number,
      wordingSource: "ai" | "standard",
    ) => {
      const [done] = await db
        .update(quickQuoteDrafts)
        .set({
          projectId,
          quoteId,
          status: "proposal_generated",
          generationStatus: "done",
          wordingSource,
          generatedAt: new Date(),
          updatedAt: new Date(),
        })
        .where(scope)
        .returning();
      return done;
    };

    try {
      // 3. Recover a project a previous run created but never linked.
      const prior = (await findByRef()).find((f) => f.quoteId && f.lines > 0);
      if (prior?.quoteId) {
        await removeHalfWritten(prior.projectId);
        const done = await finish(
          prior.projectId,
          prior.quoteId,
          row.wordingSource ?? "standard",
        );
        return {
          draft: view(done),
          projectId: prior.projectId,
          quoteId: prior.quoteId,
          alreadyGenerated: true,
          wordingSource: done.wordingSource ?? "standard",
          notes: [],
        };
      }
      await removeHalfWritten(null);

      // 4. Wording first — a failure here leaves no records behind.
      const { generateScopeWording } = await import(
        "@/services/ai/quickQuoteWording"
      );
      const wording = await generateScopeWording(payload.intake);

      // 5. The established creation path.
      const viewer = await getViewerIdentity();
      const built = buildProposalSheet(payload.intake, {
        estimatorName: viewer.name ?? "",
        estimatorEmail: viewer.email ?? "",
        quickQuoteRef: ref,
        request: payload.request,
      });
      const { createProjectFromIntake } = await import(
        "@/services/db/projectIntakeService"
      );
      const s = built.sheet;
      const created = await createProjectFromIntake({
        data: {
          // Every reviewed value — project details, rates, incentives,
          // budgets — taken from the same sheet the line items come from.
          ...intakeArgsFromSheet(s),
          customColumns: [],
          lineItems: [],
          intakeSnapshot: s,
        },
      });

      // 6. Scope wording on the quote, then link the intake.
      await db
        .update(quotes)
        .set({ scopeText: wording.text, updatedAt: new Date() })
        .where(eq(quotes.id, created.quoteId));
      const done = await finish(
        created.projectId,
        created.quoteId,
        wording.source,
      );
      return {
        draft: view(done),
        projectId: created.projectId,
        quoteId: created.quoteId,
        alreadyGenerated: false,
        wordingSource: wording.source,
        notes: built.notes,
      };
    } catch (e) {
      // Leave no half-written project behind; the intake is kept intact.
      await removeHalfWritten(null).catch(() => undefined);
      await db
        .update(quickQuoteDrafts)
        .set({ generationStatus: "failed" })
        .where(scope)
        .catch(() => undefined);
      throw new Error(
        `The draft proposal couldn't be created${e instanceof Error && e.message ? ` (${e.message})` : ""}. Your Quick Quote draft is saved — try again.`,
      );
    }
  });
