/**
 * src/server/quickQuoteAttachments.ts
 *
 * Server-only: where a Quick Quote photo/scan is stored, and who may read it.
 *
 * Quick Quote drafts are private to their owner, so their attachments are
 * too. Every key is written under a folder derived from the owner key
 * (`uploads/quick-quote/<hash>/…`), which makes ownership structural: a key
 * outside the caller's own folder is refused before storage is touched, even
 * before the draft that references it has been saved. The owner key is
 * hashed so the folder name is not an email address.
 */

import { createHash } from "node:crypto";

export function quickQuoteFolder(ownerKey: string): string {
  const digest = createHash("sha256")
    .update(ownerKey)
    .digest("hex")
    .slice(0, 24);
  return `uploads/quick-quote/${digest}/`;
}

export function ownsQuickQuoteKey(
  ownerKey: string,
  key: unknown,
): key is string {
  return (
    typeof key === "string" &&
    !key.includes("..") &&
    key.startsWith(quickQuoteFolder(ownerKey)) &&
    key.length > quickQuoteFolder(ownerKey).length
  );
}

export function quickQuoteKey(ownerKey: string, filename: string): string {
  const safe = filename.replace(/[^\w.\- ]+/g, "_").slice(-120) || "upload";
  return `${quickQuoteFolder(ownerKey)}${Date.now()}-${safe}`;
}
