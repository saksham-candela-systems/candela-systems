/**
 * Deterministic validation of drawing issue (revision) evidence, shared by
 * the general takeoff and the lighting/package takeoff.
 *
 * A date can supersede another issue only when it is read from an issue /
 * revision-block line that (a) is a real calendar date, (b) carries an issue
 * label (BID, ADDENDUM, REVISION, ISSUED FOR…), and (c) is not a licence,
 * seal, expiry, plot or print line. Sequence numbers ("REV 2", "ADDENDUM #3")
 * must agree with date order; a contradiction leaves the evidence unusable.
 * A model-reported date that cannot be found in the raw block is unverified.
 * File order, upload order, filename numbers and lexical label order are
 * never evidence.
 */

export type IssueEntry = {
  /** ISO yyyy-mm-dd, validated as a real calendar date. */
  date: string;
  label: string;
  /** Printed sequence (REV n / ADDENDUM #n / ISSUE n), when printed. */
  seq: number | null;
  raw: string;
};

export type IssueEvidence =
  | {
      status: "valid";
      latest: IssueEntry;
      entries: IssueEntry[];
      rejected: { line: string; why: string }[];
    }
  | {
      status: "none" | "conflict" | "unverified";
      why: string;
      entries: IssueEntry[];
      rejected: { line: string; why: string }[];
    };

const EXCLUDED_LINE =
  /LICEN[SC]E|\bEXP(?:IRES|IRATION|\.)?\b|EXPIR|\bSEAL\b|PLOT(?:TED)?\b|PRINT(?:ED)?\b|\bSAVED\b|\bSTAMP/i;
const ISSUE_LABEL =
  /\bBID\b|ADDEND|\bISSUE|SUBMISSION|REVISION|\bREV\b|PERMIT|CONSTRUCTION|PROGRESS|\bSED\b|S\.E\.D|\bCD\b|\bDD\b|BULLETIN|\bASI\b/;
const DATE_RE =
  /\b(\d{1,2})[-/.](\d{1,2})[-/.]((?:19|20)?\d{2})\b|\b((?:19|20)\d{2})-(\d{1,2})-(\d{1,2})\b/;

/** Month-first (US) or ISO; null when not a real calendar date. */
export function validCalendarDate(raw: string): string | null {
  const m = DATE_RE.exec(raw);
  if (!m) return null;
  let y: number;
  let mo: number;
  let d: number;
  if (m[4]) {
    y = Number(m[4]);
    mo = Number(m[5]);
    d = Number(m[6]);
  } else {
    mo = Number(m[1]);
    d = Number(m[2]);
    y = Number(m[3]);
    if (y < 100) y += 2000;
  }
  if (y < 1990 || y > 2100 || mo < 1 || mo > 12 || d < 1) return null;
  const dim = new Date(Date.UTC(y, mo, 0)).getUTCDate();
  if (d > dim) return null;
  return `${y}-${String(mo).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}

function seqOf(label: string): number | null {
  const m =
    /\b(?:REV(?:ISION)?|ADD(?:ENDUM|\.)?|ISSUE|BULLETIN|ASI)\s*(?:NO\.?|#)?\s*(\d{1,3})\b/i.exec(
      label,
    );
  return m ? Number(m[1]) : null;
}

/** Parses issue-block text, line by line. */
export function parseIssueBlock(text: string | null | undefined): {
  entries: IssueEntry[];
  rejected: { line: string; why: string }[];
} {
  const entries: IssueEntry[] = [];
  const rejected: { line: string; why: string }[] = [];
  for (const raw of (text ?? "").split(/\r?\n+/)) {
    const line = raw.replace(/\s+/g, " ").trim();
    if (!line) continue;
    const hasDate = DATE_RE.test(line);
    if (!hasDate) continue;
    if (EXCLUDED_LINE.test(line)) {
      rejected.push({ line, why: "licence/seal/expiry/plot/print line" });
      continue;
    }
    const date = validCalendarDate(line);
    if (!date) {
      rejected.push({ line, why: "not a valid calendar date" });
      continue;
    }
    const label = line
      .replace(DATE_RE, " ")
      .replace(/\s+/g, " ")
      .trim()
      .toUpperCase();
    if (!ISSUE_LABEL.test(label)) {
      rejected.push({ line, why: "date has no issue/revision label" });
      continue;
    }
    entries.push({ date, label, seq: seqOf(label), raw: line });
  }
  return { entries, rejected };
}

function orderConflict(entries: IssueEntry[]): string | null {
  const seqd = entries.filter((e) => e.seq !== null);
  for (const a of seqd)
    for (const b of seqd)
      if ((a.seq ?? 0) > (b.seq ?? 0) && a.date < b.date)
        return `sequence ${a.seq} (${a.date}) is dated before sequence ${b.seq} (${b.date})`;
  return null;
}

/**
 * Validates a page's issue evidence. `reportedDate` (from a model) must be
 * found among the parsed entries, otherwise the evidence is unverified.
 */
export function validateIssueEvidence(input: {
  blockText: string | null | undefined;
  reportedDate?: string | null;
}): IssueEvidence {
  const { entries, rejected } = parseIssueBlock(input.blockText);
  const reported = input.reportedDate
    ? validCalendarDate(input.reportedDate)
    : null;
  if (!entries.length) {
    return {
      status: input.reportedDate ? "unverified" : "none",
      why: input.reportedDate
        ? `reported date "${input.reportedDate}" has no supporting issue-block line`
        : "no issue-block entry read",
      entries,
      rejected,
    };
  }
  const conflict = orderConflict(entries);
  if (conflict) return { status: "conflict", why: conflict, entries, rejected };
  const sorted = [...entries].sort(
    (a, b) =>
      a.date.localeCompare(b.date) ||
      (a.seq !== null && b.seq !== null ? a.seq - b.seq : 0),
  );
  const latest = sorted[sorted.length - 1];
  if (input.reportedDate && (!reported || reported !== latest.date))
    return {
      status: "unverified",
      why: `reported date "${input.reportedDate}" does not match the latest issue-block entry (${latest.date})`,
      entries,
      rejected,
    };
  return { status: "valid", latest, entries, rejected };
}

/**
 * >0 when `a` is a later issue than `b`, <0 when earlier, 0 when tied,
 * null when either side is not valid or date and sequence contradict.
 */
export function compareIssueEvidence(
  a: IssueEvidence,
  b: IssueEvidence,
): number | null {
  if (a.status !== "valid" || b.status !== "valid") return null;
  const da = a.latest.date.localeCompare(b.latest.date);
  const sa = a.latest.seq;
  const sb = b.latest.seq;
  const ds = sa !== null && sb !== null ? sa - sb : 0;
  if (da !== 0 && ds !== 0 && Math.sign(da) !== Math.sign(ds)) return null;
  return da !== 0 ? da : ds;
}

export function issueEvidenceText(e: IssueEvidence): string {
  return e.status === "valid"
    ? `issue block "${e.latest.raw}"`
    : `issue evidence ${e.status}: ${e.why}`;
}

// ─── building from the drawing's own number cell ─────────────────────────

const NOT_BUILDING =
  /^(SHEET|SIZE|DRAWING|DWG|NO|NUMBER|SCALE|DATE|DRAWN|BY|FILE|AS|NOTED|NTS|KEY|PLAN|TITLE|ISSUED|TO|BID|REV|FOR|AND|THE|OF|NEW|WORK|EX|OR|SEE|LEVEL|FLOOR|ROOF|PAGE)$/;

/**
 * Building code printed with the sheet number in the drawing-number cell
 * ("AMS E-101", "CRES | E101"). Exactly one candidate token is required;
 * none or several (a shared title naming every building) = unknown.
 */
export function buildingFromDrawingNumber(field: string | null | undefined): {
  building: string | null;
  evidence: string;
} {
  const f = (field ?? "").toUpperCase();
  if (!f.trim()) return { building: null, evidence: "no drawing-number text" };
  const code =
    /\b[A-Z]{1,3}-?(?:SEC|SV|TEL)-?\d{1,3}\b|\b[A-Z]{1,3}[-.\s]?\d{1,4}(?:\.\d{1,2})?[A-Z]?\b/.exec(
      f,
    );
  if (!code)
    return { building: null, evidence: "no sheet number in drawing field" };
  const rest = (
    f.slice(0, code.index) +
    " " +
    f.slice(code.index + code[0].length)
  )
    .split(/[^A-Z]+/)
    .filter((t) => /^[A-Z]{2,6}$/.test(t) && !NOT_BUILDING.test(t));
  const uniq = [...new Set(rest)];
  if (uniq.length === 1)
    return {
      building: uniq[0],
      evidence: `drawing-number cell "${field?.trim()}"`,
    };
  return {
    building: null,
    evidence: uniq.length
      ? `drawing-number cell names several codes (${uniq.join(", ")})`
      : "drawing-number cell names no building",
  };
}
