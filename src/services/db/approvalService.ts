import { createServerFn } from "@tanstack/react-start";

// ---------------------------------------------------------------------------
// Return type — enriched approval row
// ---------------------------------------------------------------------------

export type ApprovalRow = {
  id: number;
  status: "pending" | "approved" | "changes";
  flaggedBy: string;
  note: string | null;
  createdAt: Date;
  resolvedAt: Date | null;
  // Quote
  quoteId: number;
  quoteNumber: string;
  quoteStatus: string;
  // Project
  projectId: number;
  projectName: string;
  referenceCode: string;
  customer: string;
  address: string;
  city: string;
  state: string;
};

// ---------------------------------------------------------------------------
// Queries
// ---------------------------------------------------------------------------

export const listApprovals = createServerFn({ method: "GET" }).handler(
  async (): Promise<ApprovalRow[]> => {
    const { getDb } = await import("@/server/dbHandle");
    const { approvals, quotes, projects } = await import("@/server/db/schema");
    const { eq, asc, desc } = await import("drizzle-orm");
    const db = await getDb();

    // Pending first, then resolved; within each group newest-first
    const rows = await db
      .select({
        id: approvals.id,
        status: approvals.status,
        flaggedBy: approvals.flaggedBy,
        note: approvals.note,
        createdAt: approvals.createdAt,
        resolvedAt: approvals.resolvedAt,
        quoteId: quotes.id,
        quoteNumber: quotes.quoteNumber,
        quoteStatus: quotes.status,
        projectId: projects.id,
        projectName: projects.name,
        referenceCode: projects.referenceCode,
        customer: projects.customer,
        address: projects.address,
        city: projects.city,
        state: projects.state,
      })
      .from(approvals)
      .innerJoin(quotes, eq(approvals.quoteId, quotes.id))
      .innerJoin(projects, eq(quotes.projectId, projects.id))
      .orderBy(
        // pending rows first (null resolvedAt sorts first in ASC)
        asc(approvals.resolvedAt),
        desc(approvals.createdAt),
      );

    return rows as ApprovalRow[];
  },
);

// ---------------------------------------------------------------------------
// Mutations
// ---------------------------------------------------------------------------

export const approveApproval = createServerFn({ method: "POST" })
  .inputValidator((id: number) => id)
  .handler(async ({ data: id }) => {
    const { requireViewer } = await import("@/server/viewer");
    await requireViewer("approve quotes");
    const { getDb } = await import("@/server/dbHandle");
    const { approvals, quotes, projects } = await import("@/server/db/schema");
    const { eq } = await import("drizzle-orm");
    const db = await getDb();

    // Approving sends the quote, so the draft must be complete first.
    const [pending] = await db
      .select({ quoteId: approvals.quoteId })
      .from(approvals)
      .where(eq(approvals.id, id));
    if (pending) {
      const { assertQuoteSendable } = await import("@/server/quoteReadiness");
      await assertQuoteSendable({ quoteId: pending.quoteId });
    }

    // 1. Mark approval resolved
    const [approval] = await db
      .update(approvals)
      .set({ status: "approved", resolvedAt: new Date() })
      .where(eq(approvals.id, id))
      .returning();

    if (!approval) throw new Error(`Approval ${id} not found`);

    // 2. Update the quote status → "sent" (approved = ready to send)
    const [quote] = await db
      .update(quotes)
      .set({ status: "sent", updatedAt: new Date() })
      .where(eq(quotes.id, approval.quoteId))
      .returning();

    // 3. Keep project status in sync
    if (quote) {
      await db
        .update(projects)
        .set({ status: "sent", updatedAt: new Date() })
        .where(eq(projects.id, quote.projectId));
    }

    return approval;
  });

export const requestChangesApproval = createServerFn({ method: "POST" })
  .inputValidator((id: number) => id)
  .handler(async ({ data: id }) => {
    // Sending a quote back for changes is the other half of deciding on it, so
    // it takes the same permission as approving.
    const { requireViewer } = await import("@/server/viewer");
    await requireViewer("decide on flagged quotes");
    const { getDb } = await import("@/server/dbHandle");
    const { approvals, quotes, projects } = await import("@/server/db/schema");
    const { eq } = await import("drizzle-orm");
    const db = await getDb();

    // 1. Mark approval resolved (changes requested)
    const [approval] = await db
      .update(approvals)
      .set({ status: "changes", resolvedAt: new Date() })
      .where(eq(approvals.id, id))
      .returning();

    if (!approval) throw new Error(`Approval ${id} not found`);

    // 2. Revert quote to draft so the estimator can rework it
    const [quote] = await db
      .update(quotes)
      .set({ status: "draft", updatedAt: new Date() })
      .where(eq(quotes.id, approval.quoteId))
      .returning();

    // 3. Keep project status in sync → in_progress (back to work)
    if (quote) {
      await db
        .update(projects)
        .set({ status: "in_progress", updatedAt: new Date() })
        .where(eq(projects.id, quote.projectId));
    }

    return approval;
  });

// ---------------------------------------------------------------------------
// Flag a quote for approval — sets quote.status = "flagged" AND inserts an
// approvals row so the flagged quote appears in the Approvals page.
// ---------------------------------------------------------------------------

export const flagQuoteForApproval = createServerFn({ method: "POST" })
  .inputValidator(
    (input: { quoteId: number; flaggedBy: string; note?: string | null }) =>
      input,
  )
  .handler(async ({ data }) => {
    const { requireViewer } = await import("@/server/viewer");
    await requireViewer("flag a quote for approval");

    const { getDb } = await import("@/server/dbHandle");
    const { approvals, quotes, projects } = await import("@/server/db/schema");
    const { eq } = await import("drizzle-orm");
    const db = await getDb();

    // 1. Insert the approvals record (pending)
    const [approval] = await db
      .insert(approvals)
      .values({
        quoteId: data.quoteId,
        flaggedBy: data.flaggedBy,
        note: data.note ?? null,
        status: "pending",
      })
      .returning();

    // 2. Flip the quote's own status to "flagged"
    const [quote] = await db
      .update(quotes)
      .set({ status: "flagged", updatedAt: new Date() })
      .where(eq(quotes.id, data.quoteId))
      .returning();

    // 3. Flip the project status to "flagged" as well
    if (quote) {
      await db
        .update(projects)
        .set({ status: "flagged", updatedAt: new Date() })
        .where(eq(projects.id, quote.projectId));
    }

    return approval;
  });
