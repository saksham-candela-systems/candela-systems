/**
 * src/lib/sheetConflict.ts
 *
 * Recognising "somebody changed this while your form was open" on the client.
 *
 * A server function's thrown error reaches the browser as a plain `Error`
 * carrying only its message — the class, and any property hung off it, do not
 * survive serialisation. So a stale save has to be identifiable from the
 * message itself, and this module owns both halves of that: the marker the
 * server puts on, and the check the client does.
 *
 * The marker is stripped before anything is shown, so the estimator reads
 * "Changed on the quote by Sam at 14:12 since you opened this form." and never
 * sees the plumbing.
 *
 * Pure and dependency-free, so both sides can import it.
 */

/** Machine-readable prefix on a stale-save error. Never shown to anybody. */
export const SHEET_CHANGED_MARKER = "[SHEET_CHANGED]";

/** Wraps a message so the client can recognise it after serialisation. */
export function markSheetChanged(message: string): string {
  return `${SHEET_CHANGED_MARKER} ${message}`;
}

/** True when a caught error is a refused stale save. */
export function isSheetConflict(err: unknown): boolean {
  if (!err) return false;
  if (
    typeof err === "object" &&
    (err as { code?: unknown }).code === "SHEET_CHANGED"
  ) {
    return true;
  }
  const message =
    err instanceof Error
      ? err.message
      : typeof err === "string"
        ? err
        : typeof (err as { message?: unknown }).message === "string"
          ? ((err as { message: string }).message ?? "")
          : "";
  return message.includes(SHEET_CHANGED_MARKER);
}

/** The message to show, with the marker removed. */
export function sheetConflictMessage(err: unknown): string {
  const raw =
    err instanceof Error
      ? err.message
      : typeof err === "string"
        ? err
        : typeof (err as { message?: unknown })?.message === "string"
          ? ((err as { message: string }).message ?? "")
          : "";
  const cleaned = raw.replace(SHEET_CHANGED_MARKER, "").trim();
  return cleaned || "This project changed since you opened this form.";
}
