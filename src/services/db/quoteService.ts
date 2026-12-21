import { createServerFn } from "@tanstack/react-start";
import type { NewQuote } from "@/server/db/schema";

// ---------------------------------------------------------------------------
// Quote number generator  Q-00042
// ---------------------------------------------------------------------------
export function generateQuoteNumber(projectId: number): string {
  return `Q-${String(projectId).padStart(5, "0")}`;
}

// ---------------------------------------------------------------------------
// Queries
// ---------------------------------------------------------------------------
export const getQuoteByProject = createServerFn({ method: "GET" })
  .inputValidator((projectId: number) => projectId)
  .handler(async ({ data: projectId }) => {
    const { getDb } = await import("@/server/dbHandle");
    const { quotes, lineItems } = await import("@/server/db/schema");
    const { eq, asc } = await import("drizzle-orm");
    const db = await getDb();

    const [quote] = await db
      .select()
      .from(quotes)
      .where(eq(quotes.projectId, projectId));

    if (!quote) return null;

    const items = await db
      .select()
      .from(lineItems)
      .where(eq(lineItems.quoteId, quote.id))
      .orderBy(asc(lineItems.sortOrder), asc(lineItems.id));

    return { ...quote, lineItems: items };
  });

// ---------------------------------------------------------------------------
// Mutations
// ---------------------------------------------------------------------------
export const createQuote = createServerFn({ method: "POST" })
  .inputValidator(
    (input: Omit<NewQuote, "id" | "createdAt" | "updatedAt">) => input,
  )
  .handler(async ({ data }) => {
    const { requireViewer } = await import("@/server/viewer");
    await requireViewer("create a quote");

    const { getDb } = await import("@/server/dbHandle");
    const { quotes } = await import("@/server/db/schema");
    const db = await getDb();
    const [row] = await db.insert(quotes).values(data).returning();
    return row;
  });

/**
 * Writes to the quote header, and records what it changed.
 *
 * The history is derived here rather than sent by the caller: the row is read
 * immediately before the write, so "what it said before" is what the database
 * actually said and not what the browser believed when the page was opened.
 * It also means every caller — Edit mode, the summary customiser, the scope
 * editor, "unlock for editing" — is logged without having to remember to.
 */
export const updateQuote = createServerFn({ method: "POST" })
  .inputValidator((input: { id: number; data: Partial<NewQuote> }) => input)
  .handler(async ({ data: { id, data } }) => {
    const { requireViewer } = await import("@/server/viewer");
    await requireViewer("edit a quote");

    const { getDb } = await import("@/server/dbHandle");
    const { quotes } = await import("@/server/db/schema");
    const { eq } = await import("drizzle-orm");
    const db = await getDb();

    const [previous] = await db.select().from(quotes).where(eq(quotes.id, id));

    // Marking a quote sent is finalization: a draft with open blocking
    // "Needs details" issues can't take this path round the readiness rule.
    if (
      previous &&
      previous.status !== "sent" &&
      (data.status === "sent" || data.sentAt != null)
    ) {
      const { assertQuoteSendable } = await import("@/server/quoteReadiness");
      await assertQuoteSendable({ quoteId: id });
    }

    const [row] = await db
      .update(quotes)
      .set({ ...data, updatedAt: new Date() })
      .where(eq(quotes.id, id))
      .returning();

    if (previous && row) {
      const { recordChangeEntries, QUOTE_AUDIT_LABELS } = await import(
        "@/lib/auditEntries"
      );
      const { writeAuditChangeSet } = await import("@/server/auditLog");
      await writeAuditChangeSet({
        quoteId: id,
        source: "manual",
        entries: recordChangeEntries({
          before: previous,
          after: data as Record<string, unknown>,
          labels: QUOTE_AUDIT_LABELS,
          opType: "update_quote_field",
        }),
      });
    }

    return row;
  });

export const deleteQuote = createServerFn({ method: "POST" })
  .inputValidator((id: number) => id)
  .handler(async ({ data: id }) => {
    const { requireViewer } = await import("@/server/viewer");
    await requireViewer("delete a quote");

    const { getDb } = await import("@/server/dbHandle");
    const { quotes } = await import("@/server/db/schema");
    const { eq } = await import("drizzle-orm");
    const db = await getDb();
    await db.delete(quotes).where(eq(quotes.id, id));
  });

/** Recalculate and persist the quote totals from its line items + pricing settings. */
export const recalcQuoteTotals = createServerFn({ method: "POST" })
  .inputValidator((quoteId: number) => quoteId)
  .handler(async ({ data: quoteId }) => {
    const { requireViewer } = await import("@/server/viewer");
    await requireViewer("recalculate a quote");

    const { getDb } = await import("@/server/dbHandle");
    const { quotes, lineItems, pricingSettings, projects } = await import(
      "@/server/db/schema"
    );
    const { eq, asc } = await import("drizzle-orm");
    const { computeQuote, effectivePricingSettings } = await import(
      "@/lib/pricing"
    );
    const db = await getDb();

    // Fetch quote + project model + settings + line items in parallel
    const [quoteRows, settingsRows, items] = await Promise.all([
      db.select().from(quotes).where(eq(quotes.id, quoteId)).limit(1),
      db.select().from(pricingSettings).limit(1),
      db
        .select()
        .from(lineItems)
        .where(eq(lineItems.quoteId, quoteId))
        .orderBy(asc(lineItems.sortOrder), asc(lineItems.id)),
    ]);

    const quote = quoteRows[0];
    if (!quote) throw new Error("Quote not found");

    const settings = settingsRows[0];
    if (!settings) throw new Error("Pricing settings not configured");

    // Need project model to pass to computeQuote
    const [projectRows] = await Promise.all([
      db
        .select()
        .from(projects)
        .where(eq(projects.id, quote.projectId))
        .limit(1),
    ]);
    const project = projectRows[0];
    const model = project?.model ?? "turnkey";

    const summary = computeQuote(
      items,
      effectivePricingSettings(settings, project),
      model,
    );

    const [row] = await db
      .update(quotes)
      .set({
        materialTotal: summary.materials.toFixed(2),
        laborTotal: summary.labor.toFixed(2),
        recyclingTotal: summary.recycling.toFixed(2),
        equipmentTotal: summary.equipment.toFixed(2),
        grandTotal: summary.net.toFixed(2),
        updatedAt: new Date(),
      })
      .where(eq(quotes.id, quoteId))
      .returning();

    return row;
  });
