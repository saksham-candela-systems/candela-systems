/**
 * Quantities the drawings STATE (device tables, "PROVIDE (13) …" notes),
 * alternate scope of views, and reconciliation of stated vs counted
 * quantities without adding both representations of the same devices.
 */

export type Scope =
  | { kind: "base" }
  | {
      kind: "alternate";
      id: string;
      semantics: "add" | "deduct" | "add_deduct" | "unknown";
    };

export type Observation = {
  id: string;
  sheetKey: string;
  page: number;
  view: string;
  scope: Scope;
  system: string;
  type: string;
  description: string;
  quantity: number | null;
  unit: string;
  basis: "stated_table" | "stated_note" | "counted" | "schedule";
  action: "new" | "remove" | "relocate" | "reinstall" | "reuse" | "existing";
  source: string;
  /** Position of the stated cell/note on the page (normalised view space). */
  box?: { x: number; y: number; w: number; h: number } | null;
};

// ─── alternates ────────────────────────────────────────────────────────────

/** Alternate named in a view title or scope note: "ALT #EC-1", "ALTERNATE NO.1". */
export function scopeOf(
  text: string,
  semantics: Record<string, Scope & { kind: "alternate" }> = {},
): Scope {
  const t = text.toUpperCase();
  const ec =
    /\bALT(?:ERNATE)?\.?\s*#?\s*(EC-\d+)\b/.exec(t) ?? /\b(EC-\d+)\b/.exec(t);
  if (ec)
    return (
      semantics[ec[1]] ?? { kind: "alternate", id: ec[1], semantics: "unknown" }
    );
  const no = /\bALTERNATE\s*(?:NO\.?|#)\s*(\d+)\b/.exec(t);
  if (no) {
    const id = `ALT-${no[1]}`;
    return semantics[id] ?? { kind: "alternate", id, semantics: "unknown" };
  }
  return { kind: "base" };
}

export function scopeKey(s: Scope): string {
  return s.kind === "base" ? "BASE" : s.id;
}

// ─── stated quantity tables ───────────────────────────────────────────────

const SECURITY =
  /CARD READER|DOOR CONTACT|CAMERA|PIR|MOTION|PIM|ACCESS NODE|INTERCOM/i;
const AV = /DISPLAY|PROJECTOR|TELEVISION|SCREEN/i;

export function systemOf(description: string): string {
  if (SECURITY.test(description)) return "security";
  if (AV.test(description)) return "audiovisual";
  if (/CAT ?6|DATA|TEL|WIRELESS|WAP/i.test(description)) return "telecom";
  return "electrical";
}

/** Normalized device type for reconciliation with counted plan symbols. */
export function normalizeType(description: string): string {
  const d = description.toUpperCase();
  if (/CARD READER/.test(d)) return "card_reader";
  if (/DOOR CONTACT/.test(d)) return "door_contact";
  if (/180/.test(d) && /CAMERA/.test(d)) return "camera_180";
  if (/270/.test(d) && /CAMERA/.test(d)) return "camera_270";
  if (/(90|DOME)/.test(d) && /CAMERA/.test(d)) return "camera_90";
  if (/\bPIR\b|PASSIVE INFRARED/.test(d)) return "pir";
  if (/MOTION DETECTOR/.test(d)) return "motion_detector";
  if (/PIM|ACCESS NODE/.test(d)) return "pim_node";
  if (/INTERCOM/.test(d)) return "video_intercom";
  if (/WIRELESS|WAP/.test(d)) return "wap";
  if (/PROJECTOR SCREEN|SCREEN/.test(d)) return "projector_screen";
  if (/PROJECTOR/.test(d)) return "cat6x2_projector";
  if (/INTERACTIVE DISPLAY.*SFF/.test(d)) return "interactive_display_sff";
  if (/INTERACTIVE DISPLAY/.test(d)) return "interactive_display";
  if (/MOBILE DISPLAY.*SFF/.test(d)) return "mobile_display_sff";
  if (/MOBILE DISPLAY/.test(d)) return "mobile_display";
  if (/TELEVISION/.test(d)) return "tv_outlet";
  if (/TEL\/?DATA/.test(d)) return "tel_data_cat6x2";
  if (/SINGLE CAT ?6/.test(d)) return "cat6_single";
  if (/CAT ?6\s*X\s*2/.test(d)) return "cat6x2";
  return d
    .replace(/[^A-Z0-9]+/g, "_")
    .replace(/^_|_$/g, "")
    .toLowerCase();
}

/**
 * Parses "<description> <n> Count" rows from a quantity table's text lines.
 * One line may hold rows of two side-by-side tables; a quantity whose
 * description sits on the neighbouring line is passed in `orphans`.
 */
export function parseQuantityTable(
  lines: string[],
  ctx: { sheetKey: string; page: number; view: string; scope: Scope },
): Observation[] {
  const out: Observation[] = [];
  let n = 0;
  for (const raw of lines) {
    for (const seg of raw.split(/\bCount\b/i).slice(0, -1)) {
      const m = /^(.*?)\s+(\d+)\s*$/.exec(seg.trim());
      if (!m) continue;
      const description = m[1]
        .replace(/^.*?\b(Unit|Remarks)\b\s*/i, "")
        .replace(
          /^(?:(?:[A-Z0-9]{1,4}|\d+)\s+)+(?=[A-Z][a-z]|Cat|Tel|PIR|PIM)/,
          "",
        )
        .trim();
      if (!/[A-Za-z]{3}/.test(description)) continue;
      out.push({
        id: `${ctx.sheetKey}:p${ctx.page}:tbl:${n++}`,
        sheetKey: ctx.sheetKey,
        page: ctx.page,
        view: ctx.view,
        scope: ctx.scope,
        system: systemOf(description),
        type: normalizeType(description),
        description,
        quantity: Number(m[2]),
        unit: "EA",
        basis: "stated_table",
        action: "new",
        source: `${ctx.sheetKey} p${ctx.page} quantity table: "${description} ${m[2]} Count"`,
      });
    }
  }
  return out;
}

/** "PROVIDE (13) CHROMA Q COLOR FORCE 72" FIXTURES @720W" → stated note observations. */
export function parseProvideNotes(
  text: string,
  ctx: {
    sheetKey: string;
    page: number;
    view: string;
    scope: Scope;
    system: string;
  },
): Observation[] {
  const flat = text.replace(/\s+/g, " ");
  const out: Observation[] = [];
  const re =
    /\b(PROVIDE|DEMOLISH|REMOVE|RELOCATE|REINSTALL)\s+(?:[A-Z]+\s+)?\((\d+)\)\s+([^()]{4,90}?)(?=\s+(?:PROVIDE|DEMOLISH|REMOVE|REFER|COORDINATE|\d\.\))|[.;]|$)/gi;
  let n = 0;
  for (const m of flat.matchAll(re)) {
    const verb = m[1].toUpperCase();
    const description = m[3].trim();
    out.push({
      id: `${ctx.sheetKey}:p${ctx.page}:note:${n++}`,
      sheetKey: ctx.sheetKey,
      page: ctx.page,
      view: ctx.view,
      scope: ctx.scope,
      system: ctx.system,
      type: normalizeType(description),
      description,
      quantity: Number(m[2]),
      unit: "EA",
      basis: "stated_note",
      action:
        verb === "PROVIDE"
          ? "new"
          : verb === "RELOCATE"
            ? "relocate"
            : verb === "REINSTALL"
              ? "reinstall"
              : "remove",
      source: `${ctx.sheetKey} p${ctx.page} note: "${m[0].trim()}"`,
    });
  }
  return out;
}

// ─── reconciliation ───────────────────────────────────────────────────────

export type Reconciled = {
  key: string;
  type: string;
  scope: string;
  quantity: number | null;
  basis: "stated" | "counted" | "stated_and_counted";
  used: string[];
  /** Observations represented by `used` and therefore not added again. */
  excluded: { id: string; representedBy: string[] }[];
  variance: { stated: number; counted: number } | null;
};

/**
 * Per (building, scope, type, action): a stated quantity is authoritative for
 * the area it covers; plan counts of the same devices are linked as checks,
 * not added. Differences are kept with both numbers.
 */
export function reconcile(
  obs: Observation[],
  building: (o: Observation) => string,
): Reconciled[] {
  const groups = new Map<string, Observation[]>();
  for (const o of obs) {
    const k = [building(o), scopeKey(o.scope), o.type, o.action].join("|");
    groups.set(k, [...(groups.get(k) ?? []), o]);
  }
  const out: Reconciled[] = [];
  for (const [key, g] of groups) {
    const stated = g.filter(
      (o) => o.basis === "stated_table" || o.basis === "stated_note",
    );
    const counted = g.filter(
      (o) => o.basis === "counted" || o.basis === "schedule",
    );
    const sum = (xs: Observation[]) =>
      xs.some((x) => x.quantity === null)
        ? null
        : xs.reduce((a, x) => a + (x.quantity ?? 0), 0);
    const s = sum(stated);
    const c = sum(counted);
    if (stated.length) {
      out.push({
        key,
        type: g[0].type,
        scope: scopeKey(g[0].scope),
        quantity: s,
        basis: counted.length ? "stated_and_counted" : "stated",
        used: stated.map((x) => x.id),
        excluded: counted.map((x) => ({
          id: x.id,
          representedBy: stated.map((y) => y.id),
        })),
        variance:
          counted.length && s !== null && c !== null && s !== c
            ? { stated: s, counted: c }
            : null,
      });
    } else {
      out.push({
        key,
        type: g[0].type,
        scope: scopeKey(g[0].scope),
        quantity: c,
        basis: "counted",
        used: counted.map((x) => x.id),
        excluded: [],
        variance: null,
      });
    }
  }
  return out;
}

type PosItem = {
  str: string;
  box: { x: number; y: number; w: number; h: number };
};

/**
 * Positional reading of "Description | Quantity | Count" tables from the
 * text layer. Works per "Count" cell, so two tables printed side by side —
 * whose rows sit at slightly different heights — never mix.
 */
export function quantityTableFromItems(
  items: PosItem[],
  ctx: { sheetKey: string; page: number; view: string; scope: Scope },
): Observation[] {
  const cy = (i: PosItem) => i.box.y + i.box.h / 2;
  const sameRow = (a: PosItem, b: PosItem) =>
    Math.abs(cy(a) - cy(b)) < Math.max(a.box.h, b.box.h) * 0.6;
  const lines: string[] = [];
  const boxes: PosItem["box"][] = [];
  items = items.filter((i) => i.str.trim());
  for (const c of items.filter((i) => /^Count$/i.test(i.str.trim()))) {
    const left = items
      .filter(
        (o) => o !== c && sameRow(o, c) && o.box.x + o.box.w <= c.box.x + 0.001,
      )
      .sort((a, b) => b.box.x - a.box.x);
    const q = left[0];
    if (
      !q ||
      !/^\d+$/.test(q.str.trim()) ||
      c.box.x - (q.box.x + q.box.w) > 0.03
    )
      continue;
    const desc: string[] = [];
    let edge = q.box.x;
    for (const o of left.slice(1)) {
      if (
        edge - (o.box.x + o.box.w) > 0.03 ||
        /^Count$|^Unit$|^Quantity$/i.test(o.str.trim())
      )
        break;
      desc.unshift(o.str.trim());
      edge = o.box.x;
    }
    if (!desc.length) {
      // description printed on its own line, level with the quantity cell
      const near = items
        .filter(
          (o) =>
            o.box.x + o.box.w <= q.box.x &&
            q.box.x - (o.box.x + o.box.w) < 0.09 &&
            Math.abs(cy(o) - cy(q)) < 0.006 &&
            /[A-Za-z]{3}/.test(o.str),
        )
        .sort((a, b) => b.box.x - a.box.x)[0];
      if (near) desc.push(near.str.trim());
    }
    if (desc.length) {
      lines.push(`${desc.join(" ")} ${q.str.trim()} Count`);
      boxes.push(q.box);
    }
  }
  // Parsed line by line so each observation keeps its table-cell position.
  const out: Observation[] = [];
  lines.forEach((l, i) => {
    for (const o of parseQuantityTable([l], ctx))
      out.push({
        ...o,
        id: `${ctx.sheetKey}:p${ctx.page}:tbl:${out.length}`,
        box: boxes[i],
      });
  });
  return out;
}
