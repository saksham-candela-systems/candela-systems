/**
 * Vendor package types, scope components, quote lifecycle (pure, shared by
 * the server services, the screen and tests).
 *
 * Suggested CSI codes are FALLBACKS: the actual project specification
 * section/title recorded on the package overrides them.
 */
export type PackageType =
  | "lighting"
  | "gear"
  | "fire_alarm"
  | "av"
  | "theatrical"
  | "rigging"
  | "generator";

export const PACKAGE_DEFS: Record<
  PackageType,
  {
    label: string;
    csi: string;
    csiNote: string;
    /** Cost-book `package` values / line categories that belong here. */
    match: RegExp;
  }
> = {
  lighting: {
    label: "Lighting fixture supply",
    csi: "265100",
    csiNote: "suggested fallback — use the project specification section",
    match: /^(lighting|light_fixture|lighting_fixture|fixtures?)$/,
  },
  gear: {
    label: "Gear / panelboards / transformers",
    csi: "262416",
    csiNote: "suggested — use the project specification section",
    match: /^(gear|switchgear|panelboards?|transformers?|distribution)$/,
  },
  fire_alarm: {
    label: "Fire alarm",
    csi: "283100",
    csiNote: "suggested — use the project specification section",
    match: /^(fire_alarm|fa|fire alarm)$/,
  },
  av: {
    label: "AV equipment / installation",
    csi: "274100",
    csiNote: "suggested — use the project specification section",
    match: /^(av|audio_visual|audiovisual)$/,
  },
  theatrical: {
    label: "Theatrical lighting / controls",
    csi: "116100",
    csiNote:
      "historical Lumen label 116100 — use the actual project specification",
    match: /^(theatrical|theatrical_lighting|stage_lighting)$/,
  },
  rigging: {
    label: "Rigging / stage curtains",
    csi: "116133",
    csiNote:
      "historical Lumen label 116133 — use the actual project specification",
    match: /^(rigging|stage_curtains?)$/,
  },
  generator: {
    label: "Generator equipment",
    csi: "263213",
    csiNote: "suggested — distinct from ordinary gear",
    match: /^(generator|genset|emergency_generator)$/,
  },
};

export const PACKAGE_TYPES = Object.keys(PACKAGE_DEFS) as PackageType[];

export function isPackageType(v: unknown): v is PackageType {
  return typeof v === "string" && v in PACKAGE_DEFS;
}

/** Package type for an estimate line (typed awaitingQuote, then category). */
export function packageTypeOfLine(l: {
  awaitingQuote?: { package: string } | null;
  category?: string;
}): PackageType | null {
  const keys = [l.awaitingQuote?.package, l.category]
    .filter((x): x is string => !!x)
    .map((x) => x.trim().toLowerCase());
  for (const k of keys)
    for (const t of PACKAGE_TYPES) if (PACKAGE_DEFS[t].match.test(k)) return t;
  return null;
}

/** What an accepted amount covers. */
export type Component =
  | "supply"
  | "installation"
  | "connections"
  | "freight"
  | "tax"
  | "programming"
  | "rental"
  | "supporting_work"
  | "subcontract";

export const COMPONENTS: Component[] = [
  "supply",
  "installation",
  "connections",
  "freight",
  "tax",
  "programming",
  "rental",
  "supporting_work",
  "subcontract",
];

export const COMPONENT_LABEL: Record<Component, string> = {
  supply: "Supply (net)",
  installation: "Installation",
  connections: "Electrical connections",
  freight: "Freight",
  tax: "Sales tax (vendor-charged)",
  programming: "Programming / testing",
  rental: "Rental",
  supporting_work: "Supporting work",
  subcontract: "Subcontract (lump)",
};

/** Supply-side components enter the policy material base. */
export const SUPPLY_SIDE: ReadonlySet<Component> = new Set([
  "supply",
  "freight",
  "tax",
  "rental",
]);
/** Work components: need an explicit subcontract treatment. */
export const WORK_SIDE: ReadonlySet<Component> = new Set([
  "installation",
  "connections",
  "programming",
  "supporting_work",
  "subcontract",
]);
/** Components that remove Candela's own labor on the covered lines. */
export const REMOVES_LABOR: ReadonlySet<Component> = new Set([
  "installation",
  "subcontract",
]);

/** Who furnishes / installs / connects / programs (package scope). */
export type Party = "candela" | "vendor" | "owner" | "others" | null;
export type Responsibility = {
  furnish: Party;
  install: Party;
  connect: Party;
  program: Party;
};
export const EMPTY_RESPONSIBILITY: Responsibility = {
  furnish: null,
  install: null,
  connect: null,
  program: null,
};

export type QuoteStatus =
  | "rfq_prepared"
  | "requested"
  | "received"
  | "under_review"
  | "accepted"
  | "superseded"
  | "declined";

export const QUOTE_TRANSITIONS: Record<QuoteStatus, QuoteStatus[]> = {
  rfq_prepared: ["requested", "declined"],
  requested: ["received", "declined"],
  received: ["under_review", "declined"],
  under_review: ["accepted", "declined", "received"],
  accepted: ["superseded"],
  superseded: [],
  declined: ["under_review"],
};

export function canTransition(from: QuoteStatus, to: QuoteStatus): boolean {
  return QUOTE_TRANSITIONS[from]?.includes(to) ?? false;
}

export type PackageLifecycle =
  | "not_required"
  | "needs_quote"
  | "rfq_prepared"
  | "requested"
  | "received"
  | "under_review"
  | "accepted";

/** Package lifecycle derived from its quotes (most advanced live state). */
export function packageLifecycle(
  notRequired: boolean,
  statuses: QuoteStatus[],
  rfqPrepared: boolean,
): PackageLifecycle {
  if (notRequired) return "not_required";
  const order: PackageLifecycle[] = [
    "accepted",
    "under_review",
    "received",
    "requested",
    "rfq_prepared",
  ];
  for (const o of order) if (statuses.includes(o as QuoteStatus)) return o;
  return rfqPrepared ? "rfq_prepared" : "needs_quote";
}

export const LIFECYCLE_LABEL: Record<PackageLifecycle | QuoteStatus, string> = {
  not_required: "Not required",
  needs_quote: "Needs quote",
  rfq_prepared: "RFQ prepared (not sent)",
  requested: "Requested",
  received: "Received",
  under_review: "Under review",
  accepted: "Accepted",
  superseded: "Superseded",
  declined: "Declined",
};
