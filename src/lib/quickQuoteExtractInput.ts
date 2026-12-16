/**
 * src/lib/quickQuoteExtractInput.ts
 *
 * Quick Quote extraction input validation + normalization, shared by the
 * browser-facing server function and the server-only extraction core so
 * internal calls get exactly the same checks. Pure; safe in any bundle.
 */

import type { QuickQuoteIntake } from "@/lib/quickQuote";

export type ExtractInput = {
  request: string;
  clarifications: string[];
  /** The user's own earlier Lumen statements (lower priority than the request). */
  context?: string[];
  current: QuickQuoteIntake | null;
};

export type NormalizedExtractInput = {
  request: string;
  clarifications: string[];
  context: string[];
  current: QuickQuoteIntake | null;
};

export function normalizeExtractInput(
  input: ExtractInput,
): NormalizedExtractInput {
  const request = String(input?.request ?? "").trim();
  // A draft started from an uploaded photo/scan may have no typed request;
  // a clarification on it is still worth reading.
  const hasClarification =
    Array.isArray(input?.clarifications) &&
    input.clarifications.some((c) => String(c).trim());
  if (!request && !(hasClarification && input?.current))
    throw new Error("Describe the job first.");
  if (request.length > 8000) throw new Error("The request is too long.");
  const clarifications = (
    Array.isArray(input.clarifications) ? input.clarifications : []
  )
    .map((c) => String(c).trim().slice(0, 2000))
    .filter(Boolean)
    .slice(-20);
  const context = (Array.isArray(input.context) ? input.context : [])
    .map((c) => String(c).trim().slice(0, 2000))
    .filter(Boolean)
    .slice(-6);
  return { request, clarifications, context, current: input.current ?? null };
}
