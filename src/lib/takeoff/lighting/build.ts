/**
 * Turns extracted page records into the lighting takeoff: sheet index with
 * addendum supersession, fixture type table, count groups with evidence,
 * cross-checks, and the estimate line items. Pure and deterministic.
 */
import {
  compareIssueEvidence,
  type IssueEvidence,
  validateIssueEvidence,
} from "../issueEvidence";
import {
  distance,
  inside,
  isSheetNumber,
  normalizeSheet,
} from "./pageAnalysis";
import type {
  Box,
  CountGroup,
  DefinitionRef,
  FixtureCondition,
  FixtureCount,
  FixtureType,
  LightingLine,
  LightingResult,
  LightingSettings,
  PackageFile,
  PageRecord,
  ProjectHeader,
  ReviewFlag,
  RelocationOperation,
  SheetIssue,
  TagHit,
  TakeoffDecision,
} from "./types";
import { packageCoverage } from "../evidence/coverage";
import { pageScopes, scopeForBox, scopeLabel } from "../evidence/scope";
import {
  mapThroughLink,
  matchInstances,
  reconcileEnlarged,
  reconcileTextPicture,
  type ViewLink,
  viewLinkStaleReason,
} from "../evidence/observations";
import { PSEUDO_TAG_LABEL, TRACK_HEAD, UNTAGGED, issueStatus } from "./types";
import { NATIVE_TAG_VERSION, nativeTagHits } from "./nativeTags";

const DUP_RADIUS = 0.004;
const MARKER_RADIUS = 0.03;
const MATCH_LINE_RADIUS = 0.03;

export function issueLabel(addendumNo: number | null, isAddendum: boolean) {
  if (!isAddendum) return "Base set";
  return addendumNo === null
    ? "Addendum (unnumbered)"
    : `Addendum ${String(addendumNo).padStart(2, "0")}`;
}

/** Natural sort for sheet numbers: ED207G < ED210 < ED235. */
export function compareSheets(a: string, b: string): number {
  return a.localeCompare(b, "en", { numeric: true });
}

type RevisionEvidence = { isAddendum: boolean; issue: IssueEvidence };

/**
 * Document type (addendum vs base set) and the page's own validated issue
 * table. Addendum NUMBERS (often read from the file name) never order pages.
 */
export function revisionEvidence(p: PageRecord): RevisionEvidence {
  return {
    isAddendum: p.fileKind === "addendum",
    issue: validateIssueEvidence({ blockText: p.titleBlock ?? "" }),
  };
}

/**
 * true = `a` is a later issue than `b`; false = not later; null = the two
 * contradict (valid issue tables against document type, or date vs sequence).
 */
function laterThan(a: RevisionEvidence, b: RevisionEvidence): boolean | null {
  if (a.issue.status === "valid" && b.issue.status === "valid") {
    const c = compareIssueEvidence(a.issue, b.issue);
    if (c === null) return null;
    if (c !== 0 && a.isAddendum !== b.isAddendum && c > 0 !== a.isAddendum)
      return null;
    if (c !== 0) return c > 0;
  }
  if (a.issue.status === "conflict" || b.issue.status === "conflict")
    return null;
  // File kind (base/addendum, partly name-derived) never orders pages.
  return false;
}

function evidenceText(e: RevisionEvidence): string {
  return [
    e.isAddendum ? "addendum file" : "base file",
    e.issue.status === "valid"
      ? `issue table ${e.issue.latest.date} ${e.issue.latest.label}`
      : `issue table ${e.issue.status} (${e.issue.why})`,
  ].join(", ");
}

/**
 * Partial fingerprint (title, selected tokens, schedule tag/description).
 * It omits graphics, notes and full specifications, so it is NOT proof of
 * equivalent drawings and is never used to choose between copies.
 */
export function contentFingerprint(p: PageRecord): string {
  const r = (n: number) => n.toFixed(3);
  const toks = p.tokens
    .map((t) => `${t.str}@${r(t.box.x)},${r(t.box.y)}`)
    .sort();
  const sched = (p.schedule ?? []).map((x) => `${x.tag}=${x.description}`);
  if (!toks.length && !sched.length) return "";
  return [p.title ?? "", ...toks, ...sched].join("|");
}

export function candidateSetOf(list: { fileSha: string; page: number }[]) {
  return list
    .map((p) => `${p.fileSha}:${p.page}`)
    .sort()
    .join(",");
}

/**
 * Latest issue of each building + sheet wins, only on real issue evidence.
 * Tied copies with no evidence are "unresolved": kept for evidence, never
 * counted as confirmed, until the same source file hash + page proves them the same or an
 * estimator decision (persisted, with reason) selects the valid copy.
 */
export function indexSheets(
  pages: PageRecord[],
  flags: ReviewFlag[],
  log: string[],
  decisions: TakeoffDecision[] = [],
  decisionLog?: { applied: TakeoffDecision[]; stale: TakeoffDecision[] },
): SheetIssue[] {
  const by = new Map<string, PageRecord[]>();
  for (const p of pages) {
    if (!p.sheet) continue;
    if (p.fileKind !== "drawings" && p.fileKind !== "addendum") continue;
    if (p.drawingList) {
      log.push(
        `${p.fileName} p.${p.page} is an addendum drawing list, not sheet ${p.sheet}; it was not indexed.`,
      );
      continue;
    }
    // Identity is building + sheet: AMS-E101 and CRES-E101 are different drawings.
    const key = `${p.building ?? ""}|${normalizeSheet(p.sheet)}`;
    by.set(key, [...(by.get(key) ?? []), p]);
  }
  const out: SheetIssue[] = [];
  for (const [key, list] of by) {
    const code = key.slice(key.indexOf("|") + 1);
    const building = list[0].building ?? null;
    // Building-qualified so AMS-E101 and CRES-E101 never share a key downstream.
    const sheet = building ? `${building}-${code}` : code;
    const evidence = list.map((p) => ({ p, ev: revisionEvidence(p) }));
    evidence.sort(
      (a, b) => a.p.fileSha.localeCompare(b.p.fileSha) || a.p.page - b.p.page,
    );
    // Identity is established only by a read building; an unread building
    // (even when no page names one) is not proof of a single-building set.
    const identityKnown = building !== null;
    let contradiction = false;
    const beaten = new Set<(typeof evidence)[number]>();
    if (identityKnown)
      for (const a of evidence)
        for (const b of evidence) {
          if (a === b) continue;
          const l = laterThan(a.ev, b.ev);
          if (l === null) contradiction = true;
          else if (l) beaten.add(b);
        }
    const unbeaten =
      identityKnown && !contradiction
        ? evidence.filter((e) => !beaten.has(e))
        : evidence;
    const top = unbeaten[unbeaten.length - 1] ?? evidence[evidence.length - 1];
    const tied = unbeaten.length ? unbeaten : evidence;
    const candidateSet =
      tied.length > 1 ? candidateSetOf(tied.map((e) => e.p)) : undefined;
    const toIssue = (
      p: PageRecord,
      status: "current" | "superseded" | "unresolved",
      reason: string,
    ): SheetIssue => ({
      sheet,
      building,
      title: p.title,
      kind: p.kind,
      fileName: p.fileName,
      fileSha: p.fileSha,
      page: p.page,
      issue: issueLabel(p.addendumNo, p.fileKind === "addendum"),
      addendumNo: p.addendumNo,
      supersedes: [],
      superseded: status === "superseded",
      status,
      issueKey: key,
      candidateSet,
      hasText: p.hasText,
      revisionReason: reason,
    });
    const label = sheet;
    let chosen: PageRecord | null = null;
    let chosenWhy = "";
    if (tied.length > 1) {
      const decision = [...decisions]
        .reverse()
        .find((d) => d.kind === "select_sheet_issue" && d.subject === key);
      if (decision) {
        const pick = tied.find(
          (e) =>
            e.p.fileSha === decision.choice.fileSha &&
            e.p.page === decision.choice.page,
        );
        const versionsMatch = (decision.candidates ?? []).every((c) => {
          const now = tied.find(
            (e) => e.p.fileSha === c.fileSha && e.p.page === c.page,
          );
          return !!now && (c.version ?? null) === (now.p.version ?? null);
        });
        if (pick && decision.candidateSet === candidateSet && versionsMatch) {
          chosen = pick.p;
          chosenWhy = `estimator selected this issue (${decision.actor ?? "unknown user"}, ${decision.at.slice(0, 10)}): ${decision.reason}`;
          decisionLog?.applied.push(decision);
        } else {
          decisionLog?.stale.push(decision);
          flags.push({
            id: `stale-decision-${key}`,
            severity: "blocker",
            topic: "Stale decision",
            message: `The saved issue choice for ${label} no longer matches the copies in the package (evidence changed). Choose again.`,
            sheet,
            fileName: top.p.fileName,
            page: top.p.page,
          });
        }
      }
      if (!chosen && identityKnown && !contradiction) {
        const refs = new Set(tied.map((e) => `${e.p.fileSha}:${e.p.page}`));
        if (refs.size === 1 && tied[0].p.fileSha) {
          chosen = tied[0].p;
          chosenWhy = `${tied.length} copies of ${label} are the same source page (identical file content hash ${chosen.fileSha.slice(0, 12)}…, page ${chosen.page}); counted once`;
          log.push(`Sheet ${label}: ${chosenWhy}.`);
        }
      }
      if (!chosen) {
        flags.push({
          id: `dup-sheet-${key}`,
          severity: "blocker",
          topic: "Duplicate sheet",
          message: `${label} appears ${tied.length} times ${!identityKnown ? "but its building was not read, so the copies cannot be compared" : contradiction ? "with contradictory issue evidence (issue dates, sequence numbers or document type disagree)" : "with no validated later issue on any of them"} (${tied.map((e) => `${e.p.fileName} p.${e.p.page}`).join(", ")}). Its quantities are unresolved, not counted, until you choose the valid issue.`,
          sheet,
          fileName: top.p.fileName,
          page: top.p.page,
        });
        for (const e of evidence)
          out.push(
            tied.includes(e)
              ? toIssue(
                  e.p,
                  "unresolved",
                  "duplicate without later issue — choose the valid copy",
                )
              : toIssue(
                  e.p,
                  "superseded",
                  `replaced by a later issue (${evidenceText(top.ev)})`,
                ),
          );
        continue;
      }
    }
    const winner = chosen ?? top.p;
    const latest = toIssue(
      winner,
      "current",
      chosen
        ? chosenWhy
        : evidence.length > 1
          ? `latest issue: ${evidenceText(top.ev)}`
          : "only page for this building and sheet",
    );
    for (const e of evidence) {
      if (e.p === winner) continue;
      latest.supersedes.push({
        fileName: e.p.fileName,
        page: e.p.page,
        issue: issueLabel(e.p.addendumNo, e.p.fileKind === "addendum"),
      });
      out.push(
        toIssue(
          e.p,
          "superseded",
          chosen && tied.some((t) => t.p === e.p)
            ? `${label}: not counted — ${chosenWhy}`
            : `${label} ${evidenceText(e.ev)} replaced by ${winner.fileName} p.${winner.page} (${evidenceText(revisionEvidence(winner))})`,
        ),
      );
    }
    if (latest.supersedes.length)
      log.push(
        `Sheet ${label}: using ${latest.issue} (${winner.fileName} p.${winner.page}) — ${latest.revisionReason}.`,
      );
    out.push(latest);
  }
  return out.sort(
    (a, b) =>
      compareSheets(a.sheet, b.sheet) ||
      Number(a.superseded) - Number(b.superseded),
  );
}

function pageOf(pages: PageRecord[], s: { fileSha: string; page: number }) {
  return pages.find((p) => p.fileSha === s.fileSha && p.page === s.page);
}

export function regionOf(title: string | null): string {
  const m = /\bAREAS?\s+([A-Z0-9](?:\s*(?:,|&|AND)\s*[A-Z0-9])*)\b/i.exec(
    title ?? "",
  );
  return m ? `Area ${m[1].toUpperCase().replace(/\s+/g, " ")}` : "Plan";
}

/** ERL/EXR/RL → condition, honouring the legend's own definitions. */
export function markerCondition(
  marker: string,
  legend: Record<string, string>,
): FixtureCondition | null {
  const def = (legend[marker] ?? "").toUpperCase();
  if (def) {
    if (/REMAIN/.test(def)) return "remain";
    if (/REINSTALL|REUSE|RE-INSTALL/.test(def)) return "reinstall";
    if (/RELOCAT/.test(def)) return "relocate";
    if (/REMOV/.test(def)) return "remove";
  }
  if (marker === "ERL" || marker === "ER") return "reinstall";
  if (marker === "EXR" || marker === "REMAIN") return "remain";
  if (marker === "RL" || marker === "REL" || /^RELOCATE/.test(marker))
    return "relocate";
  return null;
}

/**
 * Finds the fixture tags on one page that will be counted, with the reason
 * for every hit that is not. Markers (ERL/EXR…) attach to their nearest tag.
 */
export function tagHits(page: PageRecord, scheduleTags: Set<string>): TagHit[] {
  const hits: TagHit[] = [];
  for (const t of page.tokens) {
    if (!scheduleTags.has(t.str)) continue;
    const region = page.excludedRegions.find((r) => inside(t.box, r.box));
    const hit: TagHit = {
      tag: t.str,
      box: t.box,
      markers: [],
      excluded: region ? `Inside ${region.label.toLowerCase()}` : null,
    };
    if (!hit.excluded) {
      const dup = hits.find(
        (h) =>
          !h.excluded &&
          h.tag === hit.tag &&
          distance(h.box, hit.box) < DUP_RADIUS,
      );
      if (dup) hit.excluded = "Duplicate text at the same spot";
    }
    hits.push(hit);
  }
  // Schedule-driven identifiers from the native text (alphabetic tags,
  // identifiers split across runs), each with its own reason.
  for (const n of page.nativeTags ?? []) {
    const hit: TagHit = {
      tag: n.tag,
      box: n.box,
      markers: [...n.markers],
      excluded: n.excluded,
      method: n.method,
      review: n.review,
    };
    if (!hit.excluded) {
      const dup = hits.find(
        (h) =>
          !h.excluded &&
          h.tag === hit.tag &&
          distance(h.box, hit.box) < DUP_RADIUS,
      );
      if (dup) hit.excluded = "Duplicate text at the same spot";
    }
    hits.push(hit);
  }
  const counted = hits.filter((h) => !h.excluded);
  for (const t of page.tokens) {
    if (scheduleTags.has(t.str)) continue;
    if (!/^(ERL|EXR|RL|ER|REL|RELOCATED?|REMAIN)$/.test(t.str)) continue;
    if (page.excludedRegions.some((r) => inside(t.box, r.box))) continue;
    let best: TagHit | null = null;
    let bestD = MARKER_RADIUS;
    for (const h of counted) {
      const d = distance(h.box, t.box);
      if (d < bestD) {
        best = h;
        bestD = d;
      }
    }
    if (best) {
      best.markers.push(t.str);
      continue;
    }
    // An ERL/EXR with no fixture tag beside it still marks one fixture.
    const dup = hits.some(
      (h) =>
        h.tag === UNTAGGED &&
        h.markers[0] === t.str &&
        distance(h.box, t.box) < DUP_RADIUS,
    );
    if (!dup)
      hits.push({
        tag: UNTAGGED,
        box: t.box,
        markers: [t.str],
        excluded: null,
      });
  }
  return hits;
}

function conditionFor(
  hit: TagHit,
  kind: PageRecord["kind"],
  legend: Record<string, string>,
): FixtureCondition {
  for (const m of hit.markers) {
    const c = markerCondition(m, legend);
    if (c) return c;
  }
  return kind === "removal_plan" ? "remove" : "new";
}

export function isTrackHead(t: FixtureType | undefined): boolean {
  return !!t && /TRACK\s*(HEAD|LIGHT|FIXTURE|LUMINAIRE)/i.test(t.description);
}

/** Consecutive run within an ordered list → "A-B", otherwise "A,B,C". */
export function dwgRange(sheets: string[], ordered: string[]): string {
  const s = [...new Set(sheets)].sort(compareSheets);
  if (s.length <= 2) return s.join(",");
  const idx = s.map((x) => ordered.indexOf(x));
  const contiguous =
    idx.every((i) => i >= 0) &&
    idx.every((i, k) => k === 0 || i === idx[k - 1] + 1);
  return contiguous ? `${s[0]}-${s[s.length - 1]}` : s.join(",");
}

export function sentence(s: string): string {
  const t = s
    .replace(/\s+/g, " ")
    .trim()
    .replace(/[.;,\s]+$/, "");
  if (!t) return "";
  const lowered = t
    .split(" ")
    .map((w) =>
      /^[A-Z0-9]{2,5}$/.test(w) && /LED|UL|EM|DLC|CCT|CRI|IP\d|\d/.test(w)
        ? w
        : w.toLowerCase(),
    )
    .join(" ");
  return `${lowered.charAt(0).toUpperCase()}${lowered.slice(1)}.`;
}

function shortDescription(d: string): string {
  const words = d.replace(/\s+/g, " ").trim().split(" ").slice(0, 8).join(" ");
  return sentence(words).replace(/\.$/, "").toLowerCase();
}

export const LINK_RADIUS = 0.02;

/** Product identity of a schedule row (definition key + spec fields). */
export function definitionRef(t: FixtureType): DefinitionRef {
  return {
    key:
      t.definitionKey ??
      `${t.building ?? "?"}|${t.sourceSheet}|${t.tag}|${t.sourceIssue}`,
    building: t.building ?? null,
    tag: t.tag,
    description: t.description,
    manufacturer: t.manufacturer,
    model: t.model,
    sourceSheet: t.sourceSheet,
    sourceIssue: t.sourceIssue,
    emergency: /\bEM\b|EMERGENCY|BATTERY/i.test(
      `${t.description} ${t.model ?? ""} ${t.notes ?? ""}`,
    ),
  };
}

/**
 * Resolves a tag on a plan in `building` to ONE definition. Building-specific
 * schedules only serve their own building; a schedule with no building only
 * applies when no schedule in the package names a building. Anything else
 * stays unresolved (null) instead of borrowing another building's product.
 */
/**
 * Schedule family rows such as "CSSPOTV-XX": X / # stand for one character,
 * so CSSPOTV-XX covers CSSPOTV-14 and CSSPOTV-26. Null when the tag is not a
 * family pattern.
 */
export function familyPattern(tag: string): RegExp | null {
  if (!/(X{1,3}|#{1,3})$/.test(tag) || !/[-\d]/.test(tag)) return null;
  const head = tag.replace(/(X{1,3}|#{1,3})$/, "");
  const n = tag.length - head.length;
  if (!head || !/[-\d]$/.test(head)) return null;
  return new RegExp(
    `^${head.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}[0-9A-Z]{${n}}$`,
  );
}

/** Exact schedule tag first; else exactly one matching family row (same building). */
export function makeDefinitionResolver(types: FixtureType[]) {
  const anyBuilding = types.some((t) => t.building);
  const inScope = (t: FixtureType, building: string | null) =>
    anyBuilding ? !!building && t.building === building : true;
  const families = types
    .map((t) => ({ t, re: familyPattern(t.tag) }))
    .filter((f): f is { t: FixtureType; re: RegExp } => !!f.re);
  return (building: string | null, tag: string): FixtureType | null => {
    const c = types.filter((t) => t.tag === tag && inScope(t, building));
    if (c.length) return c.length === 1 ? c[0] : null;
    const f = families.filter((x) => inScope(x.t, building) && x.re.test(tag));
    return f.length === 1 ? f[0].t : null;
  };
}

/** Schedule tags plus family patterns, usable wherever a tag Set is expected. */
export function scheduleTagSet(types: FixtureType[]): Set<string> {
  const exact = new Set(types.map((t) => t.tag));
  const res = types
    .map((t) => familyPattern(t.tag))
    .filter((r): r is RegExp => !!r);
  if (!res.length) return exact;
  const set = new Set(exact);
  const has = set.has.bind(set);
  set.has = (x: string) => has(x) || res.some((r) => r.test(x));
  return set;
}

export function buildLightingResult(input: {
  files: PackageFile[];
  pages: PageRecord[];
  projectName: string | null;
  decisions?: TakeoffDecision[];
}): LightingResult {
  // Saved estimator view links (enlarged view ↔ main-plan area); every
  // decision is kept for audit, the latest per enlarged sheet applies.
  const linkDecisions = (input.decisions ?? []).filter(
    (d) => d.kind === "link_view" && !!d.link,
  );
  const flags: ReviewFlag[] = [];
  const log: string[] = [];
  let { pages } = input;
  let flagN = 0;
  const flag = (f: Omit<ReviewFlag, "id">) =>
    flags.push({ ...f, id: `f${++flagN}` });

  for (const f of input.files) {
    if (f.kind === "admin" || f.kind === "unsupported")
      log.push(`Ignored "${f.path}": ${f.reason ?? f.kind}.`);
    if (f.duplicates.length)
      log.push(
        `"${f.path}" had ${f.duplicates.length} identical cop${f.duplicates.length === 1 ? "y" : "ies"} (${f.duplicates.join(", ")}) — read once.`,
      );
  }

  const decisionLog = {
    applied: [] as TakeoffDecision[],
    stale: [] as TakeoffDecision[],
  };
  const sheets = indexSheets(
    pages,
    flags,
    log,
    input.decisions ?? [],
    decisionLog,
  );
  const current = sheets.filter((s) => issueStatus(s) === "current");
  const unresolved = sheets.filter((s) => issueStatus(s) === "unresolved");

  for (const p of pages) {
    if (
      (p.fileKind === "drawings" || p.fileKind === "addendum") &&
      !p.sheet &&
      p.hasText === false
    )
      flag({
        severity: "review",
        topic: "Unreadable page",
        message: p.indexDeferred
          ? `Page has no text layer and no sheet number could be read locally. Not sent to the AI reader: ${p.indexDeferred}`
          : "Page has no text layer and no sheet number could be read. It was not indexed.",
        sheet: null,
        fileName: p.fileName,
        page: p.page,
      });
  }

  // ── fixture schedules: one definition per building + tag ───────────────
  const fixtureTypes: FixtureType[] = [];
  const schedSheets = current.filter((s) => s.kind === "fixture_schedule");
  if (!schedSheets.length)
    flag({
      severity: "blocker",
      topic: "Fixture schedule",
      message: unresolved.some((s) => s.kind === "fixture_schedule")
        ? "The fixture schedule appears more than once with no later issue. Choose the valid copy before anything is counted."
        : "No lighting fixture schedule was found in the package. Nothing can be counted until the schedule sheet is readable.",
      sheet: null,
      fileName: null,
      page: null,
    });
  for (const s of schedSheets) {
    const p = pageOf(pages, s);
    const building = s.building ?? null;
    for (const row of p?.schedule ?? []) {
      const prev = fixtureTypes.find(
        (t) => t.tag === row.tag && (t.building ?? null) === building,
      );
      if (prev) {
        if (prev.description !== row.description)
          flag({
            severity: "review",
            topic: "Fixture schedule",
            message: `Type ${row.tag}${building ? ` (${building})` : ""} appears twice on the current schedule with different descriptions.`,
            sheet: s.sheet,
            fileName: s.fileName,
            page: s.page,
          });
        continue;
      }
      fixtureTypes.push({
        ...row,
        family: /^[A-Z]+/.exec(row.tag)?.[0] ?? row.tag,
        sourceSheet: s.sheet,
        sourceIssue: s.issue,
        building,
        definitionKey: `${building ?? "?"}|${s.sheet}|${row.tag}|${s.issue}`,
      });
      if (!row.description)
        flag({
          severity: "review",
          topic: "Fixture schedule",
          message: `Type ${row.tag}: description cell did not extract from text.`,
          sheet: s.sheet,
          fileName: s.fileName,
          page: s.page,
        });
    }
    for (const old of sheets.filter(
      (o) =>
        o.superseded &&
        o.sheet === s.sheet &&
        (o.building ?? null) === building,
    )) {
      const op = pageOf(pages, old);
      const oldTags = new Map((op?.schedule ?? []).map((r) => [r.tag, r]));
      const newTags = new Map((p?.schedule ?? []).map((r) => [r.tag, r]));
      const added = [...newTags.keys()].filter((t) => !oldTags.has(t));
      const removed = [...oldTags.keys()].filter((t) => !newTags.has(t));
      const changed = [...newTags.keys()].filter(
        (t) =>
          oldTags.has(t) &&
          oldTags.get(t)?.description !== newTags.get(t)?.description,
      );
      if (added.length || removed.length || changed.length) {
        const msg = `${s.issue} changed the fixture schedule vs ${old.issue}: ${[
          added.length ? `added ${added.join(", ")}` : "",
          removed.length ? `removed ${removed.join(", ")}` : "",
          changed.length ? `revised ${changed.join(", ")}` : "",
        ]
          .filter(Boolean)
          .join("; ")}.`;
        log.push(msg);
        flag({
          severity: "info",
          topic: "Addendum change",
          message: msg,
          sheet: s.sheet,
          fileName: s.fileName,
          page: s.page,
        });
      }
    }
  }
  if (schedSheets.length)
    log.push(
      `Fixture schedule: ${fixtureTypes.length} definitions read from ${schedSheets.map((s) => `${s.sheet} (${s.issue})`).join(", ")}.`,
    );
  const resolveDef = makeDefinitionResolver(fixtureTypes);
  const defByKey = new Map(
    fixtureTypes.map((t) => [t.definitionKey as string, t]),
  );
  const scheduleTags = scheduleTagSet(fixtureTypes);
  // Schedule-driven identifiers from each plan's stored native text: only
  // tags defined for that page's building are considered.
  const anyBuildingDefs = fixtureTypes.some((t) => t.building);
  pages = pages.map((p) => {
    const accept = (tag: string) =>
      fixtureTypes.some(
        (t) =>
          t.tag === tag &&
          (!anyBuildingDefs || !p.building || t.building === p.building),
      );
    // Tags defined only for ANOTHER building: kept as unmatched review
    // candidates (never borrowed, never counted, never dropped).
    const foreign = (tag: string) =>
      anyBuildingDefs &&
      !!p.building &&
      fixtureTypes.some((t) => t.tag === tag && t.building !== p.building);
    const nativeTags = nativeTagHits(p, accept, foreign);
    return nativeTags.length ? { ...p, nativeTags } : p;
  });
  const defKeyFor = (building: string | null, tag: string): string | null =>
    tag === UNTAGGED || tag === TRACK_HEAD
      ? `pseudo|${building ?? "?"}|${tag}`
      : (resolveDef(building, tag)?.definitionKey ?? null);

  // ── legend definitions ────────────────────────────────────────────────
  const legend: Record<string, string> = {};
  for (const s of current.filter((x) => x.kind === "legend")) {
    Object.assign(legend, pageOf(pages, s)?.abbreviations ?? {});
  }
  for (const ab of ["ERL", "EXR"])
    if (!legend[ab])
      flag({
        severity: "info",
        topic: "Legend",
        message: `"${ab}" was not found defined on the legend sheet; the default meaning (${ab === "ERL" ? "existing, remove and reinstall" : "existing to remain"}) was used.`,
        sheet: null,
        fileName: null,
        page: null,
      });
    else log.push(`Legend defines ${ab} as "${legend[ab]}".`);

  // ── counting ──────────────────────────────────────────────────────────
  const planKinds = ["lighting_plan", "removal_plan"] as const;
  const isPlan = (s: SheetIssue) =>
    (planKinds as readonly string[]).includes(s.kind);
  const plans = current.filter(isPlan);
  const enlarged = current.filter((s) => s.kind === "enlarged_plan");

  type Raw = {
    s: SheetIssue;
    hit: TagHit;
    condition: FixtureCondition;
  };
  const raw: Raw[] = [];
  const groups: CountGroup[] = [];
  const unknownSheets = new Set<string>();
  const hitsBySheet = new Map<string, TagHit[]>();
  const observations: NonNullable<LightingResult["observations"]> = [];
  // View-level BASE/alternate scope of an observation position, from the
  // page's own view titles and alternate markers (assigned before totals).
  const scopeCache = new Map<string, ReturnType<typeof pageScopes>>();
  const scopeAt = (fileSha: string, page: number, box: Box | null) => {
    const k = `${fileSha}:${page}`;
    let ps = scopeCache.get(k);
    if (!ps) {
      const pr = pages.find((x) => x.fileSha === fileSha && x.page === page);
      const items = pr?.textItems?.length
        ? pr.textItems.map(([str, x, y, w, h]) => ({
            str,
            box: { x, y, w, h },
          }))
        : pr?.title
          ? [
              {
                str: pr.title.toUpperCase(),
                box: { x: 0.5, y: 0.97, w: 0.2, h: 0.01 },
              },
            ]
          : [];
      ps = pageScopes(items);
      scopeCache.set(k, ps);
    }
    const vs = scopeForBox(ps, box);
    return { label: scopeLabel(vs), why: vs.why };
  };

  for (const s of plans) {
    const p = pageOf(pages, s);
    if (!p) continue;
    if (!p.hasText) {
      if (p.vision) continue;
      unknownSheets.add(s.sheet);
      flag({
        severity: "blocker",
        topic: "Unreadable sheet",
        message:
          "This plan has no text layer and was not read. Its quantities are blank, not zero.",
        sheet: s.sheet,
        fileName: s.fileName,
        page: s.page,
      });
      continue;
    }
    const hits = tagHits(p, scheduleTags);
    hitsBySheet.set(s.sheet, hits);
    const counted = hits.filter((h) => !h.excluded);
    if (s.kind === "removal_plan" && !p.vision) {
      unknownSheets.add(s.sheet);
      flag({
        severity: "review",
        topic: "Untagged removals",
        message: p.visionError
          ? `Dashed (untagged) fixtures to remove were not counted — the picture reader failed: ${p.visionError} Count by eye. ERL/EXR markers were counted from the text.`
          : "Dashed (untagged) fixtures to remove can't be read from the text layer and the picture reader was not run. Count by eye. ERL/EXR markers were counted from the text.",
        sheet: s.sheet,
        fileName: s.fileName,
        page: s.page,
      });
    } else if (
      s.kind === "lighting_plan" &&
      counted.length === 0 &&
      !p.vision
    ) {
      unknownSheets.add(s.sheet);
      flag({
        severity: "review",
        topic: "No tags",
        message:
          "No fixture tags found in the text layer of this lighting plan. Quantity left blank.",
        sheet: s.sheet,
        fileName: s.fileName,
        page: s.page,
      });
    }
    for (const h of counted) {
      if (h.tag === UNTAGGED) {
        const c = markerCondition(h.markers[0], legend);
        if (c) raw.push({ s, hit: h, condition: c });
        continue;
      }
      raw.push({ s, hit: h, condition: conditionFor(h, s.kind, legend) });
    }
    const ml = p.markers.filter((m) => /MATCH\s*LINE/i.test(m.str));
    if (ml.length) {
      const nearMl = counted.filter((h) =>
        ml.some((m) => distance(m.box, h.box) < MATCH_LINE_RADIUS * 3),
      ).length;
      if (nearMl)
        flag({
          severity: "review",
          topic: "Match line",
          message: `${nearMl} counted tag(s) sit near a match line. Check they are not also shown on the adjoining sheet.`,
          sheet: s.sheet,
          fileName: s.fileName,
          page: s.page,
        });
    }
    if (p.markers.some((m) => /ENLARGED|SEE\s+DETAIL/i.test(m.str)))
      flag({
        severity: "info",
        topic: "Detail callout",
        message:
          "Sheet refers to an enlarged plan or detail. Tags inside the detail on this sheet were counted only once per location.",
        sheet: s.sheet,
        fileName: s.fileName,
        page: s.page,
      });
  }

  const unresolvedDefs = new Set<string>();
  for (const r of raw) {
    if (r.hit.tag === UNTAGGED) continue;
    if (!defKeyFor(r.s.building ?? null, r.hit.tag))
      unresolvedDefs.add(`${r.s.building ?? "unknown building"} ${r.hit.tag}`);
  }
  for (const u of unresolvedDefs)
    flag({
      severity: "blocker",
      topic: "Definition unresolved",
      message: `Type ${u.split(" ").at(-1)} on ${u.split(" ").slice(0, -1).join(" ")} plans could not be tied to one schedule definition for that building. Its count is kept but not priced as any product.`,
      sheet: null,
      fileName: null,
      page: null,
    });

  // ── relocation operations: link views by physical correspondence ──────
  const { kept, operations } = linkRelocations(raw, flag);

  const gmap = new Map<string, CountGroup>();
  for (const r of kept) {
    const region = regionOf(r.s.title);
    const building = r.s.building ?? null;
    const defKey = defKeyFor(building, r.hit.tag);
    const vs = scopeAt(r.s.fileSha, r.s.page, r.hit.box);
    const key = `${r.s.sheet}|${region}|${defKey ?? `unresolved:${r.hit.tag}`}|${r.condition}${vs.label === "BASE" ? "" : `|${vs.label}`}`;
    let g = gmap.get(key);
    if (!g) {
      g = {
        viewScope: vs.label,
        viewScopeWhy: vs.why,
        id: key,
        sheet: r.s.sheet,
        sheetRevision: r.s.issue,
        fileName: r.s.fileName,
        fileSha: r.s.fileSha,
        page: r.s.page,
        region,
        tag: r.hit.tag,
        condition: r.condition,
        qty: 0,
        basis: "text",
        boxes: [],
        note: null,
        building,
        definitionKey: defKey,
      };
      gmap.set(key, g);
    }
    g.qty = (g.qty ?? 0) + 1;
    g.boxes.push(r.hit.box);
  }
  groups.push(...gmap.values());

  // Schedule tags in the native text whose association could not be
  // confirmed: kept as review evidence and the count marked a minimum —
  // never added as fixtures, never silently dropped.
  for (const s of plans) {
    if (issueStatus(s) !== "current") continue;
    const review = (hitsBySheet.get(s.sheet) ?? []).filter((h) => h.review);
    if (!review.length) continue;
    const byTag = new Map<string, TagHit[]>();
    for (const h of review) byTag.set(h.tag, [...(byTag.get(h.tag) ?? []), h]);
    const building = s.building ?? null;
    for (const [tag, hs] of byTag) {
      const g = groups.find(
        (x) => x.sheet === s.sheet && x.tag === tag && x.basis === "text",
      );
      if (g) g.reviewCandidates = (g.reviewCandidates ?? 0) + hs.length;
      else {
        const vs = scopeAt(s.fileSha, s.page, hs[0].box);
        groups.push({
          id: `${s.sheet}|${regionOf(s.title)}|${tag}|review`,
          viewScope: vs.label,
          viewScopeWhy: vs.why,
          sheet: s.sheet,
          sheetRevision: s.issue,
          fileName: s.fileName,
          fileSha: s.fileSha,
          page: s.page,
          region: regionOf(s.title),
          tag,
          condition: s.kind === "removal_plan" ? "remove" : "new",
          qty: 0,
          basis: "text",
          boxes: [],
          note: "unconfirmed tag text only",
          building,
          definitionKey: defKeyFor(building, tag),
          reviewCandidates: hs.length,
        });
      }
    }
    flag({
      severity: "review",
      topic: "Unconfirmed fixture tag",
      message: `${review.length} schedule tag(s) in the text could not be confirmed as installed fixtures (${review
        .slice(0, 6)
        .map((h) => `${h.tag}: ${h.excluded}`)
        .join(
          "; ",
        )}). They are not counted; the affected totals are minimums until checked.`,
      sheet: s.sheet,
      fileName: s.fileName,
      page: s.page,
    });
  }

  // Enlarged plan sheets: linked to the main plan of the same building and
  // area. Devices the main plan already shows are a duplicate view;
  // enlarged-only devices count once; an unlinked enlarged plan is kept as
  // unresolved evidence (blank), never silently added or dropped.
  for (const s of enlarged) {
    const p = pageOf(pages, s);
    if (!p) continue;
    const area = regionOf(s.title);
    const linked = plans.filter(
      (m) =>
        (m.building ?? null) === (s.building ?? null) &&
        ((area !== "Plan" && regionOf(m.title) === area) ||
          (pageOf(pages, m)?.markers ?? []).some((mk) =>
            mk.str
              .toUpperCase()
              .replace(/\s+/g, "")
              .includes(s.sheet.replace(/^.*-(?=E)/, "")),
          )),
    );
    const hits = tagHits(p, scheduleTags).filter((h) => !h.excluded);
    const byTag = new Map<string, Box[]>();
    for (const h of hits)
      if (h.tag !== UNTAGGED)
        byTag.set(h.tag, [...(byTag.get(h.tag) ?? []), h.box]);
    const building = s.building ?? null;
    // Instance-level correspondence: an explicit saved view link maps
    // enlarged positions onto the main plan; each enlarged instance is then
    // matched one-to-one. Without a link, an overlapping type is ambiguous.
    const linkDecision = linkDecisions
      .filter((d) => d.link?.enlargedSheet === s.sheet)
      .at(-1);
    let link: ViewLink | undefined;
    let staleLink: string | null = null;
    if (linkDecision?.link) {
      const l = linkDecision.link;
      const main =
        linked.find(
          (m) =>
            m.sheet === l.mainSheet &&
            (!l.mainSource ||
              (m.fileSha === l.mainSource.fileSha &&
                m.page === l.mainSource.page)),
        ) ?? linked.find((m) => m.sheet === l.mainSheet);
      staleLink = viewLinkStaleReason(
        l,
        {
          fileSha: s.fileSha,
          page: s.page,
          building: s.building ?? null,
          version: p.version ?? null,
        },
        main
          ? {
              fileSha: main.fileSha,
              page: main.page,
              building: main.building ?? null,
              version: pageOf(pages, main)?.version ?? null,
            }
          : null,
      );
      if (staleLink) {
        decisionLog.stale.push(linkDecision);
        flag({
          severity: "blocker",
          topic: "Stale view link",
          message: `The saved view link ${s.sheet} → ${l.mainSheet} no longer applies (${staleLink}). Overlapping quantities stay unresolved until the link is reconfirmed.`,
          sheet: s.sheet,
          fileName: s.fileName,
          page: s.page,
        });
      } else {
        link = l;
        decisionLog.applied.push(linkDecision);
      }
    }
    for (const [tag, boxes] of byTag) {
      const mainGroups = linked.length
        ? groups.filter(
            (g) =>
              linked.some((m) => m.sheet === g.sheet) &&
              g.tag === tag &&
              g.condition === "new",
          )
        : [];
      const onMain = mainGroups.reduce((n, g) => n + (g.qty ?? 0), 0);
      const push = (
        qty: number | null,
        bx: Box[],
        note: string,
        suffix: string,
      ) =>
        groups.push({
          id: `${s.sheet}|${area}|${tag}|new|enlarged${suffix}`,
          sheet: s.sheet,
          sheetRevision: s.issue,
          fileName: s.fileName,
          fileSha: s.fileSha,
          page: s.page,
          region: area,
          tag,
          condition: "new",
          qty,
          basis: "text",
          boxes: bx,
          note,
          building,
          definitionKey: defKeyFor(building, tag),
        });
      if (!linked.length) {
        push(
          null,
          boxes,
          "enlarged plan not linked to a main-plan area — not counted until linked",
          "",
        );
        unknownSheets.add(s.sheet);
        continue;
      }
      if (onMain === 0) {
        push(
          boxes.length,
          boxes,
          `enlarged plan only (linked to ${linked.map((m) => m.sheet).join(", ")}); counted once`,
          "",
        );
        continue;
      }
      if (link) {
        const mainBoxes = mainGroups
          .filter(
            (g) =>
              g.sheet === link.mainSheet &&
              g.fileSha === link.mainSource?.fileSha &&
              g.page === link.mainSource?.page,
          )
          .flatMap((g) => g.boxes);
        const c = (b: Box) => ({ x: b.x + b.w / 2, y: b.y + b.h / 2 });
        const r = matchInstances(
          mainBoxes.map(c),
          boxes.map((b) => mapThroughLink(link, c(b))),
          0.01,
        );
        if (r.matched)
          observations.push({
            sheet: s.sheet,
            tag,
            qty: r.matched,
            kind: "duplicate_view",
            why: `${r.matched} enlarged ${tag} match main-plan instances on ${link.mainSheet} through the saved view link — counted once, on the main plan`,
          });
        if (r.extraEnlarged.length)
          observations.push({
            sheet: s.sheet,
            tag,
            qty: r.extraEnlarged.length,
            kind: "linked_extra",
            why: `${r.extraEnlarged.length} enlarged ${tag} have no main-plan instance at the linked position on ${link.mainSheet} — additional physical fixtures`,
          });
        if (r.extraEnlarged.length)
          push(
            r.extraEnlarged.length,
            r.extraEnlarged.map((i) => boxes[i]),
            `${r.extraEnlarged.length} ${tag} shown only on the enlarged plan (no main-plan instance at the linked position); counted once`,
            "|extra",
          );
        continue;
      }
      observations.push({
        sheet: s.sheet,
        tag,
        qty: null,
        kind: "ambiguous_view",
        why: `enlarged plan shows ${boxes.length} ${tag}; linked main plan(s) ${linked.map((m) => m.sheet).join(", ")} show ${onMain}. Which instances repeat is unproven — physical count between ${Math.max(onMain, boxes.length)} and ${onMain + boxes.length}. ${staleLink ? `The saved view link is stale (${staleLink}); reconfirm it.` : "Save a view link to match them."}`,
      });
      push(
        null,
        boxes,
        "enlarged/main overlap unproven — quantity unresolved until the view is linked",
        "|ambiguous",
      );
      unknownSheets.add(s.sheet);
    }
    if (!linked.length)
      flag({
        severity: "review",
        topic: "Enlarged plan",
        message:
          "Enlarged plan could not be linked to a main-plan area of the same building. Its tags are kept as unresolved evidence, not added to the totals.",
        sheet: s.sheet,
        fileName: s.fileName,
        page: s.page,
      });
  }

  // Unresolved duplicate issues: evidence is kept, quantities are unknown.
  const seenUnresolved = new Set<string>();
  for (const s of unresolved.filter(isPlan)) {
    if (seenUnresolved.has(s.issueKey ?? s.sheet)) continue;
    seenUnresolved.add(s.issueKey ?? s.sheet);
    const copies = unresolved.filter((u) => u.issueKey === s.issueKey);
    const p = pageOf(pages, s);
    unknownSheets.add(s.sheet);
    plans.push(s);
    const byTag = new Map<
      string,
      { n: number; cond: FixtureCondition; boxes: Box[] }
    >();
    for (const h of p
      ? tagHits(p, scheduleTags).filter((x) => !x.excluded)
      : []) {
      const cond =
        h.tag === UNTAGGED
          ? markerCondition(h.markers[0], legend)
          : conditionFor(h, s.kind, legend);
      if (!cond) continue;
      const k = `${h.tag}|${cond}`;
      const e = byTag.get(k) ?? { n: 0, cond, boxes: [] };
      e.n++;
      e.boxes.push(h.box);
      byTag.set(k, e);
    }
    for (const [k, e] of byTag) {
      const tag = k.split("|")[0];
      const building = s.building ?? null;
      groups.push({
        id: `${s.sheet}|unresolved-issue|${k}`,
        sheet: s.sheet,
        sheetRevision: "unresolved",
        fileName: s.fileName,
        fileSha: s.fileSha,
        page: s.page,
        region: regionOf(s.title),
        tag,
        condition: e.cond,
        qty: null,
        basis: "text",
        boxes: e.boxes,
        note: `Unresolved: ${copies.length} copies of ${s.sheet} with no later issue; ${e.n} on each copy read. Not counted until the valid issue is chosen.`,
        building,
        definitionKey: defKeyFor(building, tag),
      });
    }
  }

  // Picture-reader observations, reconciled with the text layer per tag.
  // Both are kept; text zero never overrides a positive picture count, and a
  // real disagreement is unresolved (blank) with both values shown.
  for (const s of plans) {
    if (issueStatus(s) !== "current") continue;
    const p = pageOf(pages, s);
    if (!p?.vision) continue;
    const textHits = (hitsBySheet.get(s.sheet) ?? []).filter(
      (h) => !h.excluded,
    );
    const hasTextHits = textHits.length > 0;
    const building = s.building ?? null;
    const enlarged = reconcileEnlarged(
      p.vision.map((v, i) => ({ ...v, region: v.region ?? null, _i: i })),
    );
    for (const a of enlarged.ambiguous) {
      observations.push({
        sheet: s.sheet,
        tag: a.obs.tag,
        qty: null,
        kind: "ambiguous_view",
        why: a.why,
      });
      groups.push({
        id: `${s.sheet}|${a.obs.region}|${a.obs.tag}|${a.obs.condition}|vision-ambiguous|${a.obs._i}`,
        sheet: s.sheet,
        sheetRevision: s.issue,
        fileName: s.fileName,
        fileSha: s.fileSha,
        page: s.page,
        region: a.obs.region ?? regionOf(s.title),
        tag: a.obs.tag,
        condition: a.obs.condition,
        qty: null,
        basis: "vision",
        boxes: a.obs.box ? [a.obs.box] : [],
        note: a.why,
        building,
        definitionKey: defKeyFor(building, a.obs.tag),
      });
      unknownSheets.add(s.sheet);
    }
    for (const d of enlarged.duplicates)
      observations.push({
        sheet: s.sheet,
        tag: d.obs.tag,
        qty: d.obs.qty,
        kind: "duplicate_view",
        why: d.why,
      });
    for (const u of enlarged.unlinked) {
      observations.push({
        sheet: s.sheet,
        tag: u.tag,
        qty: u.qty,
        kind: "unlinked_enlarged",
        why: "enlarged view not linked to a main-plan area — not counted",
      });
      unknownSheets.add(s.sheet);
    }
    const usable = enlarged.counted.filter((v) => {
      const known =
        scheduleTags.has(v.tag) || v.tag === UNTAGGED || v.tag === TRACK_HEAD;
      if (!known) {
        observations.push({
          sheet: s.sheet,
          tag: v.rawTag ?? v.tag,
          qty: v.qty,
          kind: "unknown_tag",
          why: `"${v.rawTag ?? v.tag}" is not a schedule type for this building — unresolved, not counted`,
        });
        unknownSheets.add(s.sheet);
        return false;
      }
      return true;
    });
    if (p.visionComplete === false || (p.visionUnread?.length ?? 0) > 0) {
      unknownSheets.add(s.sheet);
      flag({
        severity: "review",
        topic: "Incomplete picture reading",
        message: `The picture reader did not read the whole sheet${p.visionUnread?.length ? ` (unread: ${p.visionUnread.join("; ")})` : ""}. Quantities on this sheet are incomplete.`,
        sheet: s.sheet,
        fileName: s.fileName,
        page: s.page,
      });
    }
    // Which picture observations become count groups.
    let take = usable;
    if (hasTextHits) {
      if (s.kind === "removal_plan")
        take = usable.filter((v) => v.condition === "remove");
      else {
        const textBy = new Map<string, number>();
        for (const h of textHits)
          textBy.set(h.tag, (textBy.get(h.tag) ?? 0) + 1);
        const picBy = new Map<string, number | null>();
        for (const v of usable) {
          const prev = picBy.has(v.tag) ? picBy.get(v.tag) : 0;
          picBy.set(
            v.tag,
            prev === null || v.qty === null ? null : (prev ?? 0) + v.qty,
          );
        }
        const rec = reconcileTextPicture(textBy, picBy);
        const pictureTags = new Set(
          rec.filter((r) => r.basis === "vision").map((r) => r.tag),
        );
        take = usable.filter((v) => pictureTags.has(v.tag));
        for (const r of rec.filter((x) => x.status === "text_minimum")) {
          for (const g of groups)
            if (g.sheet === s.sheet && g.tag === r.tag && g.basis === "text")
              g.atLeast = r.why;
          observations.push({
            sheet: s.sheet,
            tag: r.tag,
            qty: null,
            kind: "text_picture_disagreement",
            why: r.why,
          });
        }
        for (const r of rec.filter((x) => x.basis === "unresolved")) {
          // Replace the text count for this tag on this sheet with one
          // unresolved group carrying both observations (in the view scope
          // of the replaced text hits when they agree on one).
          const scopes = new Set<string>();
          let why = "";
          for (let gi = groups.length - 1; gi >= 0; gi--)
            if (
              groups[gi].sheet === s.sheet &&
              groups[gi].tag === r.tag &&
              groups[gi].basis === "text"
            ) {
              scopes.add(groups[gi].viewScope ?? "BASE");
              why = groups[gi].viewScopeWhy ?? why;
              groups.splice(gi, 1);
            }
          groups.push({
            ...(scopes.size === 1
              ? { viewScope: [...scopes][0], viewScopeWhy: why }
              : {}),
            id: `${s.sheet}|${regionOf(s.title)}|${r.tag}|new|disagree`,
            sheet: s.sheet,
            sheetRevision: s.issue,
            fileName: s.fileName,
            fileSha: s.fileSha,
            page: s.page,
            region: regionOf(s.title),
            tag: r.tag,
            condition: "new",
            qty: null,
            basis: "vision",
            boxes: [],
            note: r.why,
            building,
            definitionKey: defKeyFor(building, r.tag),
          });
          observations.push({
            sheet: s.sheet,
            tag: r.tag,
            qty: null,
            kind: "text_picture_disagreement",
            why: r.why,
          });
          unknownSheets.add(s.sheet);
        }
      }
    }
    let vi = 0;
    for (const v of take) {
      vi++;
      const region = v.region ?? regionOf(s.title);
      groups.push({
        id: `${s.sheet}|${region}|${v.tag}|${v.condition}|vision|${vi}`,
        sheet: s.sheet,
        sheetRevision: s.issue,
        fileName: s.fileName,
        fileSha: s.fileSha,
        page: s.page,
        region,
        tag: v.tag,
        condition: v.condition,
        qty: v.qty,
        basis: "vision",
        boxes: v.box ? [v.box] : [],
        note:
          [
            v.note,
            v.view === "enlarged" ? "enlarged view only" : null,
            v.mergedFrom
              ? `merged ${v.mergedFrom} overlapping reports of one item`
              : null,
          ]
            .filter(Boolean)
            .join(" · ") || null,
        building,
        definitionKey: defKeyFor(building, v.tag),
      });
      if (v.qty === null) unknownSheets.add(s.sheet);
    }
    if (take.length)
      flag({
        severity: "review",
        topic: "Picture reading",
        message:
          "Some counts on this sheet came from the picture reader, not the text layer. Check them against the drawing.",
        sheet: s.sheet,
        fileName: s.fileName,
        page: s.page,
      });
  }
  for (const s of plans) {
    const p = pageOf(pages, s);
    if (p?.visionError && unknownSheets.has(s.sheet))
      flag({
        severity: "review",
        topic: "Picture reading",
        message: `The picture reader could not read this sheet: ${p.visionError}`,
        sheet: s.sheet,
        fileName: s.fileName,
        page: s.page,
      });
  }
  groups.sort(
    (a, b) =>
      compareSheets(a.sheet, b.sheet) ||
      a.tag.localeCompare(b.tag) ||
      a.condition.localeCompare(b.condition),
  );

  // ── per definition × condition counts ─────────────────────────────────
  const countKey = (g: CountGroup) =>
    `${g.definitionKey ?? `unresolved:${g.building ?? "?"}:${g.tag}`}|${g.condition}`;
  const counts: FixtureCount[] = [];
  const cmap = new Map<string, FixtureCount>();
  for (const g of groups) {
    const key = countKey(g);
    let c = cmap.get(key);
    if (!c) {
      c = {
        definitionKey: g.definitionKey ?? null,
        building: g.building ?? null,
        tag: g.tag,
        condition: g.condition,
        perSheet: {},
        total: 0,
        sheets: [],
      };
      cmap.set(key, c);
      counts.push(c);
    }
    const prev = c.perSheet[g.sheet];
    c.perSheet[g.sheet] =
      prev === null || g.qty === null ? null : (prev ?? 0) + g.qty;
    if (!c.sheets.includes(g.sheet)) c.sheets.push(g.sheet);
  }
  for (const c of counts) {
    const vals = Object.values(c.perSheet);
    c.total = vals.some((v) => v === null)
      ? null
      : vals.reduce<number>((a, v) => a + (v ?? 0), 0);
  }

  // ── cross-checks ──────────────────────────────────────────────────────
  for (const t of fixtureTypes) {
    const own = counts.filter((c) => c.definitionKey === t.definitionKey);
    if (!own.length)
      flag({
        severity: "review",
        topic: "Never counted",
        message: `Type ${t.tag}${t.building ? ` (${t.building})` : ""} is on the fixture schedule but was not found on any lighting or removals plan.`,
        sheet: t.sourceSheet,
        fileName: null,
        page: null,
      });
    const newCount = own.find((c) => c.condition === "new");
    if (t.statedQty !== null && newCount?.total !== t.statedQty)
      flag({
        severity: "review",
        topic: "Schedule note quantity",
        message: `Type ${t.tag}: the schedule notes state ${t.statedQty}, the plans give ${newCount?.total ?? "no count"}.`,
        sheet: t.sourceSheet,
        fileName: null,
        page: null,
      });
  }
  const families = new Set(fixtureTypes.map((t) => t.family));
  const allSheetNos = new Set(sheets.map((s) => s.sheet));
  const strays = new Map<string, Set<string>>();
  for (const s of plans) {
    const p = pageOf(pages, s);
    for (const t of p?.tokens ?? []) {
      if (
        scheduleTags.has(t.str) ||
        allSheetNos.has(t.str) ||
        isSheetNumber(t.str)
      )
        continue;
      const fam = /^[A-Z]+/.exec(t.str)?.[0] ?? "";
      if (!families.has(fam) || !/^[A-Z]{1,2}\d{1,2}[A-Z]{0,2}$/.test(t.str))
        continue;
      if (p?.excludedRegions.some((r) => inside(t.box, r.box))) continue;
      strays.set(t.str, (strays.get(t.str) ?? new Set()).add(s.sheet));
    }
  }
  for (const [tag, on] of strays)
    flag({
      severity: "review",
      topic: "Not on schedule",
      message: `Tag ${tag} appears on plans but is not on the current fixture schedule. Not counted.`,
      sheet: [...on].sort(compareSheets).join(", "),
      fileName: null,
      page: null,
    });
  const panelTotals = new Map<string, number>();
  for (const s of current.filter((x) => x.kind === "panel_schedule")) {
    for (const m of pageOf(pages, s)?.panelMentions ?? [])
      if (scheduleTags.has(m.tag) && m.qty !== null)
        panelTotals.set(m.tag, (panelTotals.get(m.tag) ?? 0) + m.qty);
  }
  for (const [tag, qty] of panelTotals) {
    const own = counts.filter((c) => c.tag === tag && c.condition === "new");
    const n = own.some((c) => c.total === null)
      ? null
      : own.length
        ? own.reduce((a, c) => a + (c.total ?? 0), 0)
        : undefined;
    if (n !== qty)
      flag({
        severity: "review",
        topic: "Panel schedule",
        message: `Type ${tag}: panelboard schedules list ${qty}, the lighting plans give ${n ?? "no count"}.`,
        sheet: null,
        fileName: null,
        page: null,
      });
  }
  for (const s of sheets.filter(
    (x) =>
      issueStatus(x) === "current" &&
      x.supersedes.length &&
      planKinds.includes(x.kind as never),
  )) {
    const newer = tagHits(pageOf(pages, s) ?? emptyPage(), scheduleTags).filter(
      (h) => !h.excluded,
    ).length;
    for (const old of sheets.filter(
      (o) =>
        o.superseded &&
        o.sheet === s.sheet &&
        (o.building ?? null) === (s.building ?? null),
    )) {
      const op = pageOf(pages, old);
      if (!op) continue;
      const older = tagHits(op, scheduleTags).filter((h) => !h.excluded).length;
      if (older !== newer) {
        const msg = `${s.issue} changed the tag count on ${s.sheet} from ${older} to ${newer}.`;
        log.push(msg);
        flag({
          severity: "info",
          topic: "Addendum change",
          message: msg,
          sheet: s.sheet,
          fileName: s.fileName,
          page: s.page,
        });
      }
    }
  }

  // ── estimate lines ────────────────────────────────────────────────────
  for (const g of groups)
    if (!g.viewScope) {
      const vs = scopeAt(g.fileSha, g.page, g.boxes[0] ?? null);
      g.viewScope = vs.label;
      g.viewScopeWhy = vs.why;
    }
  const lines = buildLines(groups, defByKey, plans, unknownSheets);
  for (const l of lines)
    if (l.flag)
      flag({
        severity: l.qty === null ? "blocker" : "review",
        topic: "Line item",
        message: `${l.description} ${l.flag}`,
        sheet: l.dwg || null,
        fileName: null,
        page: null,
      });
  const remain = counts.filter((c) => c.condition === "remain");
  if (remain.length)
    flag({
      severity: "info",
      topic: "Existing to remain",
      message: `Existing to remain (reported, not priced): ${remain.map((c) => `${c.building ? `${c.building} ` : ""}${c.tag} × ${c.total ?? "?"}`).join(", ")}.`,
      sheet: null,
      fileName: null,
      page: null,
    });

  return {
    builtAt: new Date().toISOString(),
    nativeTagVersion: NATIVE_TAG_VERSION,
    nativeTagEvidence: plans
      .filter((s) => issueStatus(s) === "current")
      .flatMap((s) =>
        (pageOf(pages, s)?.nativeTags ?? []).map((n) => ({
          sheet: s.sheet,
          fileName: s.fileName,
          page: s.page,
          tag: n.tag,
          definitionKey:
            n.excluded === null ? defKeyFor(s.building ?? null, n.tag) : null,
          box: n.box,
          method: n.method,
          counted:
            n.excluded === null &&
            !(hitsBySheet.get(s.sheet) ?? []).some(
              (h) => h.box === n.box && h.excluded,
            ),
          reason:
            n.excluded ??
            (hitsBySheet.get(s.sheet) ?? []).find(
              (h) => h.box === n.box && h.excluded,
            )?.excluded ??
            null,
          review: n.review,
        })),
      ),
    header: projectHeader(pages, input.projectName),
    sheets,
    fixtureTypes,
    groups,
    counts,
    lines,
    flags,
    log,
    operations,
    decisions: decisionLog,
    observations,
    coverage: packageCoverage(input.files, pages, sheets),
  };
}

/**
 * Pairs the two views of one relocation/reinstall (removals plan = source,
 * lighting plan = destination) only on physical correspondence: same
 * building, same area, compatible tag, and the same position. One clear
 * match merges (counted once, on the removals plan). Several candidates, or
 * a same-building marker elsewhere, is uncertain: both are kept and flagged.
 */
export function linkRelocations(
  raw: { s: SheetIssue; hit: TagHit; condition: FixtureCondition }[],
  flag: (f: Omit<ReviewFlag, "id">) => void,
) {
  const operations: RelocationOperation[] = [];
  const dropped = new Set<(typeof raw)[number]>();
  const linkedSource = new Set<(typeof raw)[number]>();
  const view = (r: (typeof raw)[number]) => ({
    sheet: r.s.sheet,
    page: r.s.page,
    fileSha: r.s.fileSha,
    box: r.hit.box,
  });
  const tagOk = (a: string, b: string) =>
    a === b || a === UNTAGGED || b === UNTAGGED;
  const pass = (
    conds: FixtureCondition[],
    destKind: "lighting_plan" | "removal_plan",
    srcKind: "lighting_plan" | "removal_plan",
  ) => {
    for (const d of raw) {
      if (!conds.includes(d.condition) || d.s.kind !== destKind) continue;
      const sameBuilding = raw.filter(
        (r) =>
          r.s.kind === srcKind &&
          r.condition === d.condition &&
          (r.s.building ?? null) === (d.s.building ?? null) &&
          tagOk(r.hit.tag, d.hit.tag),
      );
      const matches = sameBuilding.filter(
        (r) =>
          !linkedSource.has(r) &&
          regionOf(r.s.title) === regionOf(d.s.title) &&
          distance(r.hit.box, d.hit.box) < LINK_RADIUS,
      );
      const id = `op${operations.length + 1}`;
      const tag =
        d.hit.tag === UNTAGGED && matches[0] ? matches[0].hit.tag : d.hit.tag;
      if (matches.length === 1) {
        const src = matches[0];
        linkedSource.add(src);
        dropped.add(d);
        d.hit.excluded =
          d.condition === "remain"
            ? "Existing to remain — same fixture as on the other plan"
            : "Reinstall location — same operation as on the removals plan";
        operations.push({
          id,
          building: d.s.building ?? null,
          tag,
          condition: d.condition,
          source: view(srcKind === "removal_plan" ? src : d),
          destination: view(srcKind === "removal_plan" ? d : src),
          decision: "merged",
          evidence: `Same building, area "${regionOf(d.s.title)}", compatible tag and position (within ${LINK_RADIUS}) on ${src.s.sheet} and ${d.s.sheet}.`,
        });
      } else if (matches.length > 1 || sameBuilding.length) {
        operations.push({
          id,
          building: d.s.building ?? null,
          tag,
          condition: d.condition,
          source: null,
          destination: view(d),
          decision: "kept_both_uncertain",
          evidence:
            matches.length > 1
              ? `${matches.length} candidate source markers at this position; not merged.`
              : `Same-building ${d.condition} marker(s) on ${[...new Set(sameBuilding.map((r) => r.s.sheet))].join(", ")} but not at the same position; not merged.`,
        });
        flag({
          severity: "review",
          topic: "Possible duplicate relocation",
          message: `${d.hit.tag} (${d.condition}) on ${d.s.sheet}: may be the same fixture as a marker on the removals plan, but the correspondence is not certain. Both were kept — confirm and correct the count.`,
          sheet: d.s.sheet,
          fileName: d.s.fileName,
          page: d.s.page,
        });
      }
    }
  };
  pass(["reinstall", "relocate"], "lighting_plan", "removal_plan");
  pass(["remain"], "removal_plan", "lighting_plan");
  for (const r of raw)
    if (
      (r.condition === "reinstall" || r.condition === "relocate") &&
      r.s.kind === "removal_plan" &&
      !linkedSource.has(r)
    )
      operations.push({
        id: `op${operations.length + 1}`,
        building: r.s.building ?? null,
        tag: r.hit.tag,
        condition: r.condition,
        source: view(r),
        destination: null,
        decision: "single_view",
        evidence: `Shown only on ${r.s.sheet}.`,
      });
  return { kept: raw.filter((r) => !dropped.has(r)), operations };
}

function emptyPage(): PageRecord {
  return {
    fileSha: "",
    fileName: "",
    fileKind: "drawings",
    addendumNo: null,
    page: 0,
    hasText: false,
    sheet: null,
    title: null,
    kind: "unknown",
    indexSource: "none",
    tokens: [],
    excludedRegions: [],
    markers: [],
    schedule: null,
    abbreviations: {},
    facts: {},
    panelMentions: [],
    vision: null,
    visionError: null,
  };
}

export function buildLines(
  groups: CountGroup[],
  defByKey: Map<string, FixtureType>,
  plans: SheetIssue[],
  unknownSheets: Set<string>,
): LightingLine[] {
  const orderedOf = (kind: string) =>
    plans
      .filter((p) => p.kind === kind)
      .map((p) => p.sheet)
      .sort(compareSheets);
  const removalOrder = orderedOf("removal_plan");
  const lightingOrder = orderedOf("lighting_plan");
  const unknownOf = (kind: string, building: string | null | undefined) =>
    plans
      .filter(
        (p) =>
          p.kind === kind &&
          unknownSheets.has(p.sheet) &&
          (building === undefined || (p.building ?? null) === building),
      )
      .map((p) => p.sheet);

  const sum = (gs: CountGroup[]) =>
    gs.some((g) => g.qty === null)
      ? null
      : gs.reduce((a, g) => a + (g.qty ?? 0), 0);

  const lines: LightingLine[] = [];
  const agg = (
    kind: LightingLine["kind"],
    key: string,
    description: string,
    gs: CountGroup[],
    planKind: "removal_plan" | "lighting_plan",
    building: string | null,
    definition: DefinitionRef | null,
  ) => {
    const unknown = unknownOf(planKind, building);
    if (!gs.length && !(kind === "remove" && unknown.length)) return null;
    const qty = sum(gs);
    const order = planKind === "removal_plan" ? removalOrder : lightingOrder;
    const partial =
      unknown.length && kind !== "new"
        ? `Partial: excludes unread sheet(s) ${unknown.join(", ")}.`
        : "";
    const line: LightingLine = {
      key,
      kind,
      dwg: dwgRange(
        gs.map((g) => g.sheet),
        order,
      ),
      details: partial,
      description,
      qty: gs.length ? qty : null,
      unit: "EA",
      materialRate: null,
      laborHours: 0,
      flag:
        qty === null || !gs.length
          ? "Quantity unknown — see Review."
          : partial ||
            (gs.some((g) => g.basis === "vision")
              ? "Includes picture-reader counts — check."
              : null),
      groupIds: gs.map((g) => g.id),
      building,
      definition,
    };
    lines.push(line);
    return line;
  };

  const track = (g: CountGroup) =>
    g.tag === TRACK_HEAD ||
    isTrackHead(g.definitionKey ? defByKey.get(g.definitionKey) : undefined);
  const buildings = [
    ...new Set([
      ...groups.map((g) => g.building ?? null),
      ...plans.map((p) => p.building ?? null),
    ]),
  ].sort((a, b) => (a ?? "").localeCompare(b ?? ""));
  const multi = buildings.length > 1;
  const bk = (b: string | null) => b ?? "-";
  const bTxt = (b: string | null) =>
    multi ? ` (${b ?? "building not identified"})` : "";
  for (const b of buildings) {
    const mine = groups.filter((g) => (g.building ?? null) === b);
    agg(
      "remove",
      b ? `remove:${b}` : "remove",
      `Remove Existing Lighting Fixture${bTxt(b)}.`,
      mine.filter((g) => g.condition === "remove" && !track(g)),
      "removal_plan",
      b,
      null,
    );
    agg(
      "reinstall",
      b ? `reinstall:${b}` : "reinstall",
      `Remove And Reinstall Existing Lighting Fixture${bTxt(b)}.`,
      mine.filter((g) => g.condition === "reinstall"),
      "removal_plan",
      b,
      null,
    );
    agg(
      "relocate",
      b ? `relocate:${b}` : "relocate",
      `Relocate Existing Lighting Fixture${bTxt(b)}.`,
      mine.filter((g) => g.condition === "relocate"),
      "removal_plan",
      b,
      null,
    );
    agg(
      "track_head_remove",
      b ? `track_head_remove:${b}` : "track_head_remove",
      `Remove Existing Lighting Track Head${bTxt(b)}.`,
      mine.filter((g) => g.condition === "remove" && track(g)),
      "removal_plan",
      b,
      null,
    );
    const newKeys = [
      ...new Set(
        mine
          .filter((g) => g.condition === "new")
          .map((g) => g.definitionKey ?? `unresolved:${g.tag}`),
      ),
    ].sort((x, y) => x.localeCompare(y, "en", { numeric: true }));
    for (const dk of newKeys) {
      const t = defByKey.get(dk);
      const gs = mine.filter(
        (g) =>
          g.condition === "new" &&
          (g.definitionKey ?? `unresolved:${g.tag}`) === dk,
      );
      const tag = gs[0].tag;
      const def = t ? definitionRef(t) : null;
      const spec = def
        ? [def.manufacturer, def.model].filter(Boolean).join(" ")
        : "";
      const l = agg(
        "new",
        `new:${def ? def.key : `unresolved:${bk(b)}:${tag}`}`,
        def
          ? `Furnish And Install New Lighting Fixture ${tag}${t?.description ? ` - ${shortDescription(t.description)}` : ""}${spec ? ` (${spec})` : ""}${bTxt(b)}.`
          : `Furnish And Install New Lighting Fixture ${tag} — definition unresolved${bTxt(b)}.`,
        gs,
        "lighting_plan",
        b,
        def,
      );
      if (l) {
        const unknown = unknownOf("lighting_plan", b);
        l.details = unknown.length
          ? `Partial: excludes unread sheet(s) ${unknown.join(", ")}.`
          : "";
        l.flag = [
          def
            ? "Supply priced by quotation."
            : "Definition unresolved for this building — not priced as any product.",
          unknown.length ? l.details : "",
          gs.some((g) => g.basis === "vision")
            ? "Includes picture-reader counts."
            : "",
          gs.some((g) => g.qty === null)
            ? "Quantity unknown — see Review."
            : "",
        ]
          .filter(Boolean)
          .join(" ");
      }
    }
  }
  return lines;
}

/** Applies the settings' default rates to the lines (material/labour). */
export function pricedLines(
  lines: LightingLine[],
  settings: LightingSettings,
): LightingLine[] {
  return lines
    .filter((l) => settings.includeNewFixtures || l.kind !== "new")
    .map((l) => ({
      ...l,
      materialRate: l.kind === "new" ? null : settings.rates[l.kind].material,
      laborHours: settings.rates[l.kind].labor,
    }));
}

function projectHeader(
  pages: PageRecord[],
  projectName: string | null,
): ProjectHeader {
  const h: ProjectHeader = {
    projectName: null,
    owner: null,
    architect: null,
    bidDate: null,
    projectId: null,
    address: null,
    city: null,
    state: null,
    postalCode: null,
    sources: {},
  };
  const sorted = [...pages].sort(
    (a, b) =>
      Number(a.fileKind !== "drawings") - Number(b.fileKind !== "drawings") ||
      a.page - b.page,
  );
  for (const p of sorted) {
    for (const k of [
      "projectName",
      "owner",
      "architect",
      "bidDate",
      "projectId",
      "address",
      "city",
      "state",
      "postalCode",
    ] as const) {
      if (!h[k] && p.facts[k]) {
        h[k] = p.facts[k];
        h.sources[k] = `${p.fileName} p.${p.page}`;
      }
    }
  }
  if (!h.projectName) {
    const cover = sorted.find((p) => p.facts.coverTitle);
    if (cover) {
      h.projectName = cover.facts.coverTitle;
      h.sources.projectName = `${cover.fileName} p.${cover.page} (cover title)`;
    }
  }
  if (!h.projectName && projectName) {
    h.projectName = projectName;
    h.sources.projectName = "Project record";
  }
  return h;
}

/** Schedule types plus rows for fixtures counted without a type tag. */
export function typesWithPseudo(result: LightingResult): FixtureType[] {
  const extra = [
    ...new Set(
      result.counts
        .map((c) => c.tag)
        .filter((tag) => !result.fixtureTypes.some((t) => t.tag === tag)),
    ),
  ].map(
    (tag): FixtureType => ({
      tag,
      description: PSEUDO_TAG_LABEL[tag] ?? "Not on the fixture schedule",
      manufacturer: null,
      model: null,
      mounting: null,
      voltage: null,
      wattage: null,
      notes: null,
      statedQty: null,
      box: null,
      family: "—",
      sourceSheet: "Plans",
      sourceIssue: "—",
    }),
  );
  return [...result.fixtureTypes, ...extra];
}
