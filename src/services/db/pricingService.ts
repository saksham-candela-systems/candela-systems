import { createServerFn } from "@tanstack/react-start";
import type { NewPricingSettings } from "@/server/db/schema";

export const getPricingSettings = createServerFn({ method: "GET" }).handler(
  async () => {
    const { getDb } = await import("@/server/dbHandle");
    const { pricingSettings } = await import("@/server/db/schema");
    const db = await getDb();
    const [row] = await db.select().from(pricingSettings).limit(1);
    return row ?? null;
  },
);

export const savePricingSettings = createServerFn({ method: "POST" })
  .inputValidator(
    (input: Partial<Omit<NewPricingSettings, "id" | "updatedAt">>) => input,
  )
  .handler(async ({ data }) => {
    const { requireViewer } = await import("@/server/viewer");
    await requireViewer("change workspace settings");
    const { getDb } = await import("@/server/dbHandle");
    const { pricingSettings } = await import("@/server/db/schema");
    const { eq } = await import("drizzle-orm");
    const db = await getDb();

    // Check if a row already exists
    const [existing] = await db
      .select({ id: pricingSettings.id })
      .from(pricingSettings)
      .limit(1);

    if (existing) {
      const [row] = await db
        .update(pricingSettings)
        .set({ ...data, updatedAt: new Date() })
        .where(eq(pricingSettings.id, existing.id))
        .returning();
      return row;
    } else {
      const [row] = await db
        .insert(pricingSettings)
        .values(data as NewPricingSettings)
        .returning();
      return row;
    }
  });

/**
 * Is file storage actually working?
 *
 * Exposed so the Settings page can answer "why didn't my upload work" without
 * anyone needing server access — which is precisely the position this app was
 * in when uploads were silently failing on production. Checking that the S3
 * environment variables exist is not the same as checking that a write
 * succeeds: expired credentials look perfectly configured.
 */
export const getStorageHealth = createServerFn({ method: "GET" }).handler(
  async () => {
    const { checkStorageHealth } = await import("@/server/storageHealth");
    return checkStorageHealth();
  },
);
