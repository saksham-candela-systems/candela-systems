/**
 * Mapping what people call a proposal row onto its internal key.
 *
 * Moved here from `lumenProposer` so the proposal capabilities can share it
 * without importing the proposer. `lumenProposer` re-exports the resolvers, so
 * their existing tests are untouched.
 */

import {
  DEFAULT_SUMMARY_LABELS,
  isSummaryLabelKey,
  isSummaryOptionKey,
  type SummaryLabelKey,
  type SummaryOptionKey,
} from "@/lib/summaryOptions";

/**
 * Maps the words people actually use for a proposal row onto its flag.
 *
 * People say "the load reduction", "energy savings", "the deposit", "the
 * equipment breakout" — not `showLoadReduction`. Without this the model has to
 * guess the internal key, and a near miss used to be discarded in silence.
 */
const SUMMARY_KEY_ALIASES: Record<string, SummaryLabelKey> = {
  loadreduction: "showLoadReduction",
  load: "showLoadReduction",
  energysavings: "showLoadReduction",
  energy: "showLoadReduction",
  wattage: "showLoadReduction",
  kw: "showLoadReduction",
  equipmentandrecycling: "showEquipmentRecycling",
  equipmentrecycling: "showEquipmentRecycling",
  equipment: "showEquipmentRecycling",
  recycling: "showEquipmentRecycling",
  deposit: "showDeposit",
  downpayment: "showDeposit",
  materials: "showMaterials",
  material: "showMaterials",
  labor: "showLabor",
  labour: "showLabor",
  subtotal: "showSubtotal",
  incentive: "showIncentive",
  comedincentive: "showIncentive",
  utilityincentive: "showIncentive",
  wattincentive: "showIncentive",
  rebate: "showIncentive",
  perfixtureincentive: "showManualIncentive",
  perfixturerebate: "showManualIncentive",
  perfixture: "showManualIncentive",
  fixtureincentive: "showManualIncentive",
  fixturerebate: "showManualIncentive",
  manualincentive: "showManualIncentive",
  manualrebate: "showManualIncentive",
  bonus: "showBonus",
  madeinilbonus: "showBonus",
  fixturecount: "showFixtureCount",
  fixtures: "showFixtureCount",
  projectmodel: "showProjectModel",
  model: "showProjectModel",
  scopeofwork: "showScopeOfWork",
  scopedescription: "showScopeOfWork",
  scope: "showScopeField",
  scopeline: "showScopeField",
  projectinformation: "showProjectInfo",
  projectinfo: "showProjectInfo",
  contact: "showContact",
  contactperson: "showContact",
  email: "showEmail",
  site: "showSite",
  siteaddress: "showSite",
  address: "showSite",
  buildingtype: "showBuildingType",
  building: "showBuildingType",
  utility: "showUtility",
  customer: "customer",
  total: "net",
  net: "net",
  netprojectinvestment: "net",
  investmentsummary: "investmentSection",
};

function normalizeKeyish(v: unknown): string {
  return typeof v === "string" ? v.toLowerCase().replace(/[^a-z]/g, "") : "";
}

/**
 * Resolves whatever the model called a row to a real label key: the exact key,
 * a known alias, or the row's standard printed name.
 */
export function resolveSummaryLabelKey(raw: unknown): SummaryLabelKey | null {
  if (isSummaryLabelKey(raw)) return raw;
  const norm = normalizeKeyish(raw);
  if (!norm) return null;

  // "the deposit", "the deposit row" and "deposit" all mean the same thing.
  const candidates = [norm];
  const stripped = norm
    .replace(/^(the|our|a)/, "")
    .replace(/(row|line|field)$/, "");
  if (stripped && stripped !== norm) candidates.push(stripped);

  for (const candidate of candidates) {
    if (SUMMARY_KEY_ALIASES[candidate]) return SUMMARY_KEY_ALIASES[candidate];
    for (const [key, label] of Object.entries(DEFAULT_SUMMARY_LABELS)) {
      if (normalizeKeyish(label) === candidate) return key as SummaryLabelKey;
    }
  }
  return null;
}

/** Same, but only for rows that can actually be hidden. */
export function resolveSummaryOptionKey(raw: unknown): SummaryOptionKey | null {
  const key = resolveSummaryLabelKey(raw);
  return key && isSummaryOptionKey(key) ? key : null;
}
