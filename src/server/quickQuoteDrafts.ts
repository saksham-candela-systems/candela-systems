/**
 * src/server/quickQuoteDrafts.ts
 *
 * Server-only: writing a Quick Quote draft for a known owner. Shared by
 * "Save" and "Generate draft proposal" (which must save the latest hand edits
 * before it reads them back). Once a draft has generated a proposal it is
 * kept as-is for reference and further saves leave it untouched.
 */

import type { QuickQuoteIntake, QuickQuotePayload } from "@/lib/quickQuote";
import type { QuickQuoteDraft } from "@/server/db/schema";

export type Owner = { ownerKey: string; ownerName: string | null };

export function parseQuickQuotePayload(raw: string): QuickQuotePayload | null {
  try {
    const p = JSON.parse(raw) as QuickQuotePayload;
    if (!p || typeof p.request !== "string" || !p.intake) return null;
    return { ...p, intake: normalizeIntake(p.intake) };
  } catch {
    return null;
  }
}

/**
 * Older drafts load as they were saved: every field added later is optional
 * and absent means "not supplied" (unknown, never 0). Only list fields that
 * very old drafts may lack are filled with empty lists, and transient merge
 * markers are dropped. Values are never re-derived here, so reopening a draft
 * — generated or not — doesn't change its figures.
 */
export function normalizeIntake(i: QuickQuoteIntake): QuickQuoteIntake {
  const { clearFields: _c, ...rest } = i;
  return {
    ...rest,
    lines: (i.lines ?? []).map(({ ref: _r, clearFields: _l, ...l }) => l),
    requirements: i.requirements ?? [],
    exclusions: i.exclusions ?? [],
    questions: i.questions ?? [],
  };
}

export async function persistQuickQuoteDraft(
  owner: Owner,
  data: {
    id: number | null;
    clientRequestId: string;
    payload: QuickQuotePayload;
  },
): Promise<QuickQuoteDraft> {
  const { getDb } = await import("@/lib/db");
  const { quickQuoteDrafts } = await import("@/server/db/schema");
  const { and, eq, isNull } = await import("drizzle-orm");
  const { draftTitle } = await import("@/lib/quickQuote");
  const { quickQuoteReady } = await import("@/lib/quickQuoteProposal");
  const db = await getDb();

  const { ownsQuickQuoteKey } = await import("@/server/quickQuoteAttachments");
  // Only the caller's own uploads can be attached: a key from someone else's
  // folder is dropped rather than stored as a reference.
  const attachments = (data.payload.attachments ?? []).filter((a) =>
    ownsQuickQuoteKey(owner.ownerKey, a?.s3Key),
  );
  const payload: QuickQuotePayload = {
    ...data.payload,
    intake: normalizeIntake(data.payload.intake),
    version: 1,
    ...(data.payload.attachments ? { attachments } : {}),
  };
  // The same completeness check as the review's "Still needed" list and the
  // Generate button.
  const status = quickQuoteReady(payload.intake)
    ? ("ready_for_proposal" as const)
    : ("incomplete" as const);
  const values = {
    title: draftTitle(payload.intake).slice(0, 200),
    status,
    request: payload.request,
    payload: JSON.stringify(payload),
    payloadVersion: 1,
    updatedAt: new Date(),
  };

  const scope = (id: number) =>
    and(
      eq(quickQuoteDrafts.id, id),
      eq(quickQuoteDrafts.ownerKey, owner.ownerKey),
    );

  if (data.id !== null) {
    const [row] = await db
      .update(quickQuoteDrafts)
      .set(values)
      .where(and(scope(data.id), isNull(quickQuoteDrafts.projectId)))
      .returning();
    if (row) return row;
    const [existing] = await db
      .select()
      .from(quickQuoteDrafts)
      .where(scope(data.id))
      .limit(1);
    if (!existing) throw new Error("Quick Quote draft not found.");
    return existing; // already generated: preserved for reference
  }

  const [row] = await db
    .insert(quickQuoteDrafts)
    .values({
      ...values,
      ownerKey: owner.ownerKey,
      ownerName: owner.ownerName,
      clientRequestId: data.clientRequestId,
    })
    .onConflictDoUpdate({
      target: [quickQuoteDrafts.ownerKey, quickQuoteDrafts.clientRequestId],
      set: values,
      setWhere: isNull(quickQuoteDrafts.projectId),
    })
    .returning();
  if (row) return row;
  const [existing] = await db
    .select()
    .from(quickQuoteDrafts)
    .where(
      and(
        eq(quickQuoteDrafts.ownerKey, owner.ownerKey),
        eq(quickQuoteDrafts.clientRequestId, data.clientRequestId),
      ),
    )
    .limit(1);
  if (!existing) throw new Error("Couldn't save the Quick Quote draft.");
  return existing;
}
