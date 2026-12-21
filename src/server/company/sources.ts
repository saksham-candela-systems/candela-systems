/**
 * Server-only: the exact source bytes of the three historical company files,
 * with SHA-256 verification against the pinned hashes.
 */
import { createHash } from "node:crypto";
import {
  DEFAULTS_SHA256,
  LEARNINGS_SHA256,
  SUPPLIERS_SHA256,
} from "@/lib/company/learnings";

export type SourceKind = "learnings" | "suppliers" | "defaults";

export const sha256 = (text: string) =>
  createHash("sha256").update(Buffer.from(text, "utf8")).digest("hex");

const EXPECTED: Record<SourceKind, string> = {
  learnings: LEARNINGS_SHA256,
  suppliers: SUPPLIERS_SHA256,
  defaults: DEFAULTS_SHA256,
};

export async function loadSource(kind: SourceKind) {
  const raw =
    kind === "learnings"
      ? (await import("@/lib/company/data/learnings.json?raw")).default
      : kind === "suppliers"
        ? (await import("@/lib/company/data/suppliers.json?raw")).default
        : (await import("@/lib/company/data/defaults.json?raw")).default;
  const sha = sha256(raw);
  if (sha !== EXPECTED[kind])
    throw new Error(
      `${kind}.json does not match its verified SHA-256 (${sha}); import refused.`,
    );
  return {
    kind,
    sourceName: `src/lib/company/data/${kind}.json`,
    raw,
    sha,
    byteLength: Buffer.byteLength(raw, "utf8"),
  };
}
