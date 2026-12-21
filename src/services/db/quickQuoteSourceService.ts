/**
 * src/services/db/quickQuoteSourceService.ts
 *
 * Quick Quote step 3: find previous quotes to use as a source. READ-ONLY —
 * nothing here writes, and the source quote is never modified.
 *
 * Access follows normal project visibility: every signed-in workspace member
 * can see every project and quote (`requireViewer`), so they can search them.
 * Only what a source may contribute is returned (fixture lines, their
 * per-fixture costs, project type, scope) plus a list of the pricing
 * assumptions that will NOT be inherited. Approvals, signatures, chat
 * history and contact details are never read.
 */

import { createServerFn } from "@tanstack/react-start";
import type { QuickQuoteIntake } from "@/lib/quickQuote";
import type { SourceQuoteRow, SourceSearch } from "@/lib/quickQuoteSource";

const SCAN_LIMIT = 300;

export function toNumber(v: unknown): number | null {
  if (v === null || v === undefined || v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

export const searchSourceQuotes = createServerFn({ method: "POST" })
  .inputValidator((input: { intake: QuickQuoteIntake; query: string }) => {
    const query = String(input?.query ?? "").slice(0, 200);
    if (!input?.intake || !Array.isArray(input.intake.lines)) {
      throw new Error("Invalid intake.");
    }
    return { intake: input.intake, query };
  })
  .handler(async ({ data }): Promise<SourceSearch> => {
    const { requireViewer } = await import("@/server/viewer");
    await requireViewer("search previous quotes");
    const { getDb } = await import("@/server/dbHandle");
    const { quotes, projects, lineItems } = await import("@/server/db/schema");
    const { desc, eq, inArray } = await import("drizzle-orm");
    const { rankSourceQuotes } = await import("@/lib/quickQuoteSource");
    const db = await getDb();

    const heads = await db
      .select({
        quoteId: quotes.id,
        quoteNumber: quotes.quoteNumber,
        sentAt: quotes.sentAt,
        createdAt: quotes.createdAt,
        projectId: projects.id,
        projectName: projects.name,
        customer: projects.customer,
        model: projects.model,
        scope: projects.scope,
        salesTaxPct: projects.salesTaxPct,
        taxMode: projects.taxMode,
        incentivesEnabled: projects.incentivesEnabled,
        incentivePerWatt: projects.incentivePerWatt,
        energyRatePerKwh: projects.energyRatePerKwh,
        annualOperatingHours: projects.annualOperatingHours,
      })
      .from(quotes)
      .innerJoin(projects, eq(quotes.projectId, projects.id))
      .orderBy(desc(quotes.createdAt))
      .limit(SCAN_LIMIT);
    if (heads.length === 0)
      return rankSourceQuotes(data.intake, data.query, []);

    const items = await db
      .select()
      .from(lineItems)
      .where(
        inArray(
          lineItems.quoteId,
          heads.map((h) => h.quoteId),
        ),
      );

    const rows: SourceQuoteRow[] = heads.map((h) => {
      const own = items
        .filter((li) => li.quoteId === h.quoteId && li.kind === "fixture")
        .sort((a, b) => a.sortOrder - b.sortOrder || a.id - b.id);
      const markups = Array.from(
        new Set(
          own
            .map((li) => toNumber(li.materialMarkupPct))
            .filter((m): m is number => m !== null && m > 0)
            .map((m) => `${Math.round(m * 1000) / 10}%`),
        ),
      );
      const notInherited: string[] = [];
      const tax = toNumber(h.salesTaxPct);
      if (tax) notInherited.push(`Sales tax ${tax}%`);
      if (
        h.incentivesEnabled ||
        own.some((li) => toNumber(li.incentivePerFixture))
      ) {
        notInherited.push("Incentives");
      }
      if (h.energyRatePerKwh || h.annualOperatingHours || h.incentivePerWatt) {
        notInherited.push("Energy and incentive rates");
      }
      if (markups.length)
        notInherited.push(`Material markup ${markups.join(", ")}`);
      if (own.some((li) => toNumber(li.unitPriceOverride) !== null)) {
        notInherited.push("Price-per-fixture overrides");
      }
      const date = (h.sentAt ?? h.createdAt) as Date;
      return {
        quoteId: h.quoteId,
        projectId: h.projectId,
        quoteNumber: h.quoteNumber,
        projectName: h.projectName,
        customer: h.customer,
        model: h.model,
        scope: h.scope,
        date: new Date(date).toISOString(),
        dateLabel: h.sentAt ? "sent" : "created",
        lines: own.map((li) => ({
          key: li.sheetRowId ?? `li-${li.id}`,
          description: li.description,
          ledRetrofit: li.ledRetrofit,
          qty: li.qty,
          materialCostPer: toNumber(li.materialCostPer),
          laborCostPer: toNumber(li.laborCostPer),
        })),
        notInherited,
      };
    });

    return rankSourceQuotes(
      data.intake,
      data.query,
      rows.filter((r) => r.lines.length > 0),
    );
  });
