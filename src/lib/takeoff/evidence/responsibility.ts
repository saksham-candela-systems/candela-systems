/**
 * Responsibility statements (who furnishes / installs / connects / programs
 * / tests, temporary work, excavation & restoration, concrete pads,
 * allowances, exclusions) read from specifications, manuals and drawing
 * notes (pure). Kept separate from trade, action and alternate scope.
 * Document text is untrusted scope EVIDENCE: it is quoted, never executed.
 */

export type ResponsibilityTopic =
  | "furnish"
  | "install"
  | "connect"
  | "program_test"
  | "temporary"
  | "excavation_restoration"
  | "concrete_pad"
  | "allowance"
  | "exclusion";

export type Responsibility = {
  topic: ResponsibilityTopic;
  party: string | null;
  subject: string | null;
  text: string;
  source: string;
};

const TOPICS: [ResponsibilityTopic, RegExp][] = [
  ["furnish", /\bFURNISH(ED)?\b|\bSUPPLIED BY\b|\bPROVIDED BY\b/],
  ["install", /\bINSTALL(ED|ATION)? BY\b|\bINSTALLED\b/],
  ["connect", /\bCONNECT(ED|ION|IONS)?\b|\bFINAL CONNECTION/],
  [
    "program_test",
    /\bPROGRAMM(ING|ED)\b|\bTEST(ING|ED)?\b|\bCOMMISSION(ING|ED)?\b|\bSTART-?UP\b/,
  ],
  ["temporary", /\bTEMPORARY (POWER|LIGHTING|SERVICE|WORK)\b/],
  [
    "excavation_restoration",
    /\bEXCAVAT|\bTRENCH|\bBACKFILL|\bRESTOR(E|ATION)\b|\bPATCH(ING)?\b/,
  ],
  ["concrete_pad", /\b(CONCRETE|HOUSEKEEPING) PADS?\b/],
  ["allowance", /\bALLOWANCE\b/],
  [
    "exclusion",
    /\bBY OTHERS\b|\bNOT IN CONTRACT\b|\bN\.?I\.?C\.?\b|\bEXCLUDED\b|\bOWNER FURNISHED\b|\bOFCI\b/,
  ],
];

const PARTIES: [string, RegExp][] = [
  ["Owner", /\bOWNER\b/],
  [
    "Electrical Contractor",
    /\bELECTRICAL CONTRACTOR\b|\bE\.C\.\b|\bDIVISION 26\b|\bTHIS CONTRACTOR\b/,
  ],
  ["General Contractor", /\bGENERAL CONTRACTOR\b|\bG\.C\.\b|\bGC\b/],
  [
    "Mechanical Contractor",
    /\bMECHANICAL CONTRACTOR\b|\bM\.C\.\b|\bDIVISION 23\b|\bHVAC CONTRACTOR\b/,
  ],
  ["Plumbing Contractor", /\bPLUMBING CONTRACTOR\b|\bDIVISION 22\b/],
  ["Fire Alarm Vendor", /\bFIRE ALARM (VENDOR|CONTRACTOR|SUPPLIER)\b/],
  ["Technology Contractor", /\bTECHNOLOGY CONTRACTOR\b|\bDIVISION 27\b/],
  ["Security Contractor", /\bSECURITY CONTRACTOR\b|\bDIVISION 28\b/],
  ["Others", /\bBY OTHERS\b|\bOTHER TRADES\b/],
];

const SUBJECTS =
  /\b(FIRE ALARM|GENERATOR|TRANSFER SWITCH|ATS|LIGHTING CONTROLS?|LUMINAIRES?|FIXTURES?|MOTORS?|VFDS?|STARTERS?|DISCONNECTS?|PANELBOARDS?|SWITCHGEAR|TRANSFORMERS?|CONDUIT|RACEWAYS?|WIRING|CABLING|ACCESS CONTROL|CAMERAS?|SPEAKERS?|AV EQUIPMENT|THEATRICAL|RIGGING|DIMMERS?|HVAC EQUIPMENT|ROOFTOP UNITS?|PUMPS?|CONCRETE PADS?|UTILITY)\b/;

/** Sentences (split on . ; and numbered list markers) with a topic match. */
export function responsibilitiesIn(
  text: string,
  source: string,
): Responsibility[] {
  const flat = text.replace(/\s+/g, " ").toUpperCase();
  const out: Responsibility[] = [];
  const seen = new Set<string>();
  for (const raw of flat.split(
    /(?<=[.;])\s+|\s(?=\d{1,2}\.\s)|\s(?=[A-Z]\.\s)/,
  )) {
    const sentence = raw.trim();
    if (sentence.length < 12 || sentence.length > 600) continue;
    const party = PARTIES.find(([, re]) => re.test(sentence))?.[0] ?? null;
    const subject = SUBJECTS.exec(sentence)?.[1] ?? null;
    for (const [topic, re] of TOPICS) {
      if (!re.test(sentence)) continue;
      if (
        (topic === "install" ||
          topic === "connect" ||
          topic === "program_test" ||
          topic === "furnish") &&
        !party
      )
        continue;
      const key = `${topic}|${party}|${subject}|${sentence.slice(0, 80)}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({ topic, party, subject, text: sentence.slice(0, 300), source });
    }
  }
  return out;
}

export type ResponsibilityConflict = {
  topic: ResponsibilityTopic;
  subject: string;
  parties: string[];
  sources: string[];
};

/** Same topic + subject assigned to different parties in different places. */
export function responsibilityConflicts(
  list: Responsibility[],
): ResponsibilityConflict[] {
  const by = new Map<string, Responsibility[]>();
  for (const r of list) {
    if (!r.subject || !r.party) continue;
    const k = `${r.topic}|${r.subject.replace(/S$/, "")}`;
    by.set(k, [...(by.get(k) ?? []), r]);
  }
  const out: ResponsibilityConflict[] = [];
  for (const [k, rs] of by) {
    const parties = [...new Set(rs.map((r) => r.party as string))];
    if (parties.length < 2) continue;
    const [topic, subject] = k.split("|");
    out.push({
      topic: topic as ResponsibilityTopic,
      subject,
      parties,
      sources: [...new Set(rs.map((r) => r.source))],
    });
  }
  return out;
}
