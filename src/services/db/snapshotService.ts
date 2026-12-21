import { createServerFn } from "@tanstack/react-start";

/**
 * Save a versioned snapshot of the current quote state.
 *
 * Exported as a plain function as well as a server fn so other server-side
 * services (e.g. rebuilding a quote from the intake form) can take a version
 * before they overwrite anything, without going back out over HTTP.
 */
export async function saveQuoteSnapshotFor(quoteId: number) {
  const { getDb } = await import("@/server/dbHandle");
  const { quotes, lineItems, quoteSnapshots, pricingSettings, projects } =
    await import("@/server/db/schema");
  const { eq, asc, count } = await import("drizzle-orm");
  const { computeQuote, effectivePricingSettings } = await import(
    "@/lib/pricing"
  );
  const db = await getDb();

  const [quote] = await db.select().from(quotes).where(eq(quotes.id, quoteId));
  if (!quote) throw new Error("Quote not found");

  const [project] = await db
    .select()
    .from(projects)
    .where(eq(projects.id, quote.projectId));
  const [settings] = await db.select().from(pricingSettings);
  const items = await db
    .select()
    .from(lineItems)
    .where(eq(lineItems.quoteId, quoteId))
    .orderBy(asc(lineItems.sortOrder), asc(lineItems.id));

  const summary = settings
    ? computeQuote(
        items,
        effectivePricingSettings(settings, project),
        project?.model ?? "turnkey",
      )
    : {
        materialTotal: 0,
        laborTotal: 0,
        recyclingTotal: 0,
        equipmentTotal: 0,
        grandTotal: 0,
        net: 0,
        deposit: 0,
        subtotal: 0,
        materials: 0,
        labor: 0,
        recycling: 0,
        equipment: 0,
      };

  // Get next version number
  const [{ value: existingCount }] = await db
    .select({ value: count() })
    .from(quoteSnapshots)
    .where(eq(quoteSnapshots.quoteId, quoteId));
  const version = Number(existingCount) + 1;
  const label = `v${version} – saved ${new Date().toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" })}`;

  const [snap] = await db
    .insert(quoteSnapshots)
    .values({
      quoteId,
      version,
      label,
      materialTotal: String(summary.materials ?? 0),
      laborTotal: String(summary.labor ?? 0),
      recyclingTotal: String(summary.recycling ?? 0),
      equipmentTotal: String(summary.equipment ?? 0),
      grandTotal: String(summary.subtotal ?? 0),
      net: String(summary.net ?? 0),
      deposit: String(summary.deposit ?? 0),
      lineItemsJson: JSON.stringify(items),
    })
    .returning();

  return snap;
}

/**
 * Server-fn wrapper around `saveQuoteSnapshotFor` for callers in the browser.
 *
 * Checked like every other write: a snapshot is a version of the work, and the only
 * reason to write one is that the work is about to change.
 */
export const saveQuoteSnapshot = createServerFn({ method: "POST" })
  .inputValidator((quoteId: number) => quoteId)
  .handler(async ({ data: quoteId }) => {
    const { requireViewer } = await import("@/server/viewer");
    await requireViewer("save a quote version");
    return saveQuoteSnapshotFor(quoteId);
  });

/** Load all snapshots for a quote, newest first */
export const listQuoteSnapshots = createServerFn({ method: "GET" })
  .inputValidator((quoteId: number) => quoteId)
  .handler(async ({ data: quoteId }) => {
    const { getDb } = await import("@/server/dbHandle");
    const { quoteSnapshots } = await import("@/server/db/schema");
    const { eq, desc } = await import("drizzle-orm");
    const db = await getDb();
    return db
      .select()
      .from(quoteSnapshots)
      .where(eq(quoteSnapshots.quoteId, quoteId))
      .orderBy(desc(quoteSnapshots.version));
  });
