import { createServerFn } from "@tanstack/react-start";
import type {
  AuditEquipmentLine,
  AuditFixture,
} from "@/services/ai/auditParser";

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

/** @deprecated Templates are no longer used. Kept for backwards compatibility only. */
export type TemplateId =
  | "interior"
  | "exterior"
  | "tenant-fitout"
  | "esco-labor";

export type WizardPayload = {
  // Project fields
  name: string;
  customer: string;
  contactPerson: string | null;
  contactEmail: string | null;
  address: string;
  city: string;
  state: string;
  buildingType: string | null;
  utilityCompany: string;
  scope: string | null;
  model: "turnkey" | "labor";
  fixtureCount: number;
  notes: string | null;

  // Quote
  estimatorName: string | null;

  // Wizard config — template is optional (deprecated; AI generates content instead)
  template?: TemplateId;
  laborRatePerHr: number;
  specialEquipment: "lift" | "recycling" | "none";
  includeIncentives: "both" | "comed" | "none";

  /**
   * When present (real AI parsing), these replace the template-default line
   * items. materialCostPer is already zeroed for labor-only in the parser.
   */
  extractedFixtures?: AuditFixture[];

  /**
   * Non-fixture cost lines pulled from the uploaded file by the AI parser
   * (equipment rentals, scaffolding, samples, fuel, storage, transport, etc.)
   * — inserted as `kind: "equipment"` line items, alongside any fixtures.
   */
  extractedEquipmentLines?: AuditEquipmentLine[];

  /** Scope-of-work paragraph seeded from the template (stored on quote.scopeText) */
  scopeText?: string | null;
  /** Terms & conditions text seeded from the template (stored on quote.termsText) */
  termsText?: string | null;
  /** Internal estimating notes seeded from the template (stored on quote.notes) */
  quoteNotes?: string | null;

  /** Audit file to attach to the project in /audits (optional) */
  auditFile?: {
    base64: string;
    filename: string;
    mimeType: string;
  } | null;
};

export type WizardResult = {
  projectId: number;
  quoteId: number;
  referenceCode: string;
};

// ---------------------------------------------------------------------------
// Default line items per template × model
// ---------------------------------------------------------------------------

type LineItemSeed = {
  kind: "fixture" | "equipment";
  description: string;
  ledRetrofit?: string;
  qty: number;
  laborCostPer?: number;
  materialCostPer?: number;
  recyclingCostPer?: number;
  wattsBefore?: number;
  wattsAfter?: number;
  unitPrice?: number;
  /** JSON-stringified CostBreakdownItem[] for equipment lines with an itemized rental cost. */
  equipmentBreakdown?: string;
  sortOrder: number;
};

function buildLineItems(
  template: TemplateId,
  model: "turnkey" | "labor",
  laborRate: number,
  specialEquipment: WizardPayload["specialEquipment"],
): LineItemSeed[] {
  // laborCostPer = mins ÷ 60 × laborRate (round to 2 dp)
  const lc = (mins: number) => Math.round((mins / 60) * laborRate * 100) / 100;
  const mat = (v: number) => (model === "labor" ? 0 : v);

  const items: LineItemSeed[] = [];
  let order = 0;

  // ── Interior ────────────────────────────────────────────────────────────
  if (template === "interior") {
    items.push(
      {
        kind: "fixture",
        description: "2×4 Fluorescent Troffer (3-lamp T8, 96 W)",
        ledRetrofit: "2×4 LED Troffer 40 W 3500 K",
        qty: 48,
        laborCostPer: lc(25),
        materialCostPer: mat(112),
        recyclingCostPer: 3.5,
        wattsBefore: 96,
        wattsAfter: 40,
        sortOrder: ++order,
      },
      {
        kind: "fixture",
        description: "CFL Downlight 6″ (26 W)",
        ledRetrofit: "LED Downlight Retrofit 6″ 15 W",
        qty: 16,
        laborCostPer: lc(20),
        materialCostPer: mat(68),
        recyclingCostPer: 2.0,
        wattsBefore: 26,
        wattsAfter: 15,
        sortOrder: ++order,
      },
      {
        kind: "fixture",
        description: "Incandescent Exit Sign (40 W)",
        ledRetrofit: "LED Exit Sign w/ Battery Backup (5 W)",
        qty: 8,
        laborCostPer: lc(18),
        materialCostPer: mat(38),
        recyclingCostPer: 1.0,
        wattsBefore: 40,
        wattsAfter: 5,
        sortOrder: ++order,
      },
    );
  }

  // ── Exterior ────────────────────────────────────────────────────────────
  if (template === "exterior") {
    items.push(
      {
        kind: "fixture",
        description: "HPS Shoebox Pole Fixture (250 W)",
        ledRetrofit: "LED Shoebox 100 W",
        qty: 8,
        laborCostPer: lc(40),
        materialCostPer: mat(295),
        recyclingCostPer: 6.0,
        wattsBefore: 250,
        wattsAfter: 100,
        sortOrder: ++order,
      },
      {
        kind: "fixture",
        description: "Metal Halide Wall Pack (175 W)",
        ledRetrofit: "LED Wall Pack 60 W Dusk-to-Dawn",
        qty: 12,
        laborCostPer: lc(36),
        materialCostPer: mat(145),
        recyclingCostPer: 4.0,
        wattsBefore: 175,
        wattsAfter: 60,
        sortOrder: ++order,
      },
      {
        kind: "fixture",
        description: "HPS Canopy Fixture (150 W)",
        ledRetrofit: "LED Canopy 50 W",
        qty: 6,
        laborCostPer: lc(30),
        materialCostPer: mat(185),
        recyclingCostPer: 4.0,
        wattsBefore: 150,
        wattsAfter: 50,
        sortOrder: ++order,
      },
    );
  }

  // ── Tenant Fit-out ───────────────────────────────────────────────────────
  if (template === "tenant-fitout") {
    items.push(
      {
        kind: "fixture",
        description: "2×2 Fluorescent Troffer (2-lamp T8, 64 W)",
        ledRetrofit: "2×2 LED Flat Panel 30 W 4000 K",
        qty: 32,
        laborCostPer: lc(22),
        materialCostPer: mat(95),
        recyclingCostPer: 3.0,
        wattsBefore: 64,
        wattsAfter: 30,
        sortOrder: ++order,
      },
      {
        kind: "fixture",
        description: "Linear Fluorescent Strip (2-lamp T8, 64 W)",
        ledRetrofit: "LED Strip Light 25 W",
        qty: 20,
        laborCostPer: lc(20),
        materialCostPer: mat(72),
        recyclingCostPer: 2.5,
        wattsBefore: 64,
        wattsAfter: 25,
        sortOrder: ++order,
      },
    );
  }

  // ── ESCO Labor-only ─────────────────────────────────────────────────────
  if (template === "esco-labor") {
    items.push(
      {
        kind: "fixture",
        description: "2×4 Fluorescent Troffer (remove & recycle)",
        ledRetrofit: "LED Troffer (ESCO-furnished)",
        qty: 60,
        laborCostPer: lc(25),
        materialCostPer: 0,
        recyclingCostPer: 3.5,
        wattsBefore: 96,
        wattsAfter: 40,
        sortOrder: ++order,
      },
      {
        kind: "fixture",
        description: "CFL Downlight (remove & recycle)",
        ledRetrofit: "LED Downlight (ESCO-furnished)",
        qty: 24,
        laborCostPer: lc(20),
        materialCostPer: 0,
        recyclingCostPer: 2.0,
        wattsBefore: 26,
        wattsAfter: 15,
        sortOrder: ++order,
      },
    );
  }

  // ── Special equipment rows ───────────────────────────────────────────────
  if (specialEquipment === "lift") {
    items.push({
      kind: "equipment",
      description: "Scissor Lift Rental (5 days)",
      qty: 1,
      unitPrice: 1_400,
      sortOrder: ++order,
    });
  }
  if (specialEquipment === "recycling") {
    items.push({
      kind: "equipment",
      description: "Fluorescent Lamp Recycling Haul-off",
      qty: 1,
      unitPrice: 650,
      sortOrder: ++order,
    });
  }

  return items;
}

// ---------------------------------------------------------------------------
// Reference code generator  IL-20260427-ASA
// ---------------------------------------------------------------------------
function generateReferenceCode(city: string): string {
  const today = new Date();
  const datePart = today.toISOString().slice(0, 10).replace(/-/g, "");
  const cityPart = city
    .toUpperCase()
    .replace(/[^A-Z]/g, "")
    .slice(0, 3)
    .padEnd(3, "X");
  return `IL-${datePart}-${cityPart}`;
}

// ---------------------------------------------------------------------------
// Server function
// ---------------------------------------------------------------------------
export const buildQuoteFromWizard = createServerFn({ method: "POST" })
  .inputValidator((payload: WizardPayload) => payload)
  .handler(async ({ data }): Promise<WizardResult> => {
    const { requireViewer } = await import("@/server/viewer");
    await requireViewer("build a quote");

    const { getDb } = await import("@/server/dbHandle");
    const { projects, quotes, lineItems } = await import("@/server/db/schema");
    const db = await getDb();

    // 1. Create project
    const referenceCode = generateReferenceCode(data.city);
    const [project] = await db
      .insert(projects)
      .values({
        referenceCode,
        name: data.name,
        customer: data.customer,
        contactPerson: data.contactPerson,
        contactEmail: data.contactEmail,
        address: data.address,
        city: data.city,
        state: data.state,
        buildingType: data.buildingType,
        utilityCompany: data.utilityCompany,
        scope: data.scope,
        model: data.model,
        status: "new",
        fixtureCount: data.fixtureCount,
        notes: data.notes,
        createdBy: data.estimatorName,
      })
      .returning();

    // 2. Create quote
    const quoteNumber = `Q-${String(project.id).padStart(5, "0")}`;
    const validUntil = new Date();
    validUntil.setDate(validUntil.getDate() + 90);

    const [quote] = await db
      .insert(quotes)
      .values({
        projectId: project.id,
        quoteNumber,
        status: "draft",
        estimatorName: data.estimatorName,
        validUntil: validUntil.toISOString().slice(0, 10),
        notes: data.quoteNotes ?? null,
        scopeText: data.scopeText ?? null,
        termsText: data.termsText ?? null,
      })
      .returning();

    // 3. Line items — prefer AI-extracted fixtures when available
    // ── Helpers ──────────────────────────────────────────────────────────────
    /** Coerce a value to a safe positive integer (returns null if unusable). */
    const safeInt = (v: unknown): number | null => {
      const n = Math.round(Number(v));
      return Number.isFinite(n) && n > 0 ? n : null;
    };
    /** Coerce a value to a safe non-negative number (2 dp). */
    const safeMoney = (v: unknown): number => {
      const n = Number(v);
      return Number.isFinite(n) && n >= 0 ? Math.round(n * 100) / 100 : 0;
    };

    // ── Build seeds — fall back to interior when no template provided ──────────
    const templateSeeds = buildLineItems(
      data.template ?? "interior",
      data.model,
      data.laborRatePerHr,
      data.specialEquipment,
    );

    // Coerce and validate each AI-extracted fixture (LED retrofit rows only)
    const aiFixtures: LineItemSeed[] = (data.extractedFixtures ?? []).reduce<
      LineItemSeed[]
    >((acc, fx, i) => {
      const qty = safeInt(fx.qty);
      if (!qty) return acc; // skip zero/invalid qty rows
      acc.push({
        kind: "fixture",
        description: String(fx.description || "Fixture").slice(0, 500),
        ledRetrofit: String(fx.ledRetrofit || "LED Retrofit").slice(0, 500),
        qty,
        laborCostPer: safeMoney(fx.laborCostPer),
        materialCostPer:
          data.model === "labor" ? 0 : safeMoney(fx.materialCostPer),
        recyclingCostPer: safeMoney(fx.recyclingCostPer),
        wattsBefore: Math.round(Math.max(0, Number(fx.wattsBefore) || 0)),
        wattsAfter: Math.round(Math.max(0, Number(fx.wattsAfter) || 0)),
        sortOrder: i + 1,
      });
      return acc;
    }, []);

    // Coerce and validate each AI-extracted non-fixture cost line (equipment
    // rentals, scaffolding, samples, fuel, storage, transport, etc.) — these
    // apply to ANY job type, not just LED retrofit, so they're kept even when
    // aiFixtures ends up empty (e.g. a relamping or event-lighting job).
    const aiEquipmentLines: LineItemSeed[] = (
      data.extractedEquipmentLines ?? []
    ).reduce<LineItemSeed[]>((acc, eq, i) => {
      const qty = safeInt(eq.qty) ?? 1;
      // Preserve negative unit prices (credits/returns, e.g. a lamp return
      // adjustment) — only skip when there's genuinely no cost data at all.
      const rawPrice = Number(eq.unitPrice);
      if (!Number.isFinite(rawPrice) || rawPrice === 0) return acc;
      const unitPrice = Math.round(rawPrice * 100) / 100;
      const breakdown =
        Array.isArray(eq.breakdown) && eq.breakdown.length > 0
          ? eq.breakdown
              .filter((b) => b && typeof b.label === "string")
              .map((b) => ({
                label: b.label.slice(0, 100),
                amount: safeMoney(b.amount),
              }))
          : null;
      acc.push({
        kind: "equipment",
        description: String(eq.description || "Equipment / Other Cost").slice(
          0,
          500,
        ),
        qty,
        unitPrice,
        equipmentBreakdown:
          breakdown && breakdown.length > 0
            ? JSON.stringify(breakdown)
            : undefined,
        sortOrder: aiFixtures.length + i + 1,
      });
      return acc;
    }, []);

    let seeds: LineItemSeed[];

    if (aiFixtures.length > 0 || aiEquipmentLines.length > 0) {
      // Real AI extraction produced at least something usable — use it as-is
      // (fixtures and/or equipment lines), plus any equipment-only rows from
      // the deprecated template picker (kept for backwards compatibility).
      seeds = [
        ...aiFixtures,
        ...aiEquipmentLines,
        ...templateSeeds
          .filter((s) => s.kind === "equipment")
          .map((s, i) => ({
            ...s,
            sortOrder: aiFixtures.length + aiEquipmentLines.length + i + 1,
          })),
      ];
    } else {
      // Nothing usable extracted at all — fall back to template defaults
      seeds = templateSeeds;
    }

    // ── Guaranteed fallback: ensure the quote is never left completely empty ──
    if (seeds.length === 0) {
      seeds = buildLineItems(
        "interior",
        data.model,
        data.laborRatePerHr,
        "none",
      );
    }

    if (seeds.length > 0) {
      await db.insert(lineItems).values(
        seeds.map((s) => ({
          quoteId: quote.id,
          kind: s.kind,
          sortOrder: s.sortOrder,
          description: s.description,
          qty: s.qty,
          ledRetrofit: s.ledRetrofit ?? null,
          laborCostPer: s.laborCostPer != null ? String(s.laborCostPer) : null,
          materialCostPer:
            s.materialCostPer != null ? String(s.materialCostPer) : null,
          recyclingCostPer:
            s.recyclingCostPer != null ? String(s.recyclingCostPer) : null,
          wattsBefore: s.wattsBefore ?? null,
          wattsAfter: s.wattsAfter ?? null,
          unitPrice: s.unitPrice != null ? String(s.unitPrice) : null,
          equipmentBreakdown: s.equipmentBreakdown ?? null,
        })),
      );
    }

    // Attach the audit file to the project in /audits if provided
    if (data.auditFile?.base64 && data.auditFile.filename) {
      try {
        const buffer = Buffer.from(data.auditFile.base64, "base64");
        const size = buffer.length;

        const key = `uploads/${project.id}/${Date.now()}-${data.auditFile.filename}`;
        let s3Key: string | null = null;
        try {
          const { uploadFile } = await import("@/server/s3/client");
          await uploadFile(key, buffer, {
            contentType: data.auditFile.mimeType,
          });
          s3Key = key;
        } catch (err) {
          console.error(
            `[storage] wizardService: failed to store "${key}": ${err instanceof Error ? err.message : String(err)}`,
          );
        }

        const { files } = await import("@/server/db/schema");
        await db.insert(files).values({
          projectId: project.id,
          filename: data.auditFile.filename,
          type: "audit",
          size,
          s3Key,
        });
      } catch {
        // File attachment is non-critical — never fail the quote build
      }
    }

    return { projectId: project.id, quoteId: quote.id, referenceCode };
  });
