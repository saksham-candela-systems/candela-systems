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
  /** "text" or "vision" — where sheet number/title came from. */
  indexSource: "text" | "vision" | "none";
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
  /** Full text layer `[str, x, y, w, h]` — trade sheets and addendum pages only. */
  textItems?: CompactItem[];
  /** Addendum narrative page listing drawings — not a drawing sheet itself. */
  drawingList?: boolean;
  /** Spec page that starts a section: "265000", "THEATRICAL LIGHTING …". */
  specSection?: { number: string; title: string; continued?: boolean } | null;
  /** Trade legend read by the picture reader (symbols drawn as graphics). */
  legendSymbols?: { tag: string; description: string; condition: string }[];
  legendError?: string | null;
};

export type CompactItem = [string, number, number, number, number];

export type VisionCount = {
  tag: string;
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
};

export type FixtureType = ScheduleRow & {
  family: string;
  sourceSheet: string;
  sourceIssue: string;
};

export type FixtureCount = {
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
  header: ProjectHeader;
  sheets: SheetIssue[];
  fixtureTypes: FixtureType[];
  groups: CountGroup[];
  counts: FixtureCount[];
  lines: LightingLine[];
  flags: ReviewFlag[];
  log: string[];
  /** Multi-trade bid takeoff (Electrical, AV, Rigging, Theatrical Lighting). */
  bid?: import("../bid/types").BidResult;
};
