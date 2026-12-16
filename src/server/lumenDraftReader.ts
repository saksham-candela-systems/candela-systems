/**
 * src/server/lumenDraftReader.ts
 *
 * Server-only: reads one Lumen draft attachment with the existing document
 * reader (`parseAuditFileCore`) and turns it into evidence through
 * `readingFromAudit` — which refuses demo data and keeps "not stated" as
 * unknown instead of the reader's 0. Adds what the reader alone doesn't:
 *
 *   - byte-level checks (renamed, corrupted, password-protected files);
 *   - chunking of long text/spreadsheet content, with what didn't fit
 *     REPORTED rather than silently truncated;
 *   - Outlook attachments the .msg reader doesn't open, listed as unread;
 *   - a cache keyed by (owner, sha256, parser version).
 *
 * Document contents are source material only: they go to the extraction
 * model as data and never choose tools or actions.
 */

import type { AttachmentOutcome } from "@/lib/draftIntake";
import type { UploadReading } from "@/lib/quickQuoteUpload";
import type { LumenDraftAttachment } from "@/server/db/schema";

/** Bump when reading logic changes so cached readings are not reused. */
export const LUMEN_PARSER_VERSION = "lumen-draft-1";

export type ReadResult = {
  outcome: AttachmentOutcome;
  reading: UploadReading | null;
};

type StoredReading = {
  reading: UploadReading | null;
  outcome: AttachmentOutcome;
};

async function parse(base64: string, filename: string) {
  const { parseAuditFileCore } = await import("@/services/ai/auditParser");
  const { fixtureColumnsFor } = await import("@/services/db/sheetScanService");
  const { readingFromAudit } = await import("@/lib/quickQuoteUpload");
  const { mimeTypeForFilename } = await import("@/lib/fileTypes");
  const result = await parseAuditFileCore({
    base64,
    filename,
    mimeType: mimeTypeForFilename(filename),
  });
  return readingFromAudit(result, fixtureColumnsFor);
}

function mergeReadings(parts: UploadReading[]): UploadReading {
  const ok = parts.filter((p) => !p.failed);
  if (ok.length === 0) return parts[0];
  return {
    documentType: ok[0].documentType,
    notes:
      ok
        .map((p) => p.notes)
        .filter(Boolean)
        .join(" ") || null,
    questions: ok.flatMap((p) => p.questions).slice(0, 6),
    failed: false,
    failureReason: null,
    customer: ok.find((p) => p.customer)?.customer ?? null,
    location: ok.find((p) => p.location)?.location ?? null,
    scope: ok.find((p) => p.scope)?.scope ?? null,
    lines: ok.flatMap((p, i) =>
      p.lines.map((l) => ({ ...l, key: `c${i}-${l.key}` })),
    ),
    costs: ok.flatMap((p, i) =>
      p.costs.map((c) => ({
        ...c,
        key: `c${i}-${c.key}`,
        lineKeys: c.lineKeys?.map((k) => `c${i}-${k}`),
      })),
    ),
    unclear: ok.flatMap((p) => p.unclear),
  };
}

async function documentText(
  ext: string,
  bytes: Buffer,
): Promise<string | null> {
  if (ext === "csv" || ext === "txt") return bytes.toString("utf-8");
  if (ext === "xlsx" || ext === "xls") {
    try {
      const XLSX = await import("xlsx");
      const wb = XLSX.read(bytes, { type: "buffer" });
      return wb.SheetNames.map(
        (n) => `## Sheet: ${n}\n${XLSX.utils.sheet_to_csv(wb.Sheets[n])}`,
      ).join("\n\n");
    } catch {
      return null; // the reader reports its own specific message
    }
  }
  return null;
}

export async function readAttachmentBytes(
  att: Pick<LumenDraftAttachment, "id" | "filename">,
  bytes: Buffer,
): Promise<ReadResult> {
  const { contentProblem, extensionOf, chunkText, TEXT_CHUNK_CHARS } =
    await import("@/lib/lumenDraftFiles");
  const base: AttachmentOutcome = {
    id: att.id,
    filename: att.filename,
    status: "failed",
  };
  const problem = contentProblem(att.filename, new Uint8Array(bytes));
  if (problem) return { outcome: { ...base, error: problem }, reading: null };

  const ext = extensionOf(att.filename);
  const omitted: string[] = [];
  const unreadEmailAttachments: string[] = [];
  let reading: UploadReading;

  try {
    const text = await documentText(ext, bytes);
    if (text !== null && text.length > TEXT_CHUNK_CHARS) {
      const { chunks, omittedChars } = chunkText(text);
      const parts: UploadReading[] = [];
      for (const [i, c] of chunks.entries()) {
        parts.push(
          await parse(
            Buffer.from(c, "utf-8").toString("base64"),
            `${att.filename}.part${i + 1}.txt`,
          ),
        );
      }
      reading = mergeReadings(parts);
      const failedParts = parts.filter((p) => p.failed).length;
      if (failedParts && !reading.failed)
        omitted.push(
          `${failedParts} of ${parts.length} sections couldn't be read`,
        );
      if (omittedChars > 0)
        omitted.push(
          `the last ${Math.round((omittedChars / text.length) * 100)}% of the content (about ${omittedChars.toLocaleString("en-US")} characters) — over the reading limit`,
        );
    } else {
      reading = await parse(bytes.toString("base64"), att.filename);
    }
    if (ext === "msg") {
      const { extractMsgText } = await import("@/server/msgText");
      const email = await extractMsgText(bytes).catch(() => null);
      for (const a of email?.attachments ?? []) unreadEmailAttachments.push(a);
    }
  } catch (e) {
    return {
      outcome: {
        ...base,
        error:
          e instanceof Error ? e.message : "The document couldn't be read.",
      },
      reading: null,
    };
  }

  if (reading.failed)
    return {
      outcome: {
        ...base,
        error: reading.failureReason ?? "The document couldn't be read.",
        unreadEmailAttachments,
      },
      reading,
    };
  return {
    outcome: {
      ...base,
      status: omitted.length ? "partial" : "read",
      omitted,
      unreadEmailAttachments,
      unclear: reading.unclear,
    },
    reading,
  };
}

/**
 * Reads one stored attachment, reusing a cached reading of the same bytes
 * by the same owner and parser version. Persists the outcome on the row.
 */
export async function readStoredAttachment(
  att: LumenDraftAttachment,
): Promise<ReadResult> {
  const { getDb } = await import("@/lib/db");
  const { lumenDraftAttachments } = await import("@/server/db/schema");
  const { and, eq, inArray, isNotNull } = await import("drizzle-orm");
  const db = await getDb();

  // Failed readings are retried; only successful ones are reused.
  if (
    att.parserVersion === LUMEN_PARSER_VERSION &&
    att.reading &&
    (att.status === "read" || att.status === "partial")
  ) {
    const cached = JSON.parse(att.reading) as StoredReading;
    return {
      outcome: { ...cached.outcome, id: att.id, filename: att.filename },
      reading: cached.reading,
    };
  }
  const [hit] = await db
    .select()
    .from(lumenDraftAttachments)
    .where(
      and(
        eq(lumenDraftAttachments.ownerKey, att.ownerKey),
        eq(lumenDraftAttachments.sha256, att.sha256),
        eq(lumenDraftAttachments.parserVersion, LUMEN_PARSER_VERSION),
        inArray(lumenDraftAttachments.status, ["read", "partial"]),
        isNotNull(lumenDraftAttachments.reading),
      ),
    )
    .limit(1);

  let result: ReadResult;
  if (hit?.reading) {
    const cached = JSON.parse(hit.reading) as StoredReading;
    result = {
      outcome: { ...cached.outcome, id: att.id, filename: att.filename },
      reading: cached.reading,
    };
  } else {
    const { downloadFile } = await import("@/server/s3/client");
    let raw: Uint8Array | null = null;
    try {
      raw = await downloadFile(att.s3Key);
    } catch (e) {
      // Storage, not the document: recoverable, don't cache.
      throw new Error(
        `“${att.filename}” couldn't be loaded from storage${e instanceof Error ? ` (${e.message})` : ""}.`,
      );
    }
    if (!raw)
      return {
        outcome: {
          id: att.id,
          filename: att.filename,
          status: "failed",
          error: "The stored file is missing. Attach it again.",
        },
        reading: null,
      };
    result = await readAttachmentBytes(att, Buffer.from(raw));
  }

  const aiUnavailable =
    result.outcome.status === "failed" &&
    /isn't configured|not configured/i.test(result.outcome.error ?? "");
  await db
    .update(lumenDraftAttachments)
    .set({
      status: result.outcome.status,
      error: result.outcome.error ?? null,
      // A failure caused by missing AI configuration isn't a property of the
      // file, so it is not cached.
      parserVersion: aiUnavailable ? null : LUMEN_PARSER_VERSION,
      reading: aiUnavailable
        ? null
        : JSON.stringify({
            reading: result.reading,
            outcome: result.outcome,
          } satisfies StoredReading),
      updatedAt: new Date(),
    })
    .where(eq(lumenDraftAttachments.id, att.id));
  return result;
}
