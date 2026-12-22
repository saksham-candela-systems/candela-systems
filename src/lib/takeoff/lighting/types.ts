/**
 * Lighting-fixture package takeoff — shared types.
 *
 * Coordinates: every box is page-relative, 0–1 from the TOP-LEFT of the
 * (unrotated) page, so it can be drawn straight over a rendered thumbnail.
 * A null quantity means UNKNOWN and is never read as zero.
 */

export type PackageFileKind =
  | "drawings"
  | "addendum"
  | "specs"
  | "admin"
  | "unsupported";

export type PackageFile = {
  /** Path inside the uploaded folder / zip, e.g. "Bid/Addenda/Add 03.pdf". */
  path: string;
  name: string;
  sha256: string;
  size: number;
  /** Null until classified (PDFs are classified from their first page). */
  kind: PackageFileKind | null;
  reason: string | null;
  /** Addendum number when the file is an addendum, else null. */
  addendumNo: number | null;
  pageCount: number | null;
  /** Pages extracted so far. */
  pagesDone: number;
  /** Storage key prefix of the chunked upload. */
  storageKey: string;
  chunks: number;
  /** Specs only: pages scanned for section headings (bid takeoff). */
  specScanned?: number;
  /** Other copies (in the zip or folder) with the same bytes. */
  duplicates: string[];
  /** What happens to this file's pages (shown in Files), e.g. "page 1 cover; 2–96 drawings". */
  disposition?: string;
};

export type Box = { x: number; y: number; w: number; h: number };

export type TextItem = { str: string; box: Box; size: number };

export type SheetKind =
  | "lighting_plan"
  | "removal_plan"
  | "fixture_schedule"
  | "legend"
  | "panel_schedule"
  | "enlarged_plan"
  | "other_electrical"
  | "other"
  | "unknown";

/** One tag string found on a plan page. */
export type TagHit = {
  tag: string;
  box: Box;
  /** Condition markers written in the same text item or right next to it. */
  markers: string[];
  /** Why the hit is not counted; null = counted. */
  excluded: string | null;
  /** How the identifier was read: generic token or schedule-driven native text. */
  method?: "token" | "standalone" | "joined_runs";
  /** Excluded but unresolved — the sheet's count is a minimum until reviewed. */
  review?: boolean;
};

export type ScheduleRow = {
  tag: string;
  description: string;
  manufacturer: string | null;
  model: string | null;
  mounting: string | null;
  voltage: string | null;
  wattage: string | null;
  notes: string | null;
  /** Quantity stated in the schedule's notes/remarks, if any. */
  statedQty: number | null;
  box: Box | null;
};

export type PageRecord = {
  /** `PAGE_ANALYSIS_VERSION` the record was read with; older ones are re-read. */
  version?: number;
  fileSha: string;
  fileName: string;
  fileKind: PackageFileKind;
  addendumNo: number | null;
  page: number;
  hasText: boolean;
  sheet: string | null;
  /** Building code from the sheet's own DRAWING NO. cell ("AMS", "CRES"). */
  building?: string | null;
  /** Title-strip text including the issue table, for revision evidence. */
  titleBlock?: string | null;
  title: string | null;
  kind: SheetKind;
  /** Where the sheet number/title came from ("ocr" = local title-block OCR). */
  indexSource: "text" | "vision" | "ocr" | "none";
  /** Local title-block OCR attempt (cached; version-stamped). */
  titleOcr?: {
    version: number;
    sheet: string | null;
    text: string | null;
    /** ok / no_sheet / failed / unavailable (absent on older records). */
    status?: import("./readingPlan").TitleOcrStatus;
    error?: string | null;
    ms?: number;
  };
  /**
   * Unidentified scanned page not sent to the AI index because its
   * neighbours are outside the selected scope — kept visible for review.
   */
  indexDeferred?: string | null;
  /** All short, tag-like tokens with their boxes (candidate fixture tags). */
  tokens: { str: string; box: Box }[];
  /** Regions excluded from counting (legend, notes, schedule, title block). */
  excludedRegions: { label: string; box: Box }[];
  /** Phrases that matter for review: MATCH LINE, ENLARGED, ERL/EXR defs. */
  markers: { str: string; box: Box }[];
  /** Only on fixture schedule pages. */
  schedule: ScheduleRow[] | null;
  /** Where schedule cells came from; "vision" when the text had only tags. */
  scheduleSource?: "text" | "vision" | "vision_failed";
  /** Legend definitions of condition abbreviations, e.g. {ERL:"…"}. */
  abbreviations: Record<string, string>;
  /** Project header facts found on the page (cover / title block). */
  facts: Record<string, string>;
  /** Panel schedule lighting loads: "F1A" → count stated in description. */
  panelMentions: { tag: string; qty: number | null; text: string }[];
  /** Vision result for pages text could not cover. */
  vision: VisionCount[] | null;
  visionError: string | null;
  /**
   * Build-time only (never stored): schedule-driven identifiers recovered
   * from `textItems` (alphabetic / split-run tags) with exclusion reasons.
   */
  nativeTags?: import("./nativeTags").NativeTagHit[];
  /** Full text layer `[str, x, y, w, h]` — trade sheets and addendum pages only. */
  textItems?: CompactItem[];
  /** Addendum narrative page listing drawings — not a drawing sheet itself. */
  drawingList?: boolean;
  /** Spec page that starts a section: "265000", "THEATRICAL LIGHTING …". */
  specSection?: { number: string; title: string; continued?: boolean } | null;
  /** Trade legend read by the picture reader (symbols drawn as graphics). */
  legendSymbols?: { tag: string; description: string; condition: string }[];
  legendError?: string | null;
  /**
   * Region-level reading coverage of the drawing area: cells with linework
   * but no searchable text need picture reading even when other cells have
   * tags. Cells are row-major states: t=text, g=graphic only, e=empty,
   * x=excluded (title/legend/notes/schedule).
   */
  coverage?: {
    grid: number;
    cells: string;
    graphicOnly: number;
    visionNeeded: boolean;
    reasons: string[];
  } | null;
  /** Page geometry (coordinate contract): CropBox in PDF points + /Rotate. */
  geometry?: {
    crop: [number, number, number, number];
    rotate: 0 | 90 | 180 | 270;
  } | null;
  /** Responsibility statements read from this page (spec / manual / notes). */
  responsibilities?: import("../evidence/responsibility").Responsibility[];
  /** Per-view scale notes (NTS kept as null feet-per-point). */
  scales?: import("../evidence/feeders").ViewScale[];
  /** Picture reader said the sheet was not completely read. */
  visionComplete?: boolean | null;
  visionUnread?: string[];
  /**
   * Selected-system (non-lighting) picture reading: devices drawn as graphic
   * symbols (cameras, data outlets, AV, fire alarm…), read with their own
   * legends. Absent = not read; an error/unread region keeps the system
   * unresolved — never zero.
   */
  deviceVision?: DeviceObservation[];
  deviceVisionSystems?: import("../evidence/scope").SystemKey[];
  deviceVisionComplete?: boolean;
  deviceVisionUnread?: string[];
  deviceVisionError?: string;
  deviceVisionVersion?: number;
  /** Fingerprint of scope, legends, prompt/model and tiling used for the read. */
  deviceVisionContext?: string;
  /** Dense sheet read in this many horizontal bands (reply was cut off). */
  deviceVisionBands?: number;
  /**
   * Checkpointed band replies of a split read (index = band, for the
   * current band count); completed bands are never re-requested.
   */
  deviceVisionParts?: (import("../aiSchemas").DeviceVisionResponse | null)[];
  /**
   * Reading context (scope, legends, prompt/model, crop geometry, band
   * count) the checkpointed parts were read with; parts from another
   * context are not reused.
   */
  deviceVisionPartsContext?: string;
  /** Failed picture attempts since the last explicit retry (auto-retry is bounded). */
  visionAttempts?: number;
  deviceVisionAttempts?: number;
  /** Picture-read equipment / feeders (scanned risers and schedules included). */
  deviceEquipment?: PictureEquipment[];
  deviceFeeders?: import("../aiSchemas").FeederObs[];
  deviceQuestions?: string[];
  deviceScopeNotes?: string[];
  /**
   * Persisted AI budget per page task (calls + elapsed time across every
   * retry layer). See server/takeoff/readerRuntime.ts.
   */
  aiTasks?: Record<
    string,
    {
      status: "waiting" | "done" | "failed";
      calls: number;
      elapsedMs: number;
      failures: number;
      lastError: string | null;
      retryAt: string | null;
      startedAt?: string | null;
      interrupted?: number;
    }
  >;
  /** Relevance triage for the selected-system device reader. */
  deviceTriage?: DeviceTriage;
};

/**
 * Whether a drawing page is sent to the device picture reader and why.
 * include = discipline or page content shows selected device scope;
 * uncertain = cannot be told from text (scan / unclassified plan view), read;
 * exclude = content and view show no selected device scope, not read;
 * review = only a weak hint (keyword in notes, "ceiling plan" title) —
 * not read automatically, kept visible as unresolved review (never zero).
 */
export type DeviceTriage = {
  disposition: "include" | "uncertain" | "exclude" | "review";
  reason: string;
  systems: string[];
  /** Schedule/riser page read for equipment + feeders only; no device counts. */
  equipmentOnly?: boolean;
};

/** One graphic device observation from the selected-system picture reader. */
export type DeviceObservation = {
  system: import("../evidence/scope").SystemKey;
  category: import("../itemCategory").ItemCategory;
  /** Symbol / tag as defined by the applicable legend or schedule. */
  symbol: string;
  /** Legend/schedule definition text; null = no applicable definition. */
  definition: string | null;
  definitionSheet: string | null;
  action: "new" | "remove" | "relocate" | "remain";
  /** "BASE", an alternate id ("EC-1") or "UNRESOLVED". */
  viewScope: string;
  qty: number | null;
  /** Physical-page coordinates (0–1, top-left origin). */
  box: Box | null;
  ambiguous: boolean;
  note: string | null;
  /** Glossary item type (see itemTypes.ts) — drives Price Book matching. */
  itemType?: string | null;
  /** EA (count) or LF (length). Absent on reads made before units existed = EA. */
  unit?: "EA" | "LF";
  /**
   * How the quantity is known: counted symbols, a number stated on the
   * sheet, measured on a scaled view, or an explicit reviewable assumption.
   */
  basis?: "counted" | "stated" | "measured" | "assumed";
  region?: string | null;
  size?: string | null;
  poles?: number | null;
  furnishedByOthers?: boolean;
  confidence?: "high" | "medium" | "low";
  /** Read from an enlarged view (reconciled against the main plan). */
  view?: "plan" | "enlarged";
};

/** Equipment identified by the picture reader (risers, one-lines, schedules, plans). */
export type PictureEquipment = {
  tag: string;
  kind: import("../evidence/equipment").EquipmentKind;
  amps: number | null;
  kva: number | null;
  voltage: string | null;
  action: "new" | "remove" | "relocate" | "remain";
  context: "plan" | "schedule" | "riser" | "detail";
  note: string | null;
  /** "BASE" or alternate id; absent on older reads. */
  scope?: string | null;
};

export type CompactItem = [string, number, number, number, number];

export type VisionCount = {
  tag: string;
  /** Tag exactly as the picture reader reported it (unknown tags kept). */
  rawTag?: string;
  /** Not a schedule type / not countable as given: an unresolved observation. */
  unresolved?: boolean;
  /** Same physical item reported twice (tile overlap) — merged in code. */
  mergedFrom?: number;
  /** Main plan or an enlarged view of part of it. */
  view?: "plan" | "enlarged";
  condition: FixtureCondition;
  qty: number | null;
  region: string | null;
  box: Box | null;
  note: string | null;
};

export type FixtureCondition =
  | "new"
  | "remove"
  | "reinstall"
  | "relocate"
  | "remain";

/** Pseudo-tags for fixtures counted without a schedule tag. */
export const UNTAGGED = "(untagged)";
export const TRACK_HEAD = "(track head)";
export const PSEUDO_TAG_LABEL: Record<string, string> = {
  [UNTAGGED]: "Existing fixture (no type tag on the drawing)",
  [TRACK_HEAD]: "Existing track head",
};

export const CONDITION_LABEL: Record<FixtureCondition, string> = {
  new: "New",
  remove: "Existing – remove",
  reinstall: "Existing – remove & reinstall",
  relocate: "Relocate",
  remain: "Existing – remain",
};

/** One count group: (sheet, region, tag, condition) with its evidence. */
export type CountGroup = {
  id: string;
  sheet: string;
  sheetRevision: string;
  fileName: string;
  fileSha: string;
  page: number;
  region: string;
  tag: string;
  condition: FixtureCondition;
  qty: number | null;
  basis: "text" | "vision";
  boxes: Box[];
  note: string | null;
  building?: string | null;
  /** Null = the tag could not be tied to one definition (unresolved). */
  definitionKey?: string | null;
  /** View-level scope: "BASE", an alternate id ("EC-1", "ALT-1") or "UNRESOLVED". */
  viewScope?: string;
  viewScopeWhy?: string;
  /** Tag text on this sheet that could not be confirmed (count is a minimum). */
  reviewCandidates?: number;
  /** Why this text count is only a minimum (e.g. part of the sheet unread). */
  atLeast?: string;
};

export type ReviewFlag = {
  id: string;
  severity: "blocker" | "review" | "info";
  topic: string;
  message: string;
  sheet: string | null;
  fileName: string | null;
  page: number | null;
};

export type SheetIssue = {
  sheet: string;
  title: string | null;
  kind: SheetKind;
  fileName: string;
  fileSha: string;
  page: number;
  /** "Base set" or "Addendum 03". */
  issue: string;
  addendumNo: number | null;
  supersedes: { fileName: string; page: number; issue: string }[];
  superseded: boolean;
  hasText: boolean;
  /** Building from the sheet's own drawing-number cell; null when not read. */
  building?: string | null;
  /** Why this page is or is not superseded. */
  revisionReason?: string;
  /**
   * Explicit issue state. "unresolved" = tied copies with no evidence of
   * which one is valid: kept for evidence, never summed into a confirmed
   * total. Older saved results have no status; read them via `issueStatus`.
   */
  status?: "current" | "superseded" | "unresolved";
  /** Key shared by every copy of one building + sheet ("AMS|E101"). */
  issueKey?: string;
  /** Fingerprint of the tied candidate set a decision was made against. */
  candidateSet?: string;
};

export function issueStatus(
  s: SheetIssue,
): "current" | "superseded" | "unresolved" {
  return s.status ?? (s.superseded ? "superseded" : "current");
}

/** Persisted estimator decision. Never inferred; always reason + actor. */
export type TakeoffDecision = {
  id: string;
  /**
   * select_sheet_issue: the valid copy of a repeated sheet.
   * link_view: an enlarged view mapped onto the main-plan area it depicts
   * (choice = the enlarged page; `link` holds the two rectangles).
   */
  kind: "select_sheet_issue" | "link_view";
  link?: import("../evidence/observations").ViewLink;
  /** `SheetIssue.issueKey`. */
  subject: string;
  choice: { fileSha: string; page: number };
  /** Candidate fingerprint the decision applied to; a changed set = stale. */
  candidateSet: string;
  reason: string;
  actor: string | null;
  at: string;
  /** Building + sheet identity the choice applies to (audit). */
  building?: string | null;
  sheet?: string | null;
  /** Candidates rejected by this choice. */
  rejected?: { fileSha: string; page: number }[];
  /** Reader version of each candidate when chosen; a change = stale. */
  candidates?: { fileSha: string; page: number; version: number | null }[];
};

export type FixtureType = ScheduleRow & {
  family: string;
  sourceSheet: string;
  sourceIssue: string;
  /** Building of the schedule sheet; null = schedule names no building. */
  building?: string | null;
  /** building + schedule sheet + tag + effective issue. */
  definitionKey?: string;
};

/** Product identity carried from definition to estimate line. */
export type DefinitionRef = {
  key: string;
  building: string | null;
  tag: string;
  description: string;
  manufacturer: string | null;
  model: string | null;
  sourceSheet: string;
  sourceIssue: string;
  emergency: boolean;
};

/** One relocation/reinstall operation linking its two views. */
export type RelocationOperation = {
  id: string;
  building: string | null;
  tag: string;
  condition: FixtureCondition;
  source: { sheet: string; page: number; fileSha: string; box: Box } | null;
  destination: {
    sheet: string;
    page: number;
    fileSha: string;
    box: Box;
  } | null;
  decision: "merged" | "kept_both_uncertain" | "single_view";
  evidence: string;
};

export type FixtureCount = {
  definitionKey?: string | null;
  building?: string | null;
  tag: string;
  condition: FixtureCondition;
  perSheet: Record<string, number | null>;
  /** Null when any contributing sheet is unknown. */
  total: number | null;
  sheets: string[];
};

export type LineItemKind =
  | "remove"
  | "reinstall"
  | "relocate"
  | "track_head_remove"
  | "new";

export type LightingLine = {
  key: string;
  kind: LineItemKind;
  dwg: string;
  details: string;
  description: string;
  qty: number | null;
  unit: "EA";
  materialRate: number | null;
  laborHours: number;
  flag: string | null;
  groupIds: string[];
  building?: string | null;
  definition?: DefinitionRef | null;
};

export type LightingSettings = {
  includeNewFixtures: boolean;
  laborRatePerHour: number;
  overheadPct: number;
  profitPct: number;
  /** What profit is applied to. */
  profitBase: "total_plus_overheads" | "total";
  glWorkersCompPct: number;
  pmFeesPct: number;
  bondingPct: number;
  rates: Record<
    Exclude<LineItemKind, "new">,
    { material: number; labor: number }
  > & { new: { material: null; labor: number } };
};

export const DEFAULT_LIGHTING_SETTINGS: LightingSettings = {
  includeNewFixtures: true,
  laborRatePerHour: 111.63,
  overheadPct: 0.2848,
  profitPct: 0.2,
  profitBase: "total_plus_overheads",
  glWorkersCompPct: 0,
  pmFeesPct: 0.1,
  bondingPct: 0.0365,
  rates: {
    remove: { material: 1, labor: 0.4 },
    reinstall: { material: 5, labor: 1 },
    relocate: { material: 20, labor: 2 },
    track_head_remove: { material: 0.2, labor: 0.1 },
    new: { material: null, labor: 1 },
  },
};

export type ProjectHeader = {
  projectName: string | null;
  owner: string | null;
  architect: string | null;
  bidDate: string | null;
  projectId: string | null;
  address: string | null;
  city: string | null;
  state: string | null;
  postalCode: string | null;
  sources: Record<string, string>;
};

export type LightingResult = {
  builtAt: string;
  /**
   * Selected-scope AI work NOT done because the automatic pass reached its
   * attempt/time budget (or a draft was saved mid-reading). Those regions
   * are unresolved — never zero. "Continue reading" processes them.
   */
  aiRemaining?: {
    reason: string;
    index: { fileName: string; page: number }[];
    plans: { sheet: string; page: number }[];
    devices: { sheet: string; page: number }[];
    used: number;
    limit: number;
  } | null;
  header: ProjectHeader;
  /** `NATIVE_TAG_VERSION` the counts were built with (absent = before it). */
  nativeTagVersion?: number;
  /**
   * Every schedule-driven native identifier considered on the plans: file,
   * page, position, definition, method and why it was or was not counted.
   */
  nativeTagEvidence?: {
    sheet: string;
    fileName: string;
    page: number;
    tag: string;
    definitionKey: string | null;
    box: Box;
    method: "standalone" | "joined_runs";
    counted: boolean;
    reason: string | null;
    review: boolean;
  }[];
  sheets: SheetIssue[];
  fixtureTypes: FixtureType[];
  groups: CountGroup[];
  counts: FixtureCount[];
  lines: LightingLine[];
  flags: ReviewFlag[];
  log: string[];
  operations?: RelocationOperation[];
  /** Decisions applied in this build, plus stale ones. */
  decisions?: { applied: TakeoffDecision[]; stale: TakeoffDecision[] };
  /** Unresolved / reconciled physical observations (evidence, not counts). */
  observations?: {
    sheet: string;
    tag: string;
    qty: number | null;
    kind:
      | "unknown_tag"
      | "duplicate_view"
      | "linked_extra"
      | "unlinked_enlarged"
      | "ambiguous_view"
      | "text_picture_disagreement";
    why: string;
  }[];
  /** Every source file/page with a disposition (complete-package accounting). */
  coverage?: import("../evidence/coverage").PackageCoverage;
  /** Multi-trade bid takeoff (Electrical, AV, Rigging, Theatrical Lighting). */
  bid?: import("../bid/types").BidResult;
};
