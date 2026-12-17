/**
 * src/services/db/sheetScanService.ts
 *
 * Reading the documents for a job — photos of hand-written counts, PDFs,
 * spreadsheets, emailed scopes — into rows the Job Costing sheet can use.
 *
 * The reading itself is done by `parseAuditFileCore`, which already knows how
 * to send an image or a PDF to the model (`auditParser.ts`) — this is the
 * translation layer between what it returns (per-fixture **dollars**, the shape
 * the retired wizard wanted) and what the sheet needs (per-fixture **minutes**,
 * priced at the project's own internal rate).
 *
 * Three things it does beyond translating:
 *
 *  • **Several documents at once.** A real job arrives as an email plus a
 *    distributor quote plus a photo, and each is read independently so one
 *    unreadable file never loses the others.
 *  • **Questions instead of guesses.** Anything the documents genuinely don't
 *    say ("is this labor-only?") comes back as a question; answering it and
 *    re-reading refines the result rather than replacing it.
 *  • **A record of what was proposed vs. used.** Every read is logged to
 *    `ai_suggestions`, so the estimator's corrections become training data.
 */

import { createServerFn } from "@tanstack/react-start";

/** One line the scan found, ready to become a row of the sheet. */
export type ScannedLine = {
  description: string;
  ledRetrofit: string;
  qty: number;
  /**
   * Before/after wattage per fixture, or `null` when the document didn't say.
   *
   * These used to be flattened into `notes` as "96W → 40W" text, because the
   * sheet had no wattage columns to put them in — so a load reduction the
   * document plainly stated never reached the quote. They now land in the
   * sheet's own columns, and `null` stays `null` rather than becoming a 0 the
   * document never claimed.
   */
  wattsBefore: number | null;
  wattsAfter: number | null;
  laborMinutes: number;
  materialCost: number;
  notes: string;
  /**
   * True when the minutes were worked out from a labor cost rather than read
   * off the page, so the review step can say which figures are inferred.
   */
  laborMinutesDerived: boolean;
};

/** One non-fixture cost the documents mention — lift, dumpster, storage, samples. */
export type ScannedCost = {
  label: string;
  amount: number;
  notes: string;
};

/** Project details the documents state, used only to fill blanks on the form. */
export type ScannedProjectFields = {
  customer: string | null;
  address: string | null;
  city: string | null;
  state: string | null;
  buildingType: string | null;
  utilityCompany: string | null;
  scope: string | null;
  suggestedModel: "turnkey" | "labor" | null;
};

/** Per-document outcome, so a partial success can be reported honestly. */
export type ScannedDocument = {
  filename: string;
  documentType: string | null;
  isQuoteSource: boolean;
  lineCount: number;
  costCount: number;
  notes: string | null;
  /** True when nothing usable came back (no AI key, unreadable file, …). */
  failed: boolean;
  failureReason: string | null;
  /** Parts of a large file and whether each was read (staged reading). */
  coverage?: {
    part: string;
    status: "read" | "failed";
    detail: string | null;
  }[];
};

export type SheetScanResult = {
  lines: ScannedLine[];
  /** Non-fixture costs found across the documents. */
  costs: ScannedCost[];
  /** Project details found, for filling blank form fields only. */
  project: ScannedProjectFields;
  /** One entry per document read. */
  documents: ScannedDocument[];
  /** Short questions the estimator should answer; [] when unambiguous. */
  questions: string[];
  /** What the model decided the document is ("handwritten audit notes", …). */
  documentType: string | null;
  /** False when the page plainly isn't a source of quote lines. */
  isQuoteSource: boolean;
  /** Anything the model wants to flag — illegible words, assumptions made. */
  notes: string | null;
  /** True when no document could be read, so nothing here came from a file. */
  isDemo: boolean;
  demoReason: "no_key" | "parse_error" | null;
  /** Suggested project model, when the document implies one. */
  suggestedModel: "turnkey" | "labor" | null;
  /** Row id in `ai_suggestions`, for recording what was accepted. */
  suggestionId: number | null;
};

export type ScanDocumentInput = {
  base64: string;
  filename: string;
  mimeType: string;
};

/**
 * Minutes for one fixture.
 *
 * Prefers a time the document actually stated. Falls back to converting the
 * labor cost at the project's own rate — the same derivation
 * `reconstructSnapshot` uses when reopening an old project, so a scanned line
 * and a rebuilt line agree.
 */
export function laborMinutesFor(
  statedMinutes: number | null,
  laborCostPer: number,
  laborRate: number,
): { minutes: number; derived: boolean } {
  if (statedMinutes && statedMinutes > 0) {
    return { minutes: Math.round(statedMinutes), derived: false };
  }
  if (laborRate > 0 && laborCostPer > 0) {
    return {
      minutes: Math.round((laborCostPer / laborRate) * 60),
      derived: true,
    };
  }
  return { minutes: 0, derived: false };
}

/**
 * Which of the model's three text fields belongs in which sheet column.
 *
 * The prompt says `description` is the EXISTING fixture, but a model still
 * sometimes writes the new product there ("2x4 LED Troffer 40W (replacing
 * 3-lamp T8)") and puts the real existing fixture in `existingLamp`. Taken
 * literally that filled BOTH sheet columns with the LED product and threw the
 * existing fixture away — so `existingLamp` wins whenever `description` is
 * clearly just the retrofit restated.
 *
 * Anything that can't be shown in a column (the lamp/ballast detail) comes back
 * as a note rather than being lost.
 */
export function fixtureColumnsFor(fields: {
  description?: string | null;
  existingLamp?: string | null;
  ledRetrofit?: string | null;
}): { existing: string; retrofit: string; lampNote: string } {
  const description = (fields.description ?? "").trim();
  const existingLamp = (fields.existingLamp ?? "").trim();
  const retrofit = (fields.ledRetrofit ?? "").trim();

  const descriptionIsRetrofit =
    retrofit.length > 0 &&
    description.toLowerCase().startsWith(retrofit.toLowerCase());

  const existing =
    existingLamp && (descriptionIsRetrofit || !description)
      ? existingLamp
      : description || existingLamp;

  return {
    existing,
    retrofit,
    lampNote:
      existingLamp && existingLamp !== existing
        ? `Existing lamp: ${existingLamp}`
        : "",
  };
}

export type { ReadDocumentsInput } from "@/server/documentReader";

export const scanIntoSheet = createServerFn({ method: "POST" })
  .inputValidator(
    (input: {
      documents: ScanDocumentInput[];
      laborRate: number;
      answers?: { question: string; answer: string }[];
      userName?: string | null;
    }) => input,
  )
  .handler(async ({ data }): Promise<SheetScanResult> => {
    const { requireViewer } = await import("@/server/viewer");
    await requireViewer("read documents into the costing sheet");

    // The Scan button is hidden when on-demand reading is switched off; this
    // is what actually stops it happening.
    const { requireDocumentAi } = await import("@/server/analysisQueue");
    await requireDocumentAi("manual");
    // Dynamically imported so the reader's Node-only dependencies never reach
    // the client bundle — see the header of `@/server/documentReader`.
    const { readDocumentsIntoSheet } = await import("@/server/documentReader");
    return readDocumentsIntoSheet(data);
  });
