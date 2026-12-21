import { createFileRoute } from "@tanstack/react-router";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { useState, useEffect } from "react";
import { toast } from "sonner";
import {
  IconDeviceFloppy,
  IconInfoCircle,
  IconBuilding,
  IconAlertTriangle,
} from "@tabler/icons-react";
import { Spinner } from "@/components/ui/spinner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Separator } from "@/components/ui/separator";
import { AdvancedRepairsCard } from "@/components/settings/advanced-repairs-card";
import { DemoSeedCard } from "@/components/settings/demo-seed-card";
import { DocumentAnalysisCard } from "@/components/settings/document-analysis-card";
import { ManagerViewCard } from "@/components/settings/manager-view-card";
import { HeaderFieldsEditor } from "@/components/quote/header-fields-editor";
import { BrandingCard } from "@/components/settings/branding-card";
import { CompanyDefaultsEditor } from "@/components/company/defaults-editor";
import { CompanyKnowledgeSection } from "@/components/company/knowledge-section";
import {
  HEADER_FIELD_COLUMN,
  type HeaderField,
  type HeaderLayout,
  type HeaderLegacyColumn,
  defaultHeaderFields,
  defaultHeaderLayout,
  parseHeaderFields,
  parseHeaderLayout,
  serializeHeaderFields,
} from "@/lib/documentHeader";
import { DEFAULT_JURISDICTION_CLAUSE } from "@/lib/quoteBoilerplate";
import { LabelWithHint } from "@/components/info-hint";
import { Textarea } from "@/components/ui/textarea";
import { useCapabilities } from "@/hooks/useCapabilities";
import {
  getPricingSettings,
  savePricingSettings,
} from "@/services/db/pricingService";
import type { PricingSettings } from "@/server/db/schema";

export const Route = createFileRoute("/_protected/settings")({
  component: SettingsPage,
});

// ---------------------------------------------------------------------------
// Form value shape — all percentages shown as 0–100 in the UI, stored as
// 0–1 in the DB. Dollar amounts and integers are stored as-is.
// ---------------------------------------------------------------------------
type FormValues = {
  laborBilledRate: string;
  laborLoadedCost: string;
  materialMarkupPct: string;
  depositPct: string;
  minutesPerFixture: string;
  crewProductivity: string;
  incentivePerWatt: string;
  energyRatePerKwh: string;
  annualOperatingHours: string;
  madeInIllinoisBonusPct: string;
  /**
   * The block printed in the top-left of every document, as an ordered list
   * of lines (see `@/lib/documentHeader`). This replaced six fixed inputs:
   * adding, renaming, reordering or deleting a line is the customer's job now,
   * not a code change.
   */
  headerFields: HeaderField[];
  /**
   * Which slot each header block sits in — including any brand image. Stored
   * in the same JSON as the lines above, so the two can never disagree about
   * what the header is.
   */
  headerLayout: HeaderLayout;
  /**
   * The From address for emailed quotes and invitations — NOT printed on the
   * document. Kept as its own field because two services still send from it.
   */
  companyEmail: string;
  /**
   * The compliance sentence appended to a GENERATED Scope of Work. Editable
   * because it was hardcoded as Illinois/NEC 2023 for every job regardless of
   * where the site was — see `@/lib/quoteBoilerplate`.
   */
  scopeJurisdictionClause: string;
};

const DEFAULTS: FormValues = {
  laborBilledRate: "92",
  laborLoadedCost: "38",
  materialMarkupPct: "15",
  depositPct: "30",
  minutesPerFixture: "25",
  crewProductivity: "19",
  incentivePerWatt: "0.80",
  energyRatePerKwh: "0.123",
  annualOperatingHours: "4160",
  madeInIllinoisBonusPct: "10",
  headerFields: defaultHeaderFields(),
  headerLayout: defaultHeaderLayout(),
  companyEmail: "",
  scopeJurisdictionClause: DEFAULT_JURISDICTION_CLAUSE,
};

function dbToForm(row: PricingSettings): FormValues {
  const pct = (v: string | null) =>
    v == null ? "" : (Number(v) * 100).toFixed(2).replace(/\.?0+$/, "");
  return {
    laborBilledRate: row.laborBilledRate ?? "",
    laborLoadedCost: row.laborLoadedCost ?? "",
    materialMarkupPct: pct(row.materialMarkupPct),
    depositPct: pct(row.depositPct),
    minutesPerFixture: String(row.minutesPerFixture ?? ""),
    crewProductivity: String(row.crewProductivity ?? ""),
    incentivePerWatt: row.incentivePerWatt ?? "",
    energyRatePerKwh: row.energyRatePerKwh ?? "",
    annualOperatingHours: String(row.annualOperatingHours ?? ""),
    madeInIllinoisBonusPct: pct(row.madeInIllinoisBonusPct),
    // Forgiving on purpose: a settings row saved before this column existed,
    // or holding unreadable JSON, reads as the standard six-line block in
    // today's arrangement.
    headerFields: parseHeaderFields(row.headerFields),
    headerLayout: parseHeaderLayout(row.headerFields),
    companyEmail: row.companyEmail ?? DEFAULTS.companyEmail,
    // A row saved before this column existed reads as the wording that
    // shipped, so its quotes keep generating exactly the same scope text.
    scopeJurisdictionClause:
      row.scopeJurisdictionClause ?? DEFAULTS.scopeJurisdictionClause,
  };
}

/**
 * The legacy `company_*` columns, from the header rows they came from.
 *
 * The document renders from `header_fields` now, but other code still reads
 * those columns, so every save keeps them in step for the rows that map
 * cleanly (name, street, city/ZIP, phone, website). A row that was added, or
 * one the customer deleted, maps to nothing and leaves its column alone —
 * blanking a column because a line was removed from the letterhead would
 * break readers that have nothing to do with the letterhead.
 */
function headerFieldsToLegacyColumns(
  fields: HeaderField[],
): Partial<Record<HeaderLegacyColumn, string>> {
  const columns: Partial<Record<HeaderLegacyColumn, string>> = {};
  for (const field of fields) {
    const column = HEADER_FIELD_COLUMN[field.id];
    // Only a literal line maps to a column: a token's value is a template
    // (`{{estimator.email}}`), which is not a company address.
    if (!column || field.kind !== "text") continue;
    const value = field.value.trim();
    if (value) columns[column] = value;
  }
  return columns;
}

function formToDb(
  v: FormValues,
): Parameters<typeof savePricingSettings>[0]["data"] {
  const dec = (s: string) => (Number(s) / 100).toFixed(4);
  return {
    laborBilledRate: Number(v.laborBilledRate).toFixed(2),
    laborLoadedCost: Number(v.laborLoadedCost).toFixed(2),
    materialMarkupPct: dec(v.materialMarkupPct),
    depositPct: dec(v.depositPct),
    minutesPerFixture: Math.round(Number(v.minutesPerFixture)),
    crewProductivity: Math.round(Number(v.crewProductivity)),
    incentivePerWatt: Number(v.incentivePerWatt).toFixed(4),
    energyRatePerKwh: Number(v.energyRatePerKwh).toFixed(5),
    annualOperatingHours: Math.round(Number(v.annualOperatingHours)),
    madeInIllinoisBonusPct: dec(v.madeInIllinoisBonusPct),
    headerFields: serializeHeaderFields(v.headerFields, v.headerLayout),
    ...headerFieldsToLegacyColumns(v.headerFields),
    companyEmail: v.companyEmail.trim(),
    scopeJurisdictionClause: v.scopeJurisdictionClause.trim(),
  };
}

// ---------------------------------------------------------------------------
// Sub-components
// ---------------------------------------------------------------------------

function GroupHeading({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex items-center gap-3 py-1">
      <span className="text-[11px] font-semibold uppercase tracking-widest text-muted-foreground whitespace-nowrap">
        {children}
      </span>
      <Separator className="flex-1" />
    </div>
  );
}

type FieldProps = {
  label: string;
  hint: string;
  prefix?: string;
  suffix?: string;
  step?: string;
  min?: string;
  value: string;
  onChange: (v: string) => void;
};

function TextField({
  label,
  hint,
  value,
  onChange,
  placeholder,
}: {
  label: string;
  hint: string;
  value: string;
  onChange: (v: string) => void;
  placeholder?: string;
}) {
  const id = label.toLowerCase().replace(/\s+/g, "-");
  return (
    <div className="flex flex-col gap-1.5">
      <label htmlFor={id} className="text-sm font-medium text-foreground">
        {label}
      </label>
      <Input
        id={id}
        type="text"
        value={value}
        placeholder={placeholder}
        onChange={(e) => onChange(e.target.value)}
        className="h-9 max-w-sm"
      />
      <div className="flex items-start gap-1.5">
        <IconInfoCircle className="size-3.5 text-muted-foreground mt-0.5 shrink-0" />
        <p className="text-[11px] text-muted-foreground leading-snug">{hint}</p>
      </div>
    </div>
  );
}

function PricingField({
  label,
  hint,
  prefix,
  suffix,
  step = "1",
  min = "0",
  value,
  onChange,
}: FieldProps) {
  const inputId = label.toLowerCase().replace(/\s+/g, "-");
  return (
    <div className="flex flex-col gap-1.5">
      <label htmlFor={inputId} className="text-sm font-medium text-foreground">
        {label}
      </label>
      <div className="flex items-center gap-2">
        {prefix && (
          <span className="text-sm text-muted-foreground shrink-0">
            {prefix}
          </span>
        )}
        <Input
          id={inputId}
          type="number"
          step={step}
          min={min}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          className="h-9 max-w-36 tabular-nums"
        />
        {suffix && (
          <span className="text-sm text-muted-foreground shrink-0">
            {suffix}
          </span>
        )}
      </div>
      <div className="flex items-start gap-1.5">
        <IconInfoCircle className="size-3.5 text-muted-foreground mt-0.5 shrink-0" />
        <p className="text-[11px] text-muted-foreground leading-snug">{hint}</p>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Page
// ---------------------------------------------------------------------------

function SettingsPage() {
  const { data: caps, isLoading: capsLoading } = useCapabilities();
  const qc = useQueryClient();

  const { data: settings, isLoading: settingsLoading } = useQuery({
    queryKey: ["pricing-settings"],
    queryFn: () => getPricingSettings(),
    enabled: caps?.databaseEnabled === true,
  });

  const [form, setForm] = useState<FormValues>(DEFAULTS);
  const [dirty, setDirty] = useState(false);

  // Sync form when settings load
  useEffect(() => {
    if (settings) {
      setForm(dbToForm(settings));
      setDirty(false);
    }
  }, [settings]);

  const set = (key: keyof FormValues) => (v: string) => {
    setForm((prev) => ({ ...prev, [key]: v }));
    setDirty(true);
  };

  const setHeaderFields = (headerFields: HeaderField[]) => {
    setForm((prev) => ({ ...prev, headerFields }));
    setDirty(true);
  };

  const setHeaderLayout = (headerLayout: HeaderLayout) => {
    setForm((prev) => ({ ...prev, headerLayout }));
    setDirty(true);
  };

  const saveMut = useMutation({
    mutationFn: () => savePricingSettings({ data: formToDb(form) }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["pricing-settings"] });
      qc.invalidateQueries({ queryKey: ["dashboard"] });
      toast.success("Settings saved.");
      setDirty(false);
    },
    // The real reason. "Please try again" was wrong for the likeliest
    // failure — not being allowed — where trying again never helps.
    onError: (err: Error) => {
      toast.error("Couldn't save settings", {
        description: err.message,
        duration: 8000,
      });
    },
  });

  const isLoading = capsLoading || settingsLoading;

  const { isError } = useQuery({
    queryKey: ["pricing-settings"],
    queryFn: () => getPricingSettings(),
    enabled: caps?.databaseEnabled === true,
  });

  if (isLoading) {
    return (
      <div className="max-w-4xl space-y-4">
        <Skeleton className="h-8 w-48" />
        <div className="space-y-4">
          <Skeleton className="h-48 w-full rounded-xl" />
          <Skeleton className="h-96 w-full rounded-xl" />
        </div>
      </div>
    );
  }

  if (isError)
    return (
      <div className="page-enter flex flex-col items-center justify-center py-24 text-center">
        <IconAlertTriangle className="size-8 text-destructive mb-3" />
        <p className="text-sm font-medium">Failed to load settings</p>
        <p className="text-xs text-muted-foreground mt-1">
          Refresh the page to try again.
        </p>
      </div>
    );

  if (!caps?.databaseEnabled) {
    return (
      <div className="max-w-2xl">
        <p className="text-sm text-muted-foreground">
          Database not configured.
        </p>
      </div>
    );
  }

  return (
    <div className="max-w-4xl space-y-8 page-enter">
      <div>
        <h1 className="text-2xl font-bold tracking-tight text-foreground">
          Settings
        </h1>
        <p className="text-sm text-muted-foreground mt-1">
          Company identity and global pricing defaults
        </p>
      </div>

      {/* Company Identity */}
      <Card className="shadow-none">
        <CardHeader>
          <CardTitle className="text-base flex items-center gap-2">
            <IconBuilding className="size-4" />
            Company Identity
          </CardTitle>
          <CardDescription>
            The block printed in the top-left of every quote, the one-page
            summary and both PDFs — one line per row, in this order. Add,
            rename, reorder, hide or delete lines as you need them.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-6">
          {/* The document header. The same editor is used on a single quote,
              so the two can't behave differently. */}
          <HeaderFieldsEditor
            fields={form.headerFields}
            onChange={setHeaderFields}
            /**
             * Tokens are resolved per quote, so the preview here shows what a
             * typical quote would print rather than leaving those lines blank.
             */
            context={{
              estimatorEmail: form.companyEmail.trim() || "you@company.com",
              estimatorName: "Estimator name",
              quoteNumber: "Q-00000",
              customer: "Customer name",
            }}
            previewTitle="Document header preview"
          />

          <Separator />

          <TextField
            label="Sending email address"
            hint="The From address for quotes and invitations sent by email. It is never printed on the document — add an email line to the header above for that."
            value={form.companyEmail}
            onChange={set("companyEmail")}
            placeholder="quotes@company.com"
          />

          <Separator />

          {/*
            The compliance sentence on a generated Scope of Work. It was
            hardcoded as Illinois-licensed electricians / NEC 2023 for every
            job, which is wrong the moment a site is somewhere else.
          */}
          <div className="space-y-1.5">
            <LabelWithHint
              htmlFor="scope-jurisdiction"
              hint="Appended as the last sentence of the Scope of Work that this app writes for a new quote. Name the licence and code that apply where the work is done. Quotes whose scope has already been written or edited are never changed, and clearing this leaves the sentence off altogether."
            >
              Scope compliance sentence
            </LabelWithHint>
            <Textarea
              id="scope-jurisdiction"
              rows={2}
              value={form.scopeJurisdictionClause}
              onChange={(e) => set("scopeJurisdictionClause")(e.target.value)}
              placeholder={DEFAULT_JURISDICTION_CLAUSE}
            />
            <p className="text-[11px] text-muted-foreground">
              Only affects scope text written from now on.
            </p>
          </div>
        </CardContent>
      </Card>

      {/* Brand images. The upload saves itself; where the image sits is part
          of the header, so it saves with this page. */}
      <BrandingCard
        layout={form.headerLayout}
        onLayoutChange={setHeaderLayout}
      />

      {/* AI document reading — rendered from the registry in
          `@/lib/documentSettings`, and saved the moment a switch is flipped
          (see DocumentAnalysisCard for why). */}
      <DocumentAnalysisCard />

      {/* One switch, saved the moment it is flipped. The Manager View is
          hidden from the whole workspace while it is off — there are no roles
          here, so there is no narrower answer to give. */}
      <ManagerViewCard />

      {/* Repairs for two things the app can get wrong on its own. Read-only
          until somebody clicks — see the card's own header. */}
      <AdvancedRepairsCard />

      {/* Only rendered on a demo copy: the card asks the server whether demo
          seeding is permitted and returns null when it is not, so there is
          nothing here at all in a real workspace. */}
      <DemoSeedCard />

      <Card className="shadow-none">
        <CardHeader>
          <CardTitle className="text-base">Pricing &amp; Markups</CardTitle>
          <CardDescription>
            These values drive all quote calculations. Changes apply to new
            quotes; existing quotes use their saved numbers.
          </CardDescription>
        </CardHeader>

        <CardContent className="space-y-6">
          {/* Labor */}
          <GroupHeading>Labor rates</GroupHeading>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-6 gap-y-5">
            <PricingField
              label="Install labor billed rate"
              hint="The rate charged to the customer per hour of install labor."
              prefix="$"
              suffix="/hr"
              step="0.01"
              value={form.laborBilledRate}
              onChange={set("laborBilledRate")}
            />
            <PricingField
              label="Install labor loaded cost"
              hint="Your actual fully-loaded cost per hour (wages + burden)."
              prefix="$"
              suffix="/hr"
              step="0.01"
              value={form.laborLoadedCost}
              onChange={set("laborLoadedCost")}
            />
            <PricingField
              label="Default minutes per fixture"
              hint="Average install time per fixture used when auto-pricing new quotes."
              suffix="min"
              value={form.minutesPerFixture}
              onChange={set("minutesPerFixture")}
            />
            <PricingField
              label="Crew productivity"
              hint="How many fixtures a crew can install per day (for scheduling estimates)."
              suffix="fixtures/day"
              value={form.crewProductivity}
              onChange={set("crewProductivity")}
            />
          </div>

          {/* Materials */}
          <GroupHeading>Materials</GroupHeading>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-6 gap-y-5">
            <PricingField
              label="Material markup"
              hint="Percentage added above wholesale cost when billing materials to the customer."
              suffix="%"
              step="0.1"
              value={form.materialMarkupPct}
              onChange={set("materialMarkupPct")}
            />
            <PricingField
              label="Deposit"
              hint="Percentage of net investment collected as a deposit upon contract signing."
              suffix="%"
              step="0.1"
              value={form.depositPct}
              onChange={set("depositPct")}
            />
          </div>

          {/* Incentives */}
          <GroupHeading>ComEd incentives — projects can override</GroupHeading>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-6 gap-y-5">
            <PricingField
              label="Default ComEd incentive"
              hint="$/watt reduced paid by ComEd under the Energy Efficiency Program (turnkey only). This is the DEFAULT — a project whose utility pays a different rate can override it on its own form, and only projects with no rate of their own use this one."
              prefix="$"
              suffix="/W reduced"
              step="0.01"
              value={form.incentivePerWatt}
              onChange={set("incentivePerWatt")}
            />
            <PricingField
              label="Made-in-Illinois bonus"
              hint="Additional incentive percentage for qualifying IL-manufactured fixtures."
              suffix="%"
              step="0.1"
              value={form.madeInIllinoisBonusPct}
              onChange={set("madeInIllinoisBonusPct")}
            />
          </div>

          {/* Energy */}
          <GroupHeading>
            Energy savings defaults — projects can override
          </GroupHeading>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-6 gap-y-5">
            <PricingField
              label="Default energy rate"
              hint="Average blended electricity cost used for savings calculations. This is the DEFAULT — projects can override it, since a tariff belongs to the site rather than to the company."
              prefix="$"
              suffix="/kWh"
              step="0.001"
              value={form.energyRatePerKwh}
              onChange={set("energyRatePerKwh")}
            />
            <PricingField
              label="Default annual operating hours"
              hint="How many hours per year the lights are on (used for kWh/yr and payback). This is the DEFAULT — a two-shift warehouse can override it on its own form."
              suffix="hrs/yr"
              value={form.annualOperatingHours}
              onChange={set("annualOperatingHours")}
            />
          </div>
        </CardContent>

        <CardFooter className="border-t pt-4 flex flex-wrap items-center justify-between gap-3">
          <p className="text-xs text-muted-foreground">
            {dirty ? "You have unsaved changes." : "All changes saved."}
          </p>
          <Button
            onClick={() => saveMut.mutate()}
            disabled={!dirty || saveMut.isPending}
            className="gap-1.5"
          >
            {saveMut.isPending ? (
              <Spinner className="size-4" />
            ) : (
              <IconDeviceFloppy className="size-4" />
            )}
            {saveMut.isPending ? "Saving…" : "Save all settings"}
          </Button>
        </CardFooter>
      </Card>

      <CompanyDefaultsEditor />
      <CompanyKnowledgeSection />
    </div>
  );
}
