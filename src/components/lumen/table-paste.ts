/**
 * Shared paste handling for Lumen text boxes: a table pasted from a
 * spreadsheet or web page (HTML), or as tab-separated / CSV text, is
 * inserted as a Markdown table so its rows and columns survive the chat,
 * the confirmation dialog and draft creation. Anything else pastes normally.
 */
import type { ClipboardEvent } from "react";
import { tableFromClipboard } from "@/lib/fixtureTable";

export function pasteTablePreservingStructure(
  e: ClipboardEvent<HTMLTextAreaElement>,
  setValue: (next: string) => void,
): void {
  const md = tableFromClipboard({
    html: e.clipboardData?.getData("text/html") ?? null,
    text: e.clipboardData?.getData("text/plain") ?? null,
  });
  if (!md) return;
  e.preventDefault();
  const el = e.currentTarget;
  const value = el.value;
  const start = el.selectionStart ?? value.length;
  const end = el.selectionEnd ?? value.length;
  const before = value.slice(0, start);
  const after = value.slice(end);
  const pre = before && !before.endsWith("\n") ? "\n" : "";
  const post = after && !after.startsWith("\n") ? "\n" : "";
  setValue(`${before}${pre}${md}${post}${after}`);
}
