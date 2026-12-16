/**
 * src/server/researchOwner.ts
 *
 * Server-only: whose research conversations these are.
 *
 * The signed-in person's workspace email when the platform names them.
 * When it can't (the platform API briefly unreachable), a hash of their own
 * session token — never a shared "unknown" bucket, which would show one
 * person's research to another. The token is hashed so the stored key is not
 * a usable credential.
 */

import { createHash } from "node:crypto";
import { readPlatformToken, requireViewer } from "@/server/viewer";

export async function requireResearchOwner(action: string): Promise<{
  ownerKey: string;
  ownerName: string | null;
}> {
  const viewer = await requireViewer(action);
  if (viewer.email) return { ownerKey: viewer.email, ownerName: viewer.name };
  const token = readPlatformToken() ?? "";
  const digest = createHash("sha256").update(token).digest("hex").slice(0, 40);
  return { ownerKey: `session:${digest}`, ownerName: viewer.name };
}
