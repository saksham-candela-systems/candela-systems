/**
 * Package intake: expand zips (recursively), de-duplicate by SHA-256 and
 * classify each document. Pure — runs in the browser before upload and in
 * tests; the server re-checks the hash of what it receives.
 */
import { unzipSync } from "fflate";
import type { PackageFileKind } from "./types";

export type RawEntry = { path: string; bytes: Uint8Array };

const MAX_DEPTH = 4;
const MAX_ENTRIES = 2000;

function isZip(path: string, bytes: Uint8Array): boolean {
  return (
    /\.zip$/i.test(path) ||
    (bytes.length > 4 &&
      bytes[0] === 0x50 &&
      bytes[1] === 0x4b &&
      bytes[2] === 0x03 &&
      bytes[3] === 0x04 &&
      !/\.(docx|xlsx|pptx|odt|ods)$/i.test(path))
  );
}

/** Expands every zip (and zips inside zips) into plain file entries. */
export function expandEntries(
  entries: RawEntry[],
  depth = 0,
  log: string[] = [],
): RawEntry[] {
  const out: RawEntry[] = [];
  for (const e of entries) {
    if (isZip(e.path, e.bytes) && depth < MAX_DEPTH) {
      let inner: Record<string, Uint8Array>;
      try {
        inner = unzipSync(e.bytes);
      } catch {
        log.push(`Could not open zip "${e.path}" — skipped.`);
        continue;
      }
      const children = Object.entries(inner)
        .filter(
          ([p, b]) =>
            !p.endsWith("/") &&
            b.length > 0 &&
            !p.startsWith("__MACOSX/") &&
            !/(^|\/)\.DS_Store$/.test(p),
        )
        .map(([p, b]) => ({ path: `${e.path}/${p}`, bytes: b }));
      log.push(`Unzipped "${e.path}" (${children.length} files).`);
      out.push(...expandEntries(children, depth + 1, log));
    } else {
      out.push(e);
    }
    if (out.length > MAX_ENTRIES)
      throw new Error(`The package has more than ${MAX_ENTRIES} files.`);
  }
  return out;
}

export type HashedEntry = RawEntry & { sha256: string };

/**
 * Keeps the first copy of each distinct file; later byte-identical copies are
 * attached to it as `duplicates`. Loose files win over zip copies so the
 * names the user sees are the plain ones.
 */
export function dedupeBySha<T extends HashedEntry>(
  entries: T[],
): { unique: (T & { duplicates: string[] })[]; dropped: number } {
  const sorted = [...entries].sort(
    (a, b) =>
      a.path.split("/").length - b.path.split("/").length ||
      a.path.localeCompare(b.path),
  );
  const bySha = new Map<string, T & { duplicates: string[] }>();
  let dropped = 0;
  for (const e of sorted) {
    const prev = bySha.get(e.sha256);
    if (prev) {
      prev.duplicates.push(e.path);
      dropped++;
    } else bySha.set(e.sha256, { ...e, duplicates: [] });
  }
  return { unique: [...bySha.values()], dropped };
}

export function baseName(path: string): string {
  return path.split("/").pop() ?? path;
}

export function addendumNumber(text: string): number | null {
  const m =
    /addend(?:um|a)\s*(?:no\.?|number|#)?\s*[-_ ]?\s*0*(\d{1,3})\b/i.exec(text);
  return m ? Number(m[1]) : null;
}

/**
 * Classifies a document from its name and (for PDFs) the text of its first
 * page. `sheetLike` is true when the first page carries a drawing sheet
 * number in a title block.
 */
export function classifyFile(input: {
  name: string;
  firstPageText: string | null;
  sheetLike?: boolean;
  pageCount?: number | null;
}): { kind: PackageFileKind; reason: string; addendumNo: number | null } {
  const name = input.name;
  const lower = name.toLowerCase();
  const text = (input.firstPageText ?? "").slice(0, 6000);
  const both = `${name}\n${text}`;
  const ext = lower.split(".").pop() ?? "";

  if (ext !== "pdf") {
    const admin = /bond|advert|letter|bid form|proposal|instruction/i.test(
      name,
    );
    return {
      kind:
        admin || ["doc", "docx", "rtf", "txt"].includes(ext)
          ? "admin"
          : "unsupported",
      reason: admin
        ? "Administrative document (name)."
        : `.${ext} files are not drawings or specifications.`,
      addendumNo: null,
    };
  }

  const addNo = addendumNumber(name) ?? addendumNumber(text.slice(0, 800));
  if (
    /addend/i.test(name) ||
    (addNo !== null && /addend/i.test(text.slice(0, 800)))
  )
    return {
      kind: "addendum",
      reason:
        addNo !== null ? `Addendum ${addNo}.` : "Addendum (number not found).",
      addendumNo: addNo,
    };

  if (
    /advertisement|invitation to bid|bid bond|performance bond|payment bond|cover letter|notice to bidders/i.test(
      both.slice(0, 1500),
    ) &&
    !input.sheetLike
  )
    return {
      kind: "admin",
      reason: "Administrative document (bond, advertisement or letter).",
      addendumNo: null,
    };

  if (
    /project manual|specifications?\b|table of contents.*division|division\s+0?\d\b/i.test(
      both,
    ) &&
    !input.sheetLike
  )
    return {
      kind: "specs",
      reason: "Project manual / specifications.",
      addendumNo: null,
    };

  if (
    input.sheetLike ||
    /bid set|drawings|vol\.?\s*\d+\s*of\s*\d+|sheet index|drawing index/i.test(
      both,
    )
  )
    return {
      kind: "drawings",
      reason: input.sheetLike
        ? "Drawing set (title block sheet numbers)."
        : "Drawing set (name / cover text).",
      addendumNo: null,
    };

  return {
    kind: "admin",
    reason: "No drawing sheets or specification sections found.",
    addendumNo: null,
  };
}
