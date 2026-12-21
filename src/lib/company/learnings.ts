/**
 * Pure parsing of the historical Lumen "what we learned" source
 * (learnings.json). Source records are preserved verbatim; nothing here
 * changes calculations.
 */

export const LEARNINGS_SHA256 =
  "7a6154bbda3b8ff21d4601dcbaef34d25414b4e5c4130994060100014a24fa9b";
export const SUPPLIERS_SHA256 =
  "059ea6174f6be037d55060f0d66dc489afef2c1bfa450bfc63671e4f13843127";
export const DEFAULTS_SHA256 =
  "3af02a03961496e238de454b63d1abe428de8d46d02a8a87549462845c55cc00";

export type LumenStatus = "built" | "partial" | "not_built" | "background";

export type LearningSection = { id: string; title: string; intro: string };

export type LearningItem = {
  id: string;
  position: number;
  section: LearningSection;
  title: string;
  learned: string;
  quote: string;
  source: string;
  callDate: string | null;
  timecode: string | null;
  settings: string[];
  where: string | null;
  status: LumenStatus;
  used: string;
  /** The item's exact JSON (re-serialized object). */
  raw: string;
};

export type ParsedLearnings = {
  note: string;
  calls: string[];
  sections: LearningSection[];
  items: LearningItem[];
};

type RawItem = {
  id: string;
  section: string;
  status: LumenStatus;
  title: string;
  learned: string;
  quote: string;
  source: string;
  used: string;
  settings?: string[];
  where?: string | null;
};

const STATUSES: LumenStatus[] = ["built", "partial", "not_built", "background"];

/** "Candela, Dec 8 call, 45:06" → { callDate: "Dec 8 2026", timecode: "45:06" }. */
export function parseSource(
  source: string,
  calls: string[],
): { callDate: string | null; timecode: string | null } {
  const m =
    /([A-Z][a-z]{2})\s+(\d{1,2})\s+call\b(?:,\s*(\d{1,2}(?::\d{2}){1,2}))?/.exec(
      source,
    );
  if (!m) return { callDate: null, timecode: null };
  const short = `${m[1]} ${m[2]}`;
  const full = calls.find((c) => c === short || c.startsWith(`${short} `));
  return { callDate: full ?? short, timecode: m[3] ?? null };
}

export function parseLearnings(raw: string): ParsedLearnings {
  const j = JSON.parse(raw) as {
    _note?: string;
    calls: string[];
    sections: LearningSection[];
    items: RawItem[];
  };
  if (!Array.isArray(j.items) || !Array.isArray(j.sections))
    throw new Error("learnings.json: missing sections/items");
  const byId = new Map(j.sections.map((s) => [s.id, s]));
  const seen = new Set<string>();
  const items = j.items.map((it, i): LearningItem => {
    const section = byId.get(it.section);
    if (!section) throw new Error(`learnings: unknown section ${it.section}`);
    if (seen.has(it.id)) throw new Error(`learnings: duplicate id ${it.id}`);
    seen.add(it.id);
    if (!STATUSES.includes(it.status))
      throw new Error(`learnings: bad status ${it.status}`);
    return {
      id: it.id,
      position: i + 1,
      section,
      title: it.title,
      learned: it.learned,
      quote: it.quote,
      source: it.source,
      ...parseSource(it.source, j.calls),
      settings: it.settings ?? [],
      where: it.where ?? null,
      status: it.status,
      used: it.used,
      raw: JSON.stringify(it),
    };
  });
  return { note: j._note ?? "", calls: j.calls, sections: j.sections, items };
}

export const LUMEN_STATUS_LABEL: Record<LumenStatus, string> = {
  built: "Built (historical Lumen label)",
  partial: "Partial (historical Lumen label)",
  not_built: "Not built (historical Lumen label)",
  background: "Background (historical Lumen label)",
};
