/**
 * src/services/ai/quickQuoteExtract.ts
 *
 * Quick Quote step 1, browser-facing: a thin POST server function over the
 * server-only `extractQuickQuoteCore` (src/server/quickQuoteExtractCore.ts),
 * which holds the single implementation (viewer check, AI call, grounding).
 *
 * Server code must call `extractQuickQuoteCore` directly, never this
 * wrapper: invoking a createServerFn from inside another server function
 * goes through the build's server-function registry, and a function reached
 * that way is not registered ("Server function info not found for …").
 */

import { createServerFn } from "@tanstack/react-start";
import {
  type ExtractInput,
  normalizeExtractInput,
} from "@/lib/quickQuoteExtractInput";
import type { ExtractResult } from "@/server/quickQuoteExtractCore";

export type { ExtractInput, ExtractResult };

export const extractQuickQuote = createServerFn({ method: "POST" })
  .inputValidator((input: ExtractInput) => normalizeExtractInput(input))
  .handler(async ({ data }): Promise<ExtractResult> => {
    const { requireViewer } = await import("@/server/viewer");
    await requireViewer("use Quick Quote");
    const { extractQuickQuoteCore } = await import(
      "@/server/quickQuoteExtractCore"
    );
    // The core re-validates (idempotent) so internal callers can't skip it.
    return extractQuickQuoteCore(data);
  });
