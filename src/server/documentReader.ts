/**
 * src/server/documentReader.ts
 *
 * Reading a job's documents into costing-sheet rows.
 *
 * ## Why this is under `src/server/` and not beside its types
 *
 * A `createServerFn` has its handler stripped from the client bundle; a plain
 * exported function does not. This is an ordinary async function, and its body
 * reaches `auditParser` → `docxText` → `node:zlib`, so leaving it in
 * `services/db/sheetScanService.ts` (which the scan dialog imports) dragged
 * Node built-ins into the browser build and broke it outright. Same rule as
 * `@/server/aiSuggestionLog` and `@/server/analysisQueue`.
 *
 * The types stay in `sheetScanService` because the client genuinely needs
 * them; only the work lives here.
 *
 * It exists as a plain function at all so the interactive Scan dialog and the
 * background analysis queue run **exactly** the same code — two readers that
 * drifted would mean the same file producing different rows depending on which
 * button was pressed.
 */

import type {
  ScanDocumentInput,
  ScannedCost,
  ScannedDocument,
  ScannedLine,
  ScannedProjectFields,
  SheetScanResult,
} from "@/services/db/sheetScanService";
import {
  fixtureColumnsFor,
  laborMinutesFor,
} from "@/services/db/sheetScanService";

/** Documents read in one go. Past this the wait stops being reasonable. */
const MAX_DOCUMENTS = 6;

/**
 * A wattage the document stated, or `null` when it didn't.
 *
 * The parser types these as plain numbers and uses 0 as its own "not stated"
 * value, so an unreadable or absent figure must not arrive in the sheet as a
 * measured 0 — that is the difference between "this fixture is being removed"
 * and "nobody wrote it down".
 */
function readWatts(value: unknown): number | null {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? Math.round(n) : null;
}

export type ReadDocumentsInput = {
  /** The documents to read. One is normal; several is a whole job's paperwork. */
  documents: ScanDocumentInput[];
  /** The form's own labor rate, so derived minutes match its pricing. */
  laborRate: number;
  /** Answers to questions asked on a previous read. */
  answers?: { question: string; answer: string }[];
  /** Who is reading, recorded with the suggestion. */
  userName?: string | null;
  /**
   * Called as each phase of a document begins.
   *
   * Exists for the background queue, which reports progress to a panel while
   * the read is in flight. The interactive dialog passes nothing and behaves
   * exactly as it always did.
   */
  onPhase?: (
    phase: "reading" | "analysing" | "translating",
    detail?: string,
  ) => Promise<void> | void;
};

/**
 * The whole read, as a plain function.
 *
 * Extracted from `scanIntoSheet` unchanged so the document-analysis queue can
 * run exactly the same code path as the interactive dialog — two readers that
 * drifted apart would mean a queued document and a manually-scanned one
 * producing different rows from the same file.
 */
export async function readDocumentsIntoSheet(
  data: ReadDocumentsInput,
): Promise<SheetScanResult> {
  {
    const { parseAuditFileCore } = await import("@/services/ai/auditParser");
    const laborRate = Number(data.laborRate) || 0;
    const answers = (data.answers ?? []).filter(
      (a) => a.question.trim() !== "" && a.answer.trim() !== "",
    );

    // Six is already a lot of AI calls for one click; past that the wait stops
    // being reasonable and the estimator is better off splitting the job.
    const documents = (data.documents ?? []).slice(0, MAX_DOCUMENTS);

    const lines: ScannedLine[] = [];
    const costs: ScannedCost[] = [];
    const questions: string[] = [];
    const outcomes: ScannedDocument[] = [];
    const project: ScannedProjectFields = {
      customer: null,
      address: null,
      city: null,
      state: null,
      buildingType: null,
      utilityCompany: null,
      scope: null,
      suggestedModel: null,
    };
    let anyRead = false;
    let firstDemoReason: "no_key" | "parse_error" | null = null;
    let firstNotes: string | null = null;
    let firstDocumentType: string | null = null;
    let anyQuoteSource = false;

    // Read one at a time, not in parallel: a large workbook can take 20-30s and
    // the API rate limit is shared, so a burst of six is more likely to fail
    // than to be quick.
    for (const doc of documents) {
      await data.onPhase?.("reading", doc.filename);
      await data.onPhase?.("analysing", doc.filename);
      const result = await parseAuditFileCore({
        base64: doc.base64,
        filename: doc.filename,
        mimeType: doc.mimeType,
        answers,
      });
      await data.onPhase?.("translating", doc.filename);

      // Demo data is NOT an extraction. Letting canned sample fixtures into a
      // real customer's price because a key was missing would be far worse
      // than showing nothing, so those rows are dropped and the reason is
      // reported instead.
      if (result.isDemo) {
        firstDemoReason ??= result.demoReason;
        firstNotes ??= result.notes;
        outcomes.push({
          filename: doc.filename,
          documentType: null,
          isQuoteSource: false,
          lineCount: 0,
          costCount: 0,
          notes: result.notes,
          failed: true,
          failureReason:
            result.demoReason === "no_key"
              ? "The AI assistant isn't configured on this app, so this document wasn't read."
              : (result.notes ??
                "This document couldn't be read. Try again, or type the lines in by hand."),
        });
        continue;
      }

      anyRead = true;
      anyQuoteSource ||= result.isQuoteSource;
      firstDocumentType ??= result.documentType;
      firstNotes ??= result.notes;

      const docLines: ScannedLine[] = result.fixtures
        .map((f) => {
          const { minutes, derived } = laborMinutesFor(
            f.laborMinutesPerFixture,
            Number(f.laborCostPer) || 0,
            laborRate,
          );
          const { existing, retrofit, lampNote } = fixtureColumnsFor(f);

          return {
            description: existing,
            ledRetrofit: retrofit,
            qty: Math.max(0, Math.round(Number(f.qty) || 0)),
            // Straight into the sheet's own wattage columns now that it has
            // them. A figure the document didn't state stays null — the
            // estimator is shown the gap rather than a fabricated 0.
            wattsBefore: readWatts(f.wattsBefore),
            wattsAfter: readWatts(f.wattsAfter),
            laborMinutes: minutes,
            materialCost:
              Math.round((Number(f.materialCostPer) || 0) * 100) / 100,
            // The lamp detail has no column of its own, so it is still carried
            // across as the line's note rather than thrown away.
            notes: lampNote,
            laborMinutesDerived: derived,
          };
        })
        // A line with no description and no quantity is not a line.
        .filter((l) => l.description.length > 0 || l.qty > 0);

      const docCosts: ScannedCost[] = (result.equipmentLines ?? [])
        .map((e) => {
          const amount =
            Math.round(
              (Number(e.unitPrice) || 0) * (Number(e.qty) || 1) * 100,
            ) / 100;
          const breakdown = (e.breakdown ?? [])
            .map((b) => `${b.label}: ${Number(b.amount) || 0}`)
            .join(", ");
          return {
            label: String(e.description ?? "Equipment / other cost").slice(
              0,
              200,
            ),
            amount,
            notes: breakdown
              ? `${doc.filename} — ${breakdown}`
              : `From ${doc.filename}`,
          };
        })
        // Zero adds nothing; a NEGATIVE line is a real credit/return and must
        // survive (dropping those was a live bug in the retired wizard).
        .filter((c) => c.amount !== 0);

      lines.push(...docLines);
      costs.push(...docCosts);
      for (const q of result.questions ?? []) {
        if (!questions.includes(q)) questions.push(q);
      }

      // First document to state a field wins — a later one never overwrites it.
      project.customer ??= result.customer;
      project.address ??= result.address;
      project.city ??= result.city;
      project.state ??= result.state;
      project.buildingType ??= result.buildingType;
      project.utilityCompany ??= result.utilityCompany;
      project.scope ??= result.scope;
      project.suggestedModel ??= result.suggestedModel;

      outcomes.push({
        filename: doc.filename,
        documentType: result.documentType,
        isQuoteSource: result.isQuoteSource,
        lineCount: docLines.length,
        costCount: docCosts.length,
        notes: result.notes,
        failed: false,
        failureReason: null,
      });
    }

    // Record what was proposed. This is instrumentation for learning how this
    // company actually prices work, so it must never break the read itself.
    let suggestionId: number | null = null;
    if (anyRead) {
      try {
        const { logAiSuggestion } = await import("@/server/aiSuggestionLog");
        suggestionId = await logAiSuggestion({
          source: "intake_documents",
          documentType: firstDocumentType,
          sourceFiles: documents.map((d) => d.filename),
          suggestion: { lines, costs, project, questions },
          clarifications: answers,
          userName: data.userName ?? null,
        });
      } catch (err) {
        console.error("[sheetScan] could not log the suggestion:", err);
      }
    }

    return {
      lines,
      costs,
      project,
      documents: outcomes,
      questions: questions.slice(0, 4),
      documentType: firstDocumentType,
      isQuoteSource: anyRead ? anyQuoteSource : false,
      notes: firstNotes,
      isDemo: !anyRead,
      demoReason: anyRead ? null : firstDemoReason,
      suggestedModel: project.suggestedModel,
      suggestionId,
    };
  }
}
