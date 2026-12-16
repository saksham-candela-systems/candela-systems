/**
 * src/lib/documentHeader.ts
 *
 * The block in the top-left of the quote — as an editable list of lines.
 *
 * Why this exists: that block used to be six fixed columns (`company_name`,
 * `company_address_line1/2`, `company_phone`, `company_email`,
 * `company_website`) hand-written into three renderers. One of those values —
 * a shared `estimating@` mailbox that does not exist — took two emails and a
 * phone call to get changed, because "delete a line" was a code change. It
 * isn't code any more: the header is an ordered list of rows the customer
 * adds, renames, reorders, hides and deletes themselves.
 *
 * Two storage slots, same shape:
 *   - `pricing_settings.header_fields` — the workspace default.
 *   - `quotes.header_fields`          — this quote only. Null = use the
 *     workspace default. ("Whoever's sending the quote should probably put
 *     their email down" — a quote is allowed to differ.)
 *
 * The block is painted by FOUR renderers (the on-screen quote document, the
 * on-screen Proposal Summary which doubles as the summary preview, and
 * `buildQuotePdf` for both downloads). They all call `resolveHeaderFields`
 * and paint exactly what comes back — no renderer knows a field name, so they
 * cannot drift apart and a renamed row cannot lose its styling.
 *
 * Mirrors the API of `@/lib/summaryOptions`: a default, a forgiving parse, a
 * serialize, and one resolver.
 */

export type HeaderFieldKind = "text" | "token";

export type HeaderField = {
  /**
   * Stable and generated — never derived from the label. Renaming a row must
   * not break a per-quote override or the mapping back to the legacy columns.
   */
  id: string;
  /** What the row is called in the editor. Never printed on the document. */
  label: string;
  /**
   * Literal text (`kind: "text"`), or a template resolved against the quote
   * at render time (`kind: "token"`), e.g. `{{estimator.email}}`.
   */
  value: string;
  visible: boolean;
  kind: HeaderFieldKind;
};

/** One printable line: the row it came from, and the text to paint. */
export type HeaderLine = { id: string; text: string };

/**
 * Deliberately generous — it exists to stop a runaway write, not to ration
 * lines. Six is what the real estimate uses.
 */
export const MAX_HEADER_FIELDS = 12;

const MAX_LABEL_LENGTH = 60;
const MAX_VALUE_LENGTH = 160;

// ─────────────────────────────────────────────────────────────────────────────
// Tokens
//
// Everything a header line can pull off the quote, as a registry of
// token → resolver. Adding a token later is one entry here (plus its copy
// below) and it appears in the picker, resolves in all four renderers and
// needs no renderer change.
// ─────────────────────────────────────────────────────────────────────────────

/** What a token is resolved against. Every field is optional on purpose. */
export type HeaderContext = {
  /** `quotes.estimator_email` — the person who wrote this estimate. */
  estimatorEmail?: string | null;
  /** `quotes.estimator_name`. */
  estimatorName?: string | null;
  /** `quotes.quote_number`. */
  quoteNumber?: string | null;
  /** `projects.customer`. */
  customer?: string | null;
};

type HeaderTokenResolver = (
  context: HeaderContext,
) => string | null | undefined;

const TOKEN_RESOLVERS: Record<string, HeaderTokenResolver> = {
  "estimator.email": (c) => c.estimatorEmail,
  "estimator.name": (c) => c.estimatorName,
  "quote.number": (c) => c.quoteNumber,
  "project.customer": (c) => c.customer,
};

/** The picker in the editor, so the copy can't drift from the resolvers. */
export const HEADER_TOKENS: {
  token: string;
  /** Wrapped ready to drop into a value. */
  template: string;
  label: string;
  hint: string;
}[] = [
  {
    token: "estimator.email",
    template: "{{estimator.email}}",
    label: "Estimator email",
    hint: "The email of whoever created this quote.",
  },
  {
    token: "estimator.name",
    template: "{{estimator.name}}",
    label: "Estimator name",
    hint: "The name of whoever created this quote.",
  },
  {
    token: "quote.number",
    template: "{{quote.number}}",
    label: "Quote number",
    hint: "This quote's reference number.",
  },
  {
    token: "project.customer",
    template: "{{project.customer}}",
    label: "Customer name",
    hint: "The customer this quote is addressed to.",
  },
];

const TOKEN_PATTERN = /\{\{\s*([\w.]+)\s*\}\}/g;

export function isHeaderToken(token: string): boolean {
  return Object.hasOwn(TOKEN_RESOLVERS, token);
}

/**
 * Substitutes every `{{token}}` in a template.
 *
 * An unknown token resolves to empty rather than printing `{{whatever}}` on a
 * document a customer reads — and because an empty line is dropped, a row
 * whose only content was that token simply disappears.
 */
function resolveTemplate(template: string, context: HeaderContext): string {
  return template.replace(TOKEN_PATTERN, (_match, token: string) => {
    const resolver = TOKEN_RESOLVERS[token];
    if (!resolver) return "";
    return (resolver(context) ?? "").trim();
  });
}

// ─────────────────────────────────────────────────────────────────────────────
// The default
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Ids for the six rows the workspace starts with.
 *
 * Fixed strings rather than random ones so the migration's seed, this default
 * and `HEADER_FIELD_COLUMN` all agree, and so the legacy `company_*` columns
 * can keep being written from the row they came from.
 */
export const HEADER_FIELD_IDS = {
  name: "hf_company_name",
  addressLine1: "hf_address_line1",
  addressLine2: "hf_address_line2",
  phone: "hf_phone",
  estimatorEmail: "hf_estimator_email",
  website: "hf_website",
} as const;

/**
 * The block as the customer's real Estimate 8703 prints it, top to bottom.
 *
 * Note what is NOT here: a row for `company_email`. That column is the From
 * address for emailed quotes and is never printed, so the dead `estimating@`
 * mailbox is gone from the document without anyone having to delete it.
 *
 * The email row is a TOKEN: on 8703 it resolves to the estimator's own
 * address (a person, not a shared mailbox), and a quote with no estimator
 * email simply drops the line.
 */
export const DEFAULT_HEADER_FIELDS: HeaderField[] = [
  {
    id: HEADER_FIELD_IDS.name,
    label: "Company name",
    value: "Candela Systems",
    visible: true,
    kind: "text",
  },
  {
    id: HEADER_FIELD_IDS.addressLine1,
    label: "Street address",
    value: "4555 N. Elston Avenue",
    visible: true,
    kind: "text",
  },
  {
    id: HEADER_FIELD_IDS.addressLine2,
    label: "City, state and ZIP",
    value: "Chicago, IL 60630",
    visible: true,
    kind: "text",
  },
  {
    id: HEADER_FIELD_IDS.phone,
    label: "Phone",
    value: "(773) 794-1150",
    visible: true,
    kind: "text",
  },
  {
    id: HEADER_FIELD_IDS.estimatorEmail,
    label: "Estimator email",
    value: "{{estimator.email}}",
    visible: true,
    kind: "token",
  },
  {
    id: HEADER_FIELD_IDS.website,
    label: "Website",
    value: "www.candelasystems.com",
    visible: true,
    kind: "text",
  },
];

/**
 * Which legacy `pricing_settings` column a default row maps to.
 *
 * Those columns are no longer what the header renders from, but other code
 * still reads them, so saving the workspace header keeps writing them for the
 * rows that map cleanly. They are the seed and the fallback now, not the
 * source. A row that was added, or one that has been deleted, maps to nothing
 * and leaves its column untouched.
 */
export type HeaderLegacyColumn =
  | "companyName"
  | "companyAddressLine1"
  | "companyAddressLine2"
  | "companyPhone"
  | "companyWebsite";

export const HEADER_FIELD_COLUMN: Record<string, HeaderLegacyColumn> = {
  [HEADER_FIELD_IDS.name]: "companyName",
  [HEADER_FIELD_IDS.addressLine1]: "companyAddressLine1",
  [HEADER_FIELD_IDS.addressLine2]: "companyAddressLine2",
  [HEADER_FIELD_IDS.phone]: "companyPhone",
  [HEADER_FIELD_IDS.website]: "companyWebsite",
};

export function defaultHeaderFields(): HeaderField[] {
  return DEFAULT_HEADER_FIELDS.map((field) => ({ ...field }));
}

/**
 * Current shape of the stored JSON.
 *
 * Version 1 was `{version, fields}`. Version 2 adds `layout` — the slot
 * binding below — in the SAME value, so a header is one thing to read, write,
 * override per quote and fall back on.
 */
const HEADER_FIELDS_VERSION = 2;

export function newHeaderFieldId(): string {
  return `hf-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
}

function cleanText(value: unknown, max: number): string {
  if (typeof value !== "string") return "";
  // Collapse whitespace: the header is one value per line, so a stray newline
  // pasted into a value would silently break the layout.
  return value.replace(/\s+/g, " ").trim().slice(0, max);
}

/**
 * Strict read of the stored JSON: `null` when it is absent or not a header
 * list at all.
 *
 * Kept separate from `parseHeaderFields` so a per-quote override that failed
 * to parse can fall back to the WORKSPACE header rather than jumping straight
 * to the built-in default — see `effectiveHeaderFields`.
 */
export function tryParseHeaderFields(
  raw: string | null | undefined,
): HeaderField[] | null {
  if (typeof raw !== "string" || !raw.trim()) return null;

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }

  // Either a bare array or the versioned envelope `serializeHeaderFields`
  // writes.
  const list = Array.isArray(parsed)
    ? parsed
    : parsed &&
        typeof parsed === "object" &&
        Array.isArray((parsed as Record<string, unknown>).fields)
      ? ((parsed as Record<string, unknown>).fields as unknown[])
      : null;
  if (!list) return null;

  const fields: HeaderField[] = [];
  const seen = new Set<string>();
  for (const entry of list.slice(0, MAX_HEADER_FIELDS)) {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) continue;
    const row = entry as Record<string, unknown>;
    const value = cleanText(row.value, MAX_VALUE_LENGTH);
    const label = cleanText(row.label, MAX_LABEL_LENGTH);
    // A row with neither a value nor a name is not a row.
    if (!value && !label) continue;
    let id =
      typeof row.id === "string" && row.id.trim()
        ? row.id.trim().slice(0, 64)
        : newHeaderFieldId();
    // Duplicated ids would make the editor edit two rows at once.
    while (seen.has(id)) id = newHeaderFieldId();
    seen.add(id);
    fields.push({
      id,
      label,
      value,
      // Anything other than an explicit `false` shows: for a document a
      // customer reads, "visible" is the safe direction.
      visible: row.visible !== false,
      kind: row.kind === "token" ? "token" : "text",
    });
  }

  // An empty list is a real choice (every row deleted), but an array that
  // contained nothing usable is malformed.
  if (fields.length === 0 && list.length > 0) return null;
  return fields;
}

/**
 * Reads the stored JSON back into a header list, falling back to the default.
 *
 * Forgiving on purpose: absent, unknown or malformed JSON reads as the
 * standard six-line block, so a settings row or a quote saved before this
 * feature existed prints exactly as it always did.
 */
export function parseHeaderFields(
  raw: string | null | undefined,
): HeaderField[] {
  return tryParseHeaderFields(raw) ?? defaultHeaderFields();
}

export function serializeHeaderFields(
  fields: HeaderField[],
  layout: HeaderLayout = DEFAULT_HEADER_LAYOUT,
): string {
  return JSON.stringify({
    version: HEADER_FIELDS_VERSION,
    fields: fields.slice(0, MAX_HEADER_FIELDS).map((field) => ({
      id: field.id,
      label: field.label,
      value: field.value,
      visible: field.visible,
      kind: field.kind,
    })),
    layout: serializableLayout(layout),
  });
}

/**
 * Which header a quote actually prints: its own override, else the
 * workspace default, else the built-in default.
 */
export function effectiveHeaderFields(
  workspaceRaw: string | null | undefined,
  quoteRaw?: string | null | undefined,
): HeaderField[] {
  return effectiveHeaderDocument(workspaceRaw, quoteRaw).fields;
}

/** Does this quote carry its own header, or is it following the workspace? */
export function hasHeaderOverride(raw: string | null | undefined): boolean {
  return tryParseHeaderFields(raw) !== null;
}

/**
 * The printable lines, in order.
 *
 * A hidden row, a row with no value and a row whose token resolves to nothing
 * all produce the same thing: no line. That is what makes a row "removable" —
 * empty and deleted behave identically, and neither leaves a gap in the
 * layout, because nothing downstream ever sees the row.
 */
export function resolveHeaderFields(
  fields: HeaderField[] | null | undefined,
  context: HeaderContext = {},
): HeaderLine[] {
  const lines: HeaderLine[] = [];
  for (const field of fields ?? []) {
    if (!field.visible) continue;
    const text =
      field.kind === "token"
        ? resolveTemplate(field.value, context).replace(/\s+/g, " ").trim()
        : field.value.trim();
    if (!text) continue;
    lines.push({ id: field.id, text });
  }
  return lines;
}

export function isDefaultHeaderFields(fields: HeaderField[]): boolean {
  return (
    serializeHeaderFields(fields) ===
    serializeHeaderFields(defaultHeaderFields())
  );
}

/** Moves one row up or down. Returns the same array when it can't move. */
export function moveHeaderField(
  fields: HeaderField[],
  index: number,
  direction: -1 | 1,
): HeaderField[] {
  const target = index + direction;
  if (index < 0 || index >= fields.length) return fields;
  if (target < 0 || target >= fields.length) return fields;
  const next = [...fields];
  const [row] = next.splice(index, 1);
  next.splice(target, 0, row);
  return next;
}

/**
 * A short plain-English note of how a header differs from the standard block
 * — used beside the "Customized for this quote" state.
 */
export function describeHeaderFields(fields: HeaderField[]): string {
  const printable = fields.filter((f) => f.visible && f.value.trim()).length;
  const hidden = fields.length - printable;
  const parts = [`${printable} line${printable === 1 ? "" : "s"}`];
  if (hidden > 0) parts.push(`${hidden} hidden`);
  return parts.join(" · ");
}

// ─────────────────────────────────────────────────────────────────────────────
// Slots and blocks
//
// Their real estimates carry a logo in the middle of the header, with a
// caption under it. The next ask is a footer logo, a signature image or a
// certification badge — so "where things go" is declared here as data and
// bound in Settings, never written into a renderer.
//
// The header is three slots, and each slot is an ORDERED LIST of blocks. A
// list, not one block, because Estimate 8703 puts the ILM mark in the centre
// with "This is not an invoice" in italics directly beneath it: a
// single-block slot simply cannot say that.
// ─────────────────────────────────────────────────────────────────────────────

export type HeaderSlotName = "left" | "center" | "right";

export const HEADER_SLOTS: HeaderSlotName[] = ["left", "center", "right"];

export const HEADER_SLOT_LABEL: Record<HeaderSlotName, string> = {
  left: "Left",
  center: "Centre",
  right: "Right",
};

/**
 * One thing painted in a slot.
 *
 * - `fields` — header lines. `fields: null` is the CATCH-ALL: every line not
 *   claimed by another block lands here, which is what keeps the line editor
 *   working untouched when a logo arrives. A line added in Settings appears
 *   without anybody binding it to a slot.
 * - `asset` — the image currently uploaded for that role (`branding_assets`).
 *   Nothing here says which image; the role says what it IS, and the upload
 *   decides what it looks like.
 * - `meta` — the QUOTE / # / Date / Valid until / Estimator column. Its
 *   contents differ between the quote and the summary, so each renderer
 *   supplies it; this block only says WHERE it goes.
 */
export type HeaderBlock =
  | { kind: "fields"; fields: string[] | null }
  | { kind: "asset"; role: string }
  | { kind: "meta" };

export type HeaderBlockKind = HeaderBlock["kind"];

export type HeaderLayout = Record<HeaderSlotName, HeaderBlock[]>;

/** Deliberately loose; a cap so a runaway write can't produce a huge header. */
export const MAX_BLOCKS_PER_SLOT = 6;

/**
 * Today's header, exactly: every line on the left, the meta column on the
 * right, nothing in the middle.
 *
 * This is the state every existing workspace is in, so an upgrade changes no
 * document until someone binds an asset to a slot.
 */
export const DEFAULT_HEADER_LAYOUT: HeaderLayout = {
  left: [{ kind: "fields", fields: null }],
  center: [],
  right: [{ kind: "meta" }],
};

export function defaultHeaderLayout(): HeaderLayout {
  return {
    left: [{ kind: "fields", fields: null }],
    center: [],
    right: [{ kind: "meta" }],
  };
}

/**
 * The image roles the app knows how to talk about.
 *
 * Adding one is an entry here (for the wording) plus an `asset` block in a
 * slot — a VALUE in `branding_assets.role`, not a migration and not a column.
 */
export const HEADER_LOGO_ROLE = "header_logo";

export const BRANDING_ROLES: {
  role: string;
  label: string;
  hint: string;
}[] = [
  {
    role: HEADER_LOGO_ROLE,
    label: "Header logo",
    hint: "Printed in the header of the quote, the one-page summary and both PDFs.",
  },
];

// ── Resolving a layout ───────────────────────────────────────────────────────

/** A block with its content worked out, ready to paint. */
export type ResolvedHeaderBlock =
  | { key: string; kind: "lines"; lines: HeaderLine[] }
  | { key: string; kind: "asset"; role: string }
  | { key: string; kind: "meta" };

export type ResolvedHeaderLayout = Record<
  HeaderSlotName,
  ResolvedHeaderBlock[]
>;

/** Every field id a non-catch-all block has claimed. */
function claimedFieldIds(layout: HeaderLayout): Set<string> {
  const claimed = new Set<string>();
  for (const slot of HEADER_SLOTS) {
    for (const block of layout[slot]) {
      if (block.kind === "fields" && block.fields) {
        for (const id of block.fields) claimed.add(id);
      }
    }
  }
  return claimed;
}

/**
 * What each slot paints, top to bottom.
 *
 * Every renderer — the quote document, the Proposal Summary and both PDFs —
 * calls this and then paints one component per block kind. A block that
 * resolves to nothing (no visible lines, an asset that isn't uploaded, a
 * second `meta`) is dropped here rather than in the renderers, so an unset
 * logo leaves no gap and no renderer needs a rule about it.
 */
export function resolveHeaderLayout(
  layout: HeaderLayout,
  fields: HeaderField[],
  context: HeaderContext = {},
  options: { hasAsset?: (role: string) => boolean } = {},
): ResolvedHeaderLayout {
  const resolved: ResolvedHeaderLayout = { left: [], center: [], right: [] };
  const claimed = claimedFieldIds(layout);
  const byId = new Map(fields.map((f) => [f.id, f]));
  let metaUsed = false;

  for (const slot of HEADER_SLOTS) {
    layout[slot].forEach((block, index) => {
      const key = `${slot}-${index}`;
      if (block.kind === "meta") {
        // One meta column per document; a stored duplicate is ignored rather
        // than printing the quote number twice.
        if (metaUsed) return;
        metaUsed = true;
        resolved[slot].push({ key, kind: "meta" });
        return;
      }
      if (block.kind === "asset") {
        if (options.hasAsset && !options.hasAsset(block.role)) return;
        resolved[slot].push({ key, kind: "asset", role: block.role });
        return;
      }
      // `fields: null` takes everything nobody claimed, in the order the
      // editor lists them; an explicit block takes its own ids, in the order
      // IT lists them, so a caption block controls its own reading order.
      const selection = block.fields
        ? block.fields
            .map((id) => byId.get(id))
            .filter((f): f is HeaderField => Boolean(f))
        : fields.filter((f) => !claimed.has(f.id));
      const lines = resolveHeaderFields(selection, context);
      if (lines.length === 0) return;
      resolved[slot].push({ key, kind: "lines", lines });
    });
  }

  return resolved;
}

/** True when nothing but the default binding is in play. */
export function isDefaultHeaderLayout(layout: HeaderLayout): boolean {
  return (
    JSON.stringify(serializableLayout(layout)) ===
    JSON.stringify(serializableLayout(DEFAULT_HEADER_LAYOUT))
  );
}

// ── Binding an asset to a slot (the Settings picker) ────────────────────────

/** Which slot this role is currently bound to, or null for "not shown". */
export function headerAssetSlot(
  layout: HeaderLayout,
  role: string,
): HeaderSlotName | null {
  for (const slot of HEADER_SLOTS) {
    if (layout[slot].some((b) => b.kind === "asset" && b.role === role))
      return slot;
  }
  return null;
}

/**
 * Moves a role's asset block to a slot, or removes it (`null`).
 *
 * The block goes FIRST in its slot, because that is what the customer's own
 * letterhead reads like — the mark on top, its caption underneath — and a
 * predictable position beats a clever one.
 */
export function setHeaderAssetSlot(
  layout: HeaderLayout,
  role: string,
  slot: HeaderSlotName | null,
): HeaderLayout {
  const next: HeaderLayout = {
    left: layout.left.filter((b) => !(b.kind === "asset" && b.role === role)),
    center: layout.center.filter(
      (b) => !(b.kind === "asset" && b.role === role),
    ),
    right: layout.right.filter((b) => !(b.kind === "asset" && b.role === role)),
  };
  if (slot) next[slot] = [{ kind: "asset", role }, ...next[slot]];
  return next;
}

// ── Reading and writing the layout ──────────────────────────────────────────

/** The shape written to storage: a catch-all block stores no `fields` key. */
function serializableLayout(layout: HeaderLayout) {
  const out: Record<string, unknown[]> = {};
  for (const slot of HEADER_SLOTS) {
    out[slot] = layout[slot].map((block) =>
      block.kind === "fields"
        ? block.fields
          ? { kind: "fields", fields: block.fields }
          : { kind: "fields" }
        : block.kind === "asset"
          ? { kind: "asset", role: block.role }
          : { kind: "meta" },
    );
  }
  return out;
}

function parseBlock(entry: unknown): HeaderBlock | null {
  if (!entry || typeof entry !== "object" || Array.isArray(entry)) return null;
  const row = entry as Record<string, unknown>;
  if (row.kind === "meta") return { kind: "meta" };
  if (row.kind === "asset") {
    const role = cleanText(row.role, 64);
    return role ? { kind: "asset", role } : null;
  }
  if (row.kind === "fields") {
    if (!("fields" in row) || row.fields == null)
      return { kind: "fields", fields: null };
    if (!Array.isArray(row.fields)) return null;
    const ids = row.fields
      .map((id) => cleanText(id, 64))
      .filter((id) => id.length > 0)
      .slice(0, MAX_HEADER_FIELDS);
    return { kind: "fields", fields: ids };
  }
  // An unknown kind is dropped, not guessed at: a future block kind written by
  // a newer version must not print as something else.
  return null;
}

/**
 * Strict read of the layout out of the stored envelope.
 *
 * `null` when there is no layout to read (version 1, or unusable), which lets
 * the caller fall back the same way the fields do.
 */
export function tryParseHeaderLayout(
  raw: string | null | undefined,
): HeaderLayout | null {
  if (typeof raw !== "string" || !raw.trim()) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed))
    return null;
  const source = (parsed as Record<string, unknown>).layout;
  if (!source || typeof source !== "object" || Array.isArray(source))
    return null;

  const record = source as Record<string, unknown>;
  const layout: HeaderLayout = { left: [], center: [], right: [] };
  let sawSlot = false;
  for (const slot of HEADER_SLOTS) {
    const list = record[slot];
    if (!Array.isArray(list)) continue;
    sawSlot = true;
    for (const entry of list.slice(0, MAX_BLOCKS_PER_SLOT)) {
      const block = parseBlock(entry);
      if (block) layout[slot].push(block);
    }
  }
  if (!sawSlot) return null;
  return layout;
}

export function parseHeaderLayout(
  raw: string | null | undefined,
): HeaderLayout {
  return tryParseHeaderLayout(raw) ?? defaultHeaderLayout();
}

/** The fields and the layout together — one header. */
export type HeaderDocument = {
  fields: HeaderField[];
  layout: HeaderLayout;
};

export function defaultHeaderDocument(): HeaderDocument {
  return { fields: defaultHeaderFields(), layout: defaultHeaderLayout() };
}

/**
 * Strict read of a whole header. `null` when the value isn't one.
 *
 * A stored header from version 1 has no layout, and reads as the default
 * binding — which is today's arrangement, so it prints identically.
 */
export function tryParseHeaderDocument(
  raw: string | null | undefined,
): HeaderDocument | null {
  const fields = tryParseHeaderFields(raw);
  if (!fields) return null;
  return { fields, layout: tryParseHeaderLayout(raw) ?? defaultHeaderLayout() };
}

export function parseHeaderDocument(
  raw: string | null | undefined,
): HeaderDocument {
  return tryParseHeaderDocument(raw) ?? defaultHeaderDocument();
}

/**
 * The header a quote actually prints: its own override, else the workspace
 * default, else the built-in default — fields and layout travelling together,
 * so an override can never take one and leave the other behind.
 */
export function effectiveHeaderDocument(
  workspaceRaw: string | null | undefined,
  quoteRaw?: string | null | undefined,
): HeaderDocument {
  return (
    tryParseHeaderDocument(quoteRaw) ??
    tryParseHeaderDocument(workspaceRaw) ??
    defaultHeaderDocument()
  );
}
