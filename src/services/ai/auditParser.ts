/**
 * src/services/ai/auditParser.ts
 *
 * Server-side audit file parser powered by Claude Haiku.
 *
 * Key resolution order:
 *   1. process.env.AIS_ANTHROPIC_API_KEY  (platform-injected key — required)
 *
 * The server function NEVER throws — every failure path returns a valid
 * AuditResult with isDemo: true and canned demo data.
 *
 * File routing:
 *   .xlsx / .xls  → SheetJS → CSV text → Claude as plain text
 *   .csv / .txt   → decoded as UTF-8 → Claude as plain text
 *   .pdf          → sent as base64 PDF attachment (vision)
 *   .png / .jpg   → sent as base64 image attachment (vision)
 */

import { createServerFn } from "@tanstack/react-start";

// ─────────────────────────────────────────────────────────────────────────────
// Public types
// ─────────────────────────────────────────────────────────────────────────────

export type AuditFixture = {
  description: string;
  existingLamp: string | null;
  qty: number;
  ledRetrofit: string;
  wattsBefore: number;
  wattsAfter: number;
  laborCostPer: number;
  materialCostPer: number;
  recyclingCostPer: number;
  /**
   * Install time per fixture in minutes, when the source states it.
   *
   * The Job Costing sheet prices labor from MINUTES × the internal rate, not
   * from a dollar figure, so a scanned page that says "30 min each" should
   * arrive as 30 rather than being converted to money and back. Null when the
   * source only gives a labor cost — the caller then derives minutes from the
   * rate (see `laborMinutesFor`).
   */
  laborMinutesPerFixture: number | null;
};

/** One line of an itemized cost breakdown (e.g. a lift rental's Week/Delivery/Pickup/Fuel/Misc). */
export type CostBreakdownItem = {
  label: string;
  amount: number;
};

/**
 * A non-fixture cost line — equipment rental, scaffolding, samples, fuel,
 * labor-days, storage, transport, subcontracted labor, measurement fees, or
 * anything else that isn't an LED fixture retrofit row. Deliberately generic
 * (free-text description, no fixed category enum) so new job types/formats
 * don't require a schema or prompt overhaul — the AI just labels whatever it
 * finds.
 */
export type AuditEquipmentLine = {
  description: string;
  qty: number;
  unitPrice: number;
  /**
   * When the line's cost is built from several sub-costs shown together in
   * the source file (e.g. a lift rental broken into Week/Delivery/Pickup/
   * Fuel/Floor Protection/Misc), each sub-cost as its own {label, amount}.
   * unitPrice × qty should equal the sum of these amounts. Null for a plain
   * flat-price line.
   */
  breakdown: CostBreakdownItem[] | null;
};

export type AuditResult = {
  customer: string | null;
  address: string | null;
  city: string | null;
  state: string | null;
  buildingType: string | null;
  utilityCompany: string | null;
  scope: string | null;
  /** "turnkey" if the doc mentions supply/materials, "labor" if install-only */
  suggestedModel: "turnkey" | "labor" | null;
  fixtureCount: number;
  fixtures: AuditFixture[];
  /**
   * Non-fixture cost lines found in the file (equipment rentals, scaffolding,
   * samples, fuel, storage, transport, subcontracted labor, etc.). Always an
   * array (possibly empty) — never depends on the file being an LED retrofit
   * job specifically.
   */
  equipmentLines: AuditEquipmentLine[];
  /**
   * The AI's own short, free-text label for what kind of file this is (e.g.
   * "LED Retrofit Fixture Audit", "Chandelier Relamping Quote", "Holiday
   * Lighting Install & Storage Quote", "Job Tracking Log"). Not a fixed enum —
   * lets new job types show up without any code change.
   */
  documentType: string | null;
  /**
   * false when the file clearly isn't something a quote can be built from
   * (e.g. a mostly-blank crew day-tracking template, an equipment checklist
   * with no dollar values, a directions/notes-only sheet) — the UI should
   * show `notes` as a clear warning instead of presenting empty/guessed data
   * as if it were a real extraction.
   */
  isQuoteSource: boolean;
  /** Short plain-English note about parsing quality */
  notes: string | null;
  /**
   * Short, specific questions the estimator should answer because the document
   * genuinely doesn't say — e.g. "This lists 10 6-inch downlights with no
   * material cost — is this labor-only?".
   *
   * The extraction is always returned alongside these; answering them and
   * re-parsing (see `ParseAuditInput.answers`) refines it rather than replacing
   * it. Empty when the file is unambiguous.
   */
  questions: string[];
  /**
   * true  → canned demo data (no key or parse failure)
   * false → real AI extraction
   */
  isDemo: boolean;
  /**
   * Why isDemo is true, so the UI can show an accurate message instead of
   * always blaming a missing API key:
   *   "no_key"     → AIS_ANTHROPIC_API_KEY is not configured at all
   *   "parse_error" → a key IS configured, but the AI call, file read, or
   *                    response parsing failed (see `notes` for detail)
   *   null          → isDemo is false (real extraction)
   */
  demoReason: "no_key" | "parse_error" | null;
};

export type ClarifyingAnswer = {
  question: string;
  answer: string;
};

export type ParseAuditInput = {
  base64: string;
  filename: string;
  mimeType: string;
  /**
   * Answers to questions the model asked on a previous pass. Appended to the
   * user message as authoritative context, so a second parse honours them
   * instead of re-guessing (and instead of asking again).
   */
  answers?: ClarifyingAnswer[];
};

// ─────────────────────────────────────────────────────────────────────────────
// NOTE: the actual system prompt used at runtime lives in ONE place —
// `PROMPT_DEFAULTS.audit_parser` in `@/services/db/promptConfigService` (loaded
// via `loadPrompt("audit_parser")` below). A duplicate copy used to live here
// but was never actually wired up to the real handler, so edits to it silently
// had zero effect — removed to avoid that trap recurring for a future change.
// ─────────────────────────────────────────────────────────────────────────────

// ─────────────────────────────────────────────────────────────────────────────
// Canned demo result — returned whenever no key or any parse failure occurs
// ─────────────────────────────────────────────────────────────────────────────

const DEMO_RESULT: AuditResult = {
  customer: "Sample Customer Inc.",
  address: "123 Main St",
  city: "Chicago",
  state: "IL",
  buildingType: "Office",
  utilityCompany: "ComEd",
  scope: "Interior LED Retrofit – All Floors",
  suggestedModel: "turnkey",
  fixtureCount: 74,
  documentType: "LED Retrofit Fixture Audit (Demo)",
  isQuoteSource: true,
  isDemo: true,
  demoReason: "no_key",
  equipmentLines: [
    {
      description: "Scissor Lift Rental (1 week)",
      qty: 1,
      unitPrice: 3625,
      breakdown: [
        { label: "Week", amount: 2700 },
        { label: "Delivery", amount: 250 },
        { label: "Pickup", amount: 250 },
        { label: "Fuel", amount: 125 },
        { label: "Floor Protection", amount: 250 },
        { label: "Misc", amount: 50 },
      ],
    },
  ],
  fixtures: [
    {
      description: "2×4 Fluorescent Troffer (3-lamp T8, 96 W)",
      existingLamp: "F32T8",
      qty: 48,
      ledRetrofit: "2×4 LED Troffer 40 W 3500 K",
      wattsBefore: 96,
      wattsAfter: 40,
      laborCostPer: 38,
      laborMinutesPerFixture: 25,
      materialCostPer: 112,
      recyclingCostPer: 3.5,
    },
    {
      description: "CFL Downlight 6″ (26 W)",
      existingLamp: "GX24q-3 26W CFL",
      qty: 18,
      ledRetrofit: "LED Downlight Retrofit 6″ 15 W",
      wattsBefore: 26,
      wattsAfter: 15,
      laborCostPer: 32,
      laborMinutesPerFixture: 21,
      materialCostPer: 68,
      recyclingCostPer: 2,
    },
    {
      description: "Incandescent Exit Sign (40 W)",
      existingLamp: "A19 40W",
      qty: 8,
      ledRetrofit: "LED Exit Sign w/ Battery Backup (5 W)",
      wattsBefore: 40,
      wattsAfter: 5,
      laborCostPer: 28,
      laborMinutesPerFixture: 20,
      materialCostPer: 38,
      recyclingCostPer: 1,
    },
  ],
  notes:
    "Demo mode — no AI key configured. These are sample fixture estimates.",
  questions: [],
};

// ─────────────────────────────────────────────────────────────────────────────
// Key resolution
// ─────────────────────────────────────────────────────────────────────────────

function resolveApiKey(): string | null {
  if (typeof process === "undefined") return null;
  // Platform-injected key only — do not read ANTHROPIC_API_KEY directly
  return process.env.AIS_ANTHROPIC_API_KEY ?? null;
}

/**
 * Resolve the API key with a single short-delay retry.
 *
 * Rationale: this dev sandbox's env vars can be rewritten mid-session (e.g.
 * a routine storage-credential refresh touches `.env.local`), which triggers
 * a full Vite dev-server restart. A request that lands in the brief window
 * around that restart can transiently fail to read `process.env` before the
 * platform finishes re-injecting it, incorrectly producing "no key" for a
 * user whose key is actually configured. A single ~300ms recheck costs
 * nothing on the (overwhelmingly common) happy path and eliminates that
 * false negative.
 */
async function resolveApiKeyWithRetry(): Promise<string | null> {
  const first = resolveApiKey();
  if (first) return first;
  await new Promise((r) => setTimeout(r, 300));
  return resolveApiKey();
}

// ─────────────────────────────────────────────────────────────────────────────
// Core logic — NEVER throws; every path returns AuditResult. Exported as a
// plain function (not just the wrapped server fn below) so it can be invoked
// directly outside an HTTP request context — e.g. from test/debug scripts —
// without needing the TanStack Start server runtime's AsyncLocalStorage.
// ─────────────────────────────────────────────────────────────────────────────

export async function parseAuditFileCore(
  data: ParseAuditInput,
): Promise<AuditResult> {
  const ext = data.filename.split(".").pop()?.toLowerCase() ?? "";
  const apiKey = await resolveApiKeyWithRetry();

  // Always log the outcome (not just failures) — this is the one line
  // that lets us tell, after the fact, whether a "demo mode" report was
  // truly a missing key at request time or something else entirely.
  console.log(
    `[auditParser] file="${data.filename}" ext="${ext}" keyPresent=${Boolean(apiKey)}`,
  );

  // ── No key → canned demo ────────────────────────────────────────────────
  if (!apiKey) {
    console.warn(
      `[auditParser] no_key fallback for "${data.filename}" — AIS_ANTHROPIC_API_KEY unset at request time`,
    );
    return { ...DEMO_RESULT, demoReason: "no_key" };
  }

  // ── Real AI parse ────────────────────────────────────────────────────────
  try {
    const { createAnthropicClient } = await import("@/server/httpLog");
    const client = await createAnthropicClient(apiKey, {
      module: "audit-parser",
      refId: data.filename,
    });

    const isImage = ["png", "jpg", "jpeg", "gif", "webp"].includes(ext);
    const isPdf = ext === "pdf";
    const isSheet = ["xlsx", "xls"].includes(ext);
    const isOutlookMsg = ext === "msg";
    const isWord = ext === "docx";

    type ContentBlock = Parameters<
      typeof client.messages.create
    >[0]["messages"][0]["content"];
    let messageContent: ContentBlock;

    if (isImage) {
      const mediaType = (
        ext === "jpg" || ext === "jpeg" ? "image/jpeg" : `image/${ext}`
      ) as "image/jpeg" | "image/png" | "image/gif" | "image/webp";
      messageContent = [
        {
          type: "image",
          source: {
            type: "base64",
            media_type: mediaType,
            data: data.base64,
          },
        },
        {
          type: "text",
          text: "Extract the fixture schedule from this lighting audit image.",
        },
      ];
    } else if (isPdf) {
      messageContent = [
        {
          type: "document",
          source: {
            type: "base64",
            media_type: "application/pdf",
            data: data.base64,
          },
        } as unknown as { type: "text"; text: string },
        {
          type: "text",
          text: "Extract the fixture schedule from this lighting audit PDF.",
        },
      ];
    } else if (isSheet) {
      let textContent: string;
      try {
        const XLSX = await import("xlsx");
        const buffer = Buffer.from(data.base64, "base64");
        const workbook = XLSX.read(buffer, { type: "buffer" });
        if (workbook.SheetNames.length === 0) {
          throw new Error("Spreadsheet has no sheets.");
        }
        const sheets: string[] = [];
        for (const name of workbook.SheetNames) {
          const ws = workbook.Sheets[name];
          const csv = XLSX.utils.sheet_to_csv(ws);
          sheets.push(`## Sheet: ${name}\n${csv}`);
        }
        textContent = sheets.join("\n\n");
      } catch (xlsxErr) {
        // Do NOT silently ship raw binary bytes decoded as "UTF-8" to the
        // model — that produces garbage input, a near-certain non-JSON
        // reply, and gets mislabeled as "no AI key configured" downstream.
        // Surface a clear, honest reason instead.
        const msg =
          xlsxErr instanceof Error ? xlsxErr.message : String(xlsxErr);
        throw new Error(
          `Could not read the spreadsheet (${msg}). The file may be corrupted, password-protected, or in an unsupported format.`,
        );
      }
      // Cap the input size so very large multi-sheet workbooks don't blow
      // the model's effective context / drive up latency and truncation
      // risk. claude-haiku-4-5 has a 200K-token context window, so this
      // cap (well under ~1 token/4 chars) leaves ample room for the
      // system prompt + output budget even at the largest real workbooks
      // seen so far (12 sheets / ~1,700 rows / ~150K chars). Raised from
      // 120K after a real 12-sheet file was silently losing its last
      // 1-2 sheets to this cap before ever reaching the model.
      const MAX_CHARS = 300_000;
      if (textContent.length > MAX_CHARS) {
        textContent = `${textContent.slice(0, MAX_CHARS)}\n\n[...truncated — file too large to include in full...]`;
      }
      messageContent = [
        {
          type: "text",
          text: `Extract the fixture schedule from this audit spreadsheet:\n\n${textContent}`,
        },
      ];
    } else if (isOutlookMsg) {
      // ── Outlook email ──────────────────────────────────────────────────────
      // A .msg is a binary OLE2 container. Decoding it as UTF-8 (which is what
      // the catch-all branch below does) produced mojibake, an unparseable
      // reply, and a canned demo result presented as if it were extracted from
      // the customer's email. Read the real message instead.
      const { extractMsgText } = await import("@/server/msgText");
      const email = await extractMsgText(Buffer.from(data.base64, "base64"));
      if (!email || !email.text.trim()) {
        throw new Error(
          "Could not read this Outlook email. It may be encrypted or incomplete — try saving it as a PDF and uploading that instead.",
        );
      }
      messageContent = [
        {
          type: "text",
          text:
            `This is a customer email requesting a quote. Work out the scope from what they asked for; ` +
            `ask a clarifying question rather than guessing anything that affects price.\n\n${email.text}` +
            (email.attachments.length
              ? `\n\n(The email has ${email.attachments.length} attachment(s) — ${email.attachments.join(", ")} — which are not included here. If the scope depends on them, ask for them.)`
              : ""),
        },
      ];
    } else if (isWord) {
      // ── Word document ──────────────────────────────────────────────────────
      const { extractDocxText } = await import("@/server/docxText");
      const text = extractDocxText(Buffer.from(data.base64, "base64"));
      if (!text || !text.trim()) {
        throw new Error(
          "Could not read this Word document. It may be scanned images or protected — try saving it as a PDF and uploading that instead.",
        );
      }
      messageContent = [
        {
          type: "text",
          text: `Extract the fixture schedule from this document:\n\n${text}`,
        },
      ];
    } else {
      // CSV / TXT / unknown — decode as UTF-8.
      // Binary formats must be handled in their own branch above; reaching
      // here with one produces mojibake, so refuse rather than send garbage.
      const buffer = Buffer.from(data.base64, "base64");
      const textContent = buffer.toString("utf-8");
      // A NUL byte or a run of replacement characters means this wasn't text.
      const looksBinary =
        textContent.includes("\u0000") ||
        (textContent.match(/\uFFFD/g)?.length ?? 0) > textContent.length / 50;
      if (looksBinary) {
        throw new Error(
          `Could not read "${data.filename}" — it isn't a readable document. Supported: PDF, images, Excel, CSV, plain text, Word (.docx) and Outlook (.msg).`,
        );
      }
      messageContent = [
        {
          type: "text",
          text: `Extract the fixture schedule from this audit file:\n\n${textContent}`,
        },
      ];
    }

    // Answers from a previous pass are appended as their own text block, so
    // they reach the model regardless of whether the document itself was sent
    // as text, an image or a PDF attachment.
    const answers = (data.answers ?? []).filter(
      (a) => a.question.trim() !== "" && a.answer.trim() !== "",
    );
    if (answers.length > 0 && Array.isArray(messageContent)) {
      messageContent = [
        ...messageContent,
        {
          type: "text",
          text: `ANSWERS FROM THE ESTIMATOR (authoritative — these override anything you would otherwise infer, and must not be asked again):\n${answers
            .map((a) => `Q: ${a.question}\nA: ${a.answer}`)
            .join("\n\n")}`,
        },
      ];
    }

    const { loadPrompt } = await import("@/services/ai/promptLoader");
    const prompt = await loadPrompt("audit_parser");

    const callClaude = (content: ContentBlock) =>
      client.messages.create({
        model: prompt.model,
        max_tokens: prompt.maxTokens,
        system: prompt.content,
        messages: [{ role: "user", content }],
      });

    // The AI call can legitimately take 20-30+ seconds on larger, multi-sheet
    // workbooks. A single transient blip (network hiccup, momentary rate
    // limit, upstream timeout) shouldn't immediately dump a user with a
    // perfectly good key into demo mode — retry once before giving up.
    let response: Awaited<ReturnType<typeof client.messages.create>>;
    try {
      response = await callClaude(messageContent);
    } catch (firstErr) {
      console.warn(
        `[auditParser] first AI call attempt failed for "${data.filename}", retrying once:`,
        firstErr instanceof Error ? firstErr.message : String(firstErr),
      );
      response = await callClaude(messageContent);
    }

    // Even on small files, a fixture roster that repeats the same fixture
    // types across many floors/buildings can occasionally push the model
    // to enumerate a separate line per floor instead of aggregating (an
    // instruction the system prompt gives, but the model doesn't always
    // follow deterministically) — ballooning the response past the token
    // limit even though the *input* was tiny. Since this is a stochastic
    // failure (observed ~1 in 7 runs on the exact same small input) rather
    // than a genuine "file too large" case, retry once with an explicit,
    // stricter reminder before giving up — this recovers the overwhelming
    // majority of these cases instead of dropping straight to demo data.
    if (response.stop_reason === "max_tokens") {
      console.warn(
        `[auditParser] first response for "${data.filename}" was cut off at the ${prompt.maxTokens}-token limit (output_tokens=${response.usage.output_tokens}) — retrying once with a stricter consolidation reminder`,
      );
      const stricterContent: ContentBlock = [
        ...(Array.isArray(messageContent) ? messageContent : []),
        {
          type: "text",
          text:
            "IMPORTANT: your previous attempt was cut off for exceeding the output limit. " +
            "You MUST aggregate every fixture by type (ILM code / description) across ALL " +
            "floors, rooms, and buildings/sheets into AT MOST 30 total output lines by " +
            "summing quantities — do NOT write one line per floor or per building for the " +
            "same fixture type. Keep the notes field brief. Return ONLY the JSON object.",
        },
      ];
      response = await callClaude(stricterContent);
    }

    const rawText =
      response.content[0]?.type === "text" ? response.content[0].text : "";

    // If the response is STILL cut off after the stricter retry above, this
    // really is too large/complex for the current limit — flag this
    // specific, actionable cause up front instead of letting it surface
    // only as a generic parse failure, so it's easy to tell apart from a
    // genuinely malformed reply.
    if (response.stop_reason === "max_tokens") {
      console.error(
        `[auditParser] response for "${data.filename}" was cut off at the ${prompt.maxTokens}-token output limit even after a stricter retry (output_tokens=${response.usage.output_tokens}) — file likely too large/complex for the current limit`,
      );
      throw new Error(
        "The AI's response was cut off because this file is unusually large or complex. Try again, or split the workbook into smaller sheets/files.",
      );
    }

    type ParsedAudit = {
      customer: string | null;
      address: string | null;
      city: string | null;
      state: string | null;
      buildingType: string | null;
      utilityCompany: string | null;
      scope: string | null;
      suggestedModel: "turnkey" | "labor" | null;
      fixtures: AuditFixture[];
      equipmentLines?: AuditEquipmentLine[];
      documentType?: string | null;
      isQuoteSource?: boolean;
      notes: string | null;
      questions?: unknown;
    };

    // Robust JSON extraction: Claude usually returns a clean fenced/bare
    // object, but occasionally adds preamble/trailing commentary or
    // double-fences. A single greedy regex strip fails on any of those
    // (this bit the sibling lumenProposer parser too — see
    // extractJsonObjects there). Try a fast path first, then fall back to
    // scanning for every balanced top-level {...} block and picking the
    // first one that actually looks like our expected shape.
    let parsed: ParsedAudit | null = null;
    const fastStripped = rawText
      .replace(/^```(?:json)?\n?/m, "")
      .replace(/\n?```$/m, "")
      .trim();
    try {
      parsed = JSON.parse(fastStripped) as ParsedAudit;
    } catch {
      const { extractJsonObjects } = await import(
        "@/services/ai/lumenProposer"
      );
      const candidates = extractJsonObjects(rawText);
      for (const candidate of candidates) {
        try {
          const obj = JSON.parse(candidate) as Partial<ParsedAudit>;
          // Accept the object as our result if it looks like our expected
          // shape in EITHER dimension — a file with no fixtures but real
          // equipment/scope lines (or one explicitly flagged as not a
          // quote source) is still a valid, useful result, not a failure.
          if (
            Array.isArray(obj.fixtures) ||
            Array.isArray(obj.equipmentLines) ||
            typeof obj.isQuoteSource === "boolean"
          ) {
            parsed = obj as ParsedAudit;
            break;
          }
        } catch {
          // not valid JSON — try the next candidate
        }
      }
    }

    if (!parsed) {
      throw new Error(
        "The AI response could not be parsed as valid JSON (it may have included extra commentary or been cut off).",
      );
    }

    const fixtureCount = (parsed.fixtures ?? []).reduce(
      (sum, f) => sum + (f.qty ?? 0),
      0,
    );

    const equipmentLines: AuditEquipmentLine[] = (
      parsed.equipmentLines ?? []
    ).map((e) => ({
      description: String(e.description || "Equipment / Other Cost").slice(
        0,
        500,
      ),
      qty:
        Number.isFinite(Number(e.qty)) && Number(e.qty) > 0
          ? Math.round(Number(e.qty))
          : 1,
      unitPrice: Number.isFinite(Number(e.unitPrice))
        ? Math.round(Number(e.unitPrice) * 100) / 100
        : 0,
      breakdown:
        Array.isArray(e.breakdown) && e.breakdown.length > 0
          ? e.breakdown
              .map((b) => ({
                label: String(b.label || "Item").slice(0, 100),
                amount: Number.isFinite(Number(b.amount))
                  ? Math.round(Number(b.amount) * 100) / 100
                  : 0,
              }))
              .filter((b) => b.amount !== 0 || b.label)
          : null,
    }));

    return {
      customer: parsed.customer ?? null,
      address: parsed.address ?? null,
      city: parsed.city ?? null,
      state: parsed.state ?? null,
      buildingType: parsed.buildingType ?? null,
      utilityCompany: parsed.utilityCompany ?? null,
      scope: parsed.scope ?? null,
      suggestedModel: parsed.suggestedModel ?? null,
      fixtureCount,
      // `laborMinutesPerFixture` is newer than this parser, and a model can
      // omit an optional field, so normalise it rather than letting
      // `undefined` reach a caller that expects `number | null`.
      fixtures: (parsed.fixtures ?? []).map((f) => ({
        ...f,
        laborMinutesPerFixture:
          typeof f.laborMinutesPerFixture === "number" &&
          Number.isFinite(f.laborMinutesPerFixture) &&
          f.laborMinutesPerFixture > 0
            ? Math.round(f.laborMinutesPerFixture)
            : null,
      })),
      equipmentLines,
      documentType: parsed.documentType ?? null,
      isQuoteSource: parsed.isQuoteSource ?? true,
      notes: parsed.notes ?? null,
      // A model can omit, over-produce or mistype this, and a question is shown
      // verbatim to a user — so cap, trim and drop anything that isn't a real
      // string rather than trusting the shape.
      questions: Array.isArray(parsed.questions)
        ? parsed.questions
            .filter(
              (q): q is string => typeof q === "string" && q.trim() !== "",
            )
            .map((q) => q.trim().slice(0, 300))
            .slice(0, 4)
        : [],
      isDemo: false,
      demoReason: null,
    };
  } catch (err) {
    // Any failure → canned demo, never throw
    const msg = err instanceof Error ? err.message : String(err);
    console.error("[auditParser] AI parse failed:", msg);
    return {
      ...DEMO_RESULT,
      demoReason: "parse_error",
      notes: `AI parsing failed (${msg}). Showing sample data instead — you can go back and try again, or edit the fields manually.`,
    };
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Server function wrapper — thin binding for client callers via TanStack Start
// ─────────────────────────────────────────────────────────────────────────────

export const parseAuditFile = createServerFn({ method: "POST" })
  .inputValidator((input: ParseAuditInput) => input)
  .handler(async ({ data }): Promise<AuditResult> => {
    const { requireViewer } = await import("@/server/viewer");
    await requireViewer("read a document into a quote");
    return parseAuditFileCore(data);
  });
