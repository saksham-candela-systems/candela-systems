/**
 * Reference workbook backtest: parse an uploaded .xlsx and compare it with
 * the takeoff's prepared estimate. Stateless per upload — nothing is
 * stored; the result carries the file's SHA-256 so a comparison can be
 * tied to the exact file that produced it.
 */
import { createServerFn } from "@tanstack/react-start";

const MAX_BYTES = 20 * 1024 * 1024;

export const compareReferenceWorkbook = createServerFn({ method: "POST" })
  .inputValidator(
    (input: { projectId: number; takeoffId: number; fileBase64: string }) => {
      if (
        !Number.isInteger(input.projectId) ||
        !Number.isInteger(input.takeoffId) ||
        typeof input.fileBase64 !== "string"
      )
        throw new Error("Invalid request.");
      return input;
    },
  )
  .handler(async ({ data }) => {
    const { requireViewer } = await import("@/server/viewer");
    await requireViewer("compare a reference workbook");
    const bytes = new Uint8Array(Buffer.from(data.fileBase64, "base64"));
    if (bytes.length === 0) throw new Error("The file is empty.");
    if (bytes.length > MAX_BYTES)
      throw new Error("The file is larger than 20 MB.");
    const { getDb } = await import("@/server/dbHandle");
    const S = await import("@/server/db/schema");
    const { eq } = await import("drizzle-orm");
    const db = await getDb();
    const [run] = await db
      .select()
      .from(S.lightingTakeoffs)
      .where(eq(S.lightingTakeoffs.id, data.takeoffId));
    if (!run) throw new Error("That takeoff no longer exists.");
    if (run.projectId !== data.projectId)
      throw new Error("That takeoff belongs to another project.");
    const prep = await (await import("@/server/estimating")).preparedForRun(
      run,
    );
    if (!prep) throw new Error("This takeoff has no bid estimate yet.");
    const { createHash } = await import("node:crypto");
    const sha = createHash("sha256").update(bytes).digest("hex");
    const { parseReferenceWorkbook } = await import("@/lib/reference/parse");
    const { compareReference } = await import("@/lib/reference/compare");
    const parsed = parseReferenceWorkbook(bytes, sha);
    const report = compareReference(parsed, prep.lines, prep.st);
    return {
      report,
      sheets: parsed.sheets.map((s) => ({
        name: s.name,
        kind: s.kind,
        layout: s.layout,
        headerRow: s.header?.row ?? null,
        lines: s.lines,
        hidden: s.hidden,
      })),
    };
  });
