import { createServerFn } from "@tanstack/react-start";
import type {
  Project,
  Quote,
  LineItem,
  PricingSettings,
} from "@/server/db/schema";
import type { QuoteSummary } from "@/lib/pricing";

export type QuotePageData = {
  project: Project;
  quote: Quote;
  lineItems: LineItem[];
  settings: PricingSettings;
  summary: QuoteSummary;
};

export const getQuotePageData = createServerFn({ method: "GET" })
  .inputValidator((projectId: number) => projectId)
  .handler(async ({ data: projectId }): Promise<QuotePageData> => {
    const { getDb } = await import("@/server/dbHandle");
    const { projects, quotes, lineItems, pricingSettings } = await import(
      "@/server/db/schema"
    );
    const { eq, asc } = await import("drizzle-orm");
    const { computeQuote, effectivePricingSettings } = await import(
      "@/lib/pricing"
    );
    const db = await getDb();

    // All queries in one parallel batch
    const [projectRows, settingsRows] = await Promise.all([
      db.select().from(projects).where(eq(projects.id, projectId)).limit(1),
      db.select().from(pricingSettings).limit(1),
    ]);

    const project = projectRows[0];
    if (!project) throw new Error(`Project ${projectId} not found`);

    // Auto-create default pricing settings if none exist
    let settings = settingsRows[0];
    if (!settings) {
      const [created] = await db.insert(pricingSettings).values({}).returning();
      settings = created;
    }

    const quoteRows = await db
      .select()
      .from(quotes)
      .where(eq(quotes.projectId, projectId))
      .limit(1);

    // Auto-create a quote if none exists for this project
    let quote = quoteRows[0];
    if (!quote) {
      const quoteNumber = project.referenceCode || `Q-${projectId}`;
      const [created] = await db
        .insert(quotes)
        .values({
          projectId,
          quoteNumber,
          status: "draft",
        })
        .returning();
      quote = created;
    }

    const items = await db
      .select()
      .from(lineItems)
      .where(eq(lineItems.quoteId, quote.id))
      .orderBy(asc(lineItems.sortOrder), asc(lineItems.id));

    // This project's own energy/incentive rates where it has them, the
    // workspace defaults where it doesn't. Resolved here rather than read
    // raw, so this page and the dashboard cannot disagree.
    const summary = computeQuote(
      items,
      effectivePricingSettings(settings, project),
      project.model,
    );

    return { project, quote, lineItems: items, settings, summary };
  });
