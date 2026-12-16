/**
 * Sheet identity = building + sheet code, read from the sheet's own DRAWING
 * NO. field (and title), never from a reference to another sheet in a note
 * and never from the shared project-title block. Revision choice only
 * compares pages with the same identity and needs real issue evidence.
 */

export type Building = { code: string; names: RegExp };

export type SheetIdentity = {
  building: string | null;
  code: string;
  /** "AMS-E101" — the only key used for grouping and revision choice. */
  key: string;
  discipline: string;
  evidence: string;
};

/** "E-101", "E101", "e 101." → "E101"; "E-SEC-1" → "E-SEC-1". */
export function normalizeSheetCode(raw: string): string {
  const s = raw
    .toUpperCase()
    .replace(/[\s.]+$/g, "")
    .replace(/\s+/g, "");
  const sec = /^([A-Z]{1,3})-?(SEC|SV|TEL)-?(\d{1,3})$/.exec(s);
  if (sec) return `${sec[1]}-${sec[2]}-${Number(sec[3])}`;
  const m = /^([A-Z]{1,3})-?(\d{1,4}(?:\.\d{1,2})?[A-Z]?)$/.exec(s);
  return m ? `${m[1]}${m[2]}` : s;
}

const DISCIPLINES: Record<string, string> = {
  E: "electrical",
  ED: "electrical",
  FA: "fire_alarm",
  T: "technology",
  AV: "audiovisual",
  TL: "theatrical",
  TR: "rigging",
  A: "architectural",
  AR: "architectural",
  M: "mechanical",
  P: "plumbing",
  S: "structural",
  C: "civil",
  G: "general",
};

export function disciplineOfCode(code: string): string {
  const p = /^[A-Z]+/.exec(code)?.[0] ?? "";
  return DISCIPLINES[p] ?? "other";
}

/**
 * Resolves identity from the DRAWING NO. field text (e.g. "AMS E-101",
 * "CRES | E-SEC-1") plus the sheet's own title. The building must appear in
 * the drawing-number field or the sheet title — a shared project block that
 * names both buildings is not evidence.
 */
export function resolveSheetIdentity(input: {
  drawingNoField: string;
  title?: string | null;
  buildings: Building[];
}): SheetIdentity | null {
  const field = input.drawingNoField.toUpperCase();
  const codeM =
    /\b([A-Z]{1,3}-?(?:SEC|SV|TEL)-?\d{1,3})\b/.exec(field) ??
    /\b([A-Z]{1,3}-?\d{1,4}(?:\.\d{1,2})?[A-Z]?)\b/.exec(
      field.replace(/\b(AMS|CRES)\b/g, " "),
    );
  if (!codeM) return null;
  const code = normalizeSheetCode(codeM[1]);
  const inField = input.buildings.filter((b) => b.names.test(field));
  const inTitle = input.buildings.filter((b) =>
    b.names.test(input.title ?? ""),
  );
  let building: string | null = null;
  let evidence = "";
  if (inField.length === 1) {
    building = inField[0].code;
    evidence = "drawing-number field";
  } else if (!inField.length && inTitle.length === 1) {
    building = inTitle[0].code;
    evidence = "sheet title";
  } else {
    evidence =
      inField.length > 1 || inTitle.length > 1
        ? "ambiguous: more than one building named"
        : "no building named in the drawing-number field or title";
  }
  return {
    building,
    code,
    key: `${building ?? "UNASSIGNED"}-${code}`,
    discipline: disciplineOfCode(code),
    evidence,
  };
}

// ─── issue tables & revisions ─────────────────────────────────────────────

export type Issue = { date: string; label: string; addendum: number | null };

/**
 * Reads an issue table ("10-06-2025 BID ADDENDUM", "09-02-2025 BID"). Lines
 * that are licence/seal/plot dates are ignored. Addendum numbers are taken
 * only when printed ("ADDENDUM #3", "ADD. NO. 2"), never inferred from dates.
 */
export function issuesFromText(text: string): Issue[] {
  const out: Issue[] = [];
  for (const line of text.split(/\n+/)) {
    if (/LICEN[SC]E|EXP\.?\s*DATE|SEAL|PLOT(TED)?\b|PRINTED/i.test(line))
      continue;
    const re =
      /(\d{1,2}[-/]\d{1,2}[-/](?:20)?\d{2})\s+([A-Z][A-Z0-9 .#&%/-]{1,60})/gi;
    for (const m of line.matchAll(re)) {
      const label = m[2].trim().toUpperCase();
      if (
        !/BID|ADDEND|ISSUE|SUBMISSION|REVISION|PERMIT|CONSTRUCTION|PROGRESS|SED|S\.E\.D/.test(
          label,
        )
      )
        continue;
      const add = /ADD(?:ENDUM|\.)?\s*(?:NO\.?|#)\s*(\d+)/.exec(label);
      out.push({
        date: isoDate(m[1]),
        label,
        addendum: add ? Number(add[1]) : null,
      });
    }
  }
  return out;
}

function isoDate(d: string): string {
  const [a, b, c] = d.split(/[-/]/).map(Number);
  const y = c < 100 ? 2000 + c : c;
  return `${y}-${String(a).padStart(2, "0")}-${String(b).padStart(2, "0")}`;
}

export function latestIssue(issues: Issue[]): Issue | null {
  return (
    [...issues].sort((a, b) => a.date.localeCompare(b.date)).at(-1) ?? null
  );
}

export type PageDisposition =
  | { page: number; key: string; status: "current"; reason: string }
  | {
      page: number;
      key: string;
      status: "superseded";
      reason: string;
      replacedBy: number;
    }
  | { page: number; key: string; status: "review"; reason: string };

/**
 * Among pages with the SAME identity key, the page whose issue table shows a
 * strictly later issue wins. Pages without a building, without issue
 * evidence, or tied on their latest issue are left for review — never
 * resolved by first/last occurrence.
 */
export function chooseRevisions(
  pages: { page: number; identity: SheetIdentity | null; issues: Issue[] }[],
): PageDisposition[] {
  const groups = new Map<string, typeof pages>();
  const out: PageDisposition[] = [];
  for (const p of pages) {
    if (!p.identity) {
      out.push({
        page: p.page,
        key: "?",
        status: "review",
        reason: "sheet number not read",
      });
      continue;
    }
    const g = groups.get(p.identity.key) ?? [];
    g.push(p);
    groups.set(p.identity.key, g);
  }
  for (const [key, g] of groups) {
    if (g.length === 1) {
      out.push({
        page: g[0].page,
        key,
        status: "current",
        reason: "only page with this building and sheet number",
      });
      continue;
    }
    if (key.startsWith("UNASSIGNED-")) {
      for (const p of g)
        out.push({
          page: p.page,
          key,
          status: "review",
          reason:
            "same sheet number but building unknown — cannot tell whether it is a re-issue",
        });
      continue;
    }
    const withIssue = g.map((p) => ({ p, last: latestIssue(p.issues) }));
    if (withIssue.some((x) => !x.last)) {
      for (const x of withIssue)
        out.push({
          page: x.p.page,
          key,
          status: "review",
          reason: "duplicate sheet without a readable issue table",
        });
      continue;
    }
    withIssue.sort((a, b) =>
      (a.last?.date ?? "").localeCompare(b.last?.date ?? ""),
    );
    const top = withIssue.at(-1);
    const second = withIssue.at(-2);
    if (!top?.last || !second?.last || top.last.date === second.last.date) {
      for (const x of withIssue)
        out.push({
          page: x.p.page,
          key,
          status: "review",
          reason: "duplicate sheet with the same latest issue — ambiguous",
        });
      continue;
    }
    for (const x of withIssue) {
      if (x === top)
        out.push({
          page: x.p.page,
          key,
          status: "current",
          reason: `latest issue ${top.last.date} ${top.last.label}`,
        });
      else
        out.push({
          page: x.p.page,
          key,
          status: "superseded",
          replacedBy: top.p.page,
          reason: `${key} issued ${x.last?.date} replaced by page ${top.p.page} issued ${top.last.date} (${top.last.label})`,
        });
    }
  }
  return out.sort((a, b) => a.page - b.page);
}
