/**
 * Complete-package accounting (pure). Every source file and every physical
 * page (original 1-based numbering) gets exactly one disposition, so later
 * pages or files can never disappear silently.
 */
import type { PackageFile, PageRecord, SheetIssue } from "../lighting/types";

export type PageDisposition =
  | "processed"
  | "pending"
  | "failed"
  | "duplicate"
  | "superseded"
  | "unresolved"
  | "excluded"
  | "unsupported";

export type FileCoverage = {
  name: string;
  sha256: string | null;
  kind: string | null;
  pageCount: number | null;
  /** File-level disposition when pages are not individually tracked. */
  fileStatus: PageDisposition | null;
  fileReason: string | null;
  pages: { page: number; status: PageDisposition; reason: string }[];
};

export type PackageCoverage = {
  files: FileCoverage[];
  totals: Record<PageDisposition, number>;
  totalPages: number;
  /** True only when nothing is pending/failed/unresolved. */
  complete: boolean;
  problems: string[];
};

const EMPTY: Record<PageDisposition, number> = {
  processed: 0,
  pending: 0,
  failed: 0,
  duplicate: 0,
  superseded: 0,
  unresolved: 0,
  excluded: 0,
  unsupported: 0,
};

export function packageCoverage(
  files: PackageFile[],
  pages: PageRecord[],
  sheets: SheetIssue[],
): PackageCoverage {
  const byPage = new Map(pages.map((p) => [`${p.fileSha}:${p.page}`, p]));
  const issueOf = new Map(sheets.map((s) => [`${s.fileSha}:${s.page}`, s]));
  const out: FileCoverage[] = [];
  for (const f of files) {
    const fc: FileCoverage = {
      name: f.path ?? f.name,
      sha256: f.sha256,
      kind: f.kind,
      pageCount: f.pageCount,
      fileStatus: null,
      fileReason: null,
      pages: [],
    };
    out.push(fc);
    for (const d of f.duplicates)
      out.push({
        name: d,
        sha256: f.sha256,
        kind: f.kind,
        pageCount: f.pageCount,
        fileStatus: "duplicate",
        fileReason: `identical content (SHA-256) to ${f.path ?? f.name}; read once`,
        pages: [],
      });
    if (f.kind === null) {
      fc.fileStatus = "pending";
      fc.fileReason = "not yet classified";
      continue;
    }
    if (f.kind === "admin" || f.kind === "unsupported") {
      const status: PageDisposition =
        f.kind === "admin" ? "excluded" : "unsupported";
      const reason =
        f.reason ??
        (f.kind === "admin" ? "administrative document" : "unsupported file");
      if (f.pageCount === null) {
        fc.fileStatus = status;
        fc.fileReason = reason;
      } else
        for (let p = 1; p <= f.pageCount; p++)
          fc.pages.push({
            page: p,
            status,
            reason:
              p === 1 && f.kind === "admin"
                ? `${reason}; page 1 read for project facts`
                : reason,
          });
      continue;
    }
    if (f.pageCount === null) {
      fc.fileStatus =
        f.kind === "specs" || f.kind === "drawings" || f.kind === "addendum"
          ? "failed"
          : "excluded";
      fc.fileReason = f.reason ?? "page count unknown (could not be opened)";
      continue;
    }
    for (let p = 1; p <= f.pageCount; p++) {
      if (p > f.pagesDone) {
        fc.pages.push({ page: p, status: "pending", reason: "not read yet" });
        continue;
      }
      if (f.kind === "specs") {
        const rec = byPage.get(`${f.sha256}:${p}`);
        fc.pages.push({
          page: p,
          status: "processed",
          reason: rec?.title
            ? `section heading: ${rec.title}`
            : "scanned for specification sections",
        });
        continue;
      }
      const rec = byPage.get(`${f.sha256}:${p}`);
      if (!rec) {
        fc.pages.push({
          page: p,
          status: "failed",
          reason: "page marked read but no page record was stored",
        });
        continue;
      }
      if (rec.drawingList) {
        fc.pages.push({
          page: p,
          status: "processed",
          reason: "addendum drawing list (not a sheet)",
        });
        continue;
      }
      if (!rec.sheet) {
        fc.pages.push(
          rec.visionError
            ? {
                page: p,
                status: "failed",
                reason: `no sheet number; picture reader: ${rec.visionError}`,
              }
            : !rec.hasText
              ? {
                  page: p,
                  status: "pending",
                  reason: "no text layer; awaiting picture reading",
                }
              : {
                  page: p,
                  status: "processed",
                  reason: "no sheet number (cover / index / narrative)",
                },
        );
        continue;
      }
      const s = issueOf.get(`${f.sha256}:${p}`);
      const label = `${rec.building ? `${rec.building}-` : ""}${rec.sheet}`;
      if (!s)
        fc.pages.push({
          page: p,
          status: "processed",
          reason: `${label} (${rec.kind})`,
        });
      else if (s.status === "superseded")
        fc.pages.push({
          page: p,
          status: "superseded",
          reason: `${label}: ${s.revisionReason ?? "replaced by a later issue"}`,
        });
      else if (s.status === "unresolved")
        fc.pages.push({
          page: p,
          status: "unresolved",
          reason: `${label}: ${s.revisionReason ?? "duplicate issue awaiting choice"}`,
        });
      else
        fc.pages.push({
          page: p,
          status: "processed",
          reason: `${label} (${rec.kind})`,
        });
    }
  }
  const totals = { ...EMPTY };
  let totalPages = 0;
  const problems: string[] = [];
  for (const fc of out) {
    if (fc.fileStatus) {
      totals[fc.fileStatus] += Math.max(1, fc.pageCount ?? 1);
      totalPages += Math.max(1, fc.pageCount ?? 1);
      if (fc.fileStatus === "pending" || fc.fileStatus === "failed")
        problems.push(`${fc.name}: ${fc.fileReason}`);
      continue;
    }
    const seen = new Set<number>();
    for (const p of fc.pages) {
      if (seen.has(p.page))
        problems.push(`${fc.name} p.${p.page} accounted twice`);
      seen.add(p.page);
      totals[p.status]++;
      totalPages++;
    }
    const bad = fc.pages.filter(
      (p) =>
        p.status === "pending" ||
        p.status === "failed" ||
        p.status === "unresolved",
    );
    if (bad.length)
      problems.push(
        `${fc.name}: ${bad.length} page(s) ${[...new Set(bad.map((b) => b.status))].join("/")}`,
      );
  }
  return {
    files: out,
    totals,
    totalPages,
    complete:
      totals.pending === 0 && totals.failed === 0 && totals.unresolved === 0,
    problems,
  };
}

/**
 * Bounded batches over an arbitrary list of ORIGINAL page numbers (e.g. a
 * 204–239 subset) with the subset-position → source-page map. Every page
 * appears exactly once; order is preserved.
 */
export function batchesOf(
  pages: number[],
  maxPages: number,
): { pages: number[]; map: Record<number, number> }[] {
  if (maxPages < 1) throw new Error("maxPages must be ≥ 1");
  if (new Set(pages).size !== pages.length)
    throw new Error("Duplicate page numbers in the request");
  const out: { pages: number[]; map: Record<number, number> }[] = [];
  for (let i = 0; i < pages.length; i += maxPages) {
    const chunk = pages.slice(i, i + maxPages);
    out.push({
      pages: chunk,
      map: Object.fromEntries(chunk.map((p, j) => [j + 1, p])),
    });
  }
  return out;
}
