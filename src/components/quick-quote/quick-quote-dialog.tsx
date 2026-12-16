/**
 * Quick Quote (step 1): describe a job in plain language, review what Lumen
 * read from it, answer focused questions, and save it as a Quick Quote draft.
 *
 * Separate from the dashboard research chat on purpose — that chat stays
 * general and read-only. No proposal is generated here.
 */

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import {
  IconAlertTriangle,
  IconBolt,
  IconCheck,
  IconExternalLink,
  IconFileInvoice,
  IconPlus,
  IconSparkles,
  IconTrash,
} from "@tabler/icons-react";
import {
  Fragment,
  type Ref,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
} from "react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  NativeSelect,
  NativeSelectOption,
} from "@/components/ui/native-select";
import { Skeleton } from "@/components/ui/skeleton";
import { Spinner } from "@/components/ui/spinner";
import { Textarea } from "@/components/ui/textarea";
import {
  COST_UNIT_LABEL,
  type Cost,
  type CostUnit,
  type DisclosedDefault,
  type FieldSource,
  type QuickQuoteAttachment,
  type QuickQuoteIntake,
  type QuickQuoteLine,
  type QuoteOrigin,
  type UploadOrigin,
  QUICK_QUOTE_EXAMPLE,
  emptyIntake,
  emptyLine,
  pruneResolvedQuestions,
  suggestProjectName,
  withUnitQuestions,
} from "@/lib/quickQuote";
import { cn } from "@/lib/utils";
import {
  additionalCostTotal,
  buildProposalSheet,
  proposalBlockers,
  quickQuotePriceSummary,
} from "@/lib/quickQuoteProposal";
import { AdditionalCostsEditor } from "@/components/quick-quote/additional-costs-editor";
import {
  type BadgeFn,
  LaborTimeEditor,
  LineDetailsSection,
  ProjectDetailsSection,
  ProjectPricingDetails,
} from "@/components/quick-quote/intake-details";
import { UploadPanel } from "@/components/quick-quote/upload-panel";
import { extractQuickQuote } from "@/services/ai/quickQuoteExtract";
import { generateQuickQuoteProposal } from "@/services/db/quickQuoteProposalService";
import {
  expectedTotals,
  splitValidationNotes,
} from "@/lib/quickQuoteInstructions";
import { SourcePicker } from "@/components/quick-quote/source-picker";
import {
  deleteQuickQuoteDraft,
  getQuickQuoteDraft,
  listQuickQuoteDrafts,
  saveQuickQuoteDraft,
} from "@/services/db/quickQuoteService";

export const QUICK_QUOTE_DRAFTS_KEY = ["quick-quote-drafts"];

function newClientId(): string {
  return typeof crypto !== "undefined" && "randomUUID" in crypto
    ? crypto.randomUUID()
    : `qq-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

const SOURCE_LABEL: Record<FieldSource, string> = {
  user: "From you",
  previous_quote: "Previous quote",
  default: "Workspace default",
  missing: "Missing",
  upload: "From upload",
};

function SourceBadge({
  source,
  origin,
  upload,
}: {
  source: FieldSource;
  origin?: QuoteOrigin;
  upload?: UploadOrigin;
}) {
  return (
    <Badge
      variant="outline"
      title={
        origin
          ? `From ${origin.quoteNumber}${origin.lineDescription ? ` (“${origin.lineDescription}”)` : ""}, ${origin.dateLabel} ${origin.date.slice(0, 10)}`
          : upload
            ? `Read from the uploaded document “${upload.filename}”`
            : undefined
      }
      className={cn(
        "text-[10px] font-medium",
        source === "previous_quote" &&
          "border-violet-500/40 text-violet-700 dark:text-violet-400",
        source === "user" &&
          "border-emerald-500/40 text-emerald-700 dark:text-emerald-400",
        source === "default" &&
          "border-sky-500/40 text-sky-700 dark:text-sky-400",
        source === "missing" &&
          "border-amber-500/40 text-amber-700 dark:text-amber-400",
        source === "upload" &&
          "border-indigo-500/40 text-indigo-700 dark:text-indigo-400",
      )}
    >
      {source === "previous_quote" && origin
        ? `${origin.quoteNumber} · ${origin.date.slice(0, 10)}`
        : source === "upload" && upload
          ? `From upload · ${upload.filename}`
          : SOURCE_LABEL[source]}
    </Badge>
  );
}

function StatusBadge({ ready }: { ready: boolean }) {
  return ready ? (
    <Badge className="bg-emerald-600 text-white">Ready for proposal</Badge>
  ) : (
    <Badge
      variant="outline"
      className="border-amber-500/50 text-amber-700 dark:text-amber-400"
    >
      Incomplete
    </Badge>
  );
}

const parseNum = (v: string): number | null => {
  const t = v.replace(/[$,\s]/g, "");
  if (!t) return null;
  const n = Number(t);
  return Number.isFinite(n) && n >= 0 ? n : null;
};

// ── Cost editor ──────────────────────────────────────────────────────────────

function CostEditor({
  label,
  cost,
  onChange,
}: {
  label: string;
  cost: Cost;
  onChange: (c: Cost) => void;
}) {
  return (
    <div className="space-y-1">
      <div className="flex items-center gap-1.5">
        <span className="text-xs text-muted-foreground">{label}</span>
        <SourceBadge
          source={cost.source}
          origin={cost.origin}
          upload={cost.upload}
        />
      </div>
      <div className="flex gap-1.5">
        <Input
          aria-label={`${label} amount`}
          inputMode="decimal"
          placeholder="$ —"
          className="h-8 w-24"
          value={cost.amount ?? ""}
          onChange={(e) => {
            const amount = parseNum(e.target.value);
            onChange({
              amount,
              unit: amount === null ? null : (cost.unit ?? "unknown"),
              source: amount === null ? "missing" : "user",
              edited: true,
            });
          }}
        />
        <NativeSelect
          aria-label={`${label} unit`}
          className="h-8"
          value={cost.unit ?? ""}
          disabled={cost.amount === null}
          onChange={(e) =>
            onChange({
              ...cost,
              origin: undefined,
              upload: undefined,
              unit: (e.target.value || null) as CostUnit | null,
              source: cost.amount === null ? "missing" : "user",
              edited: true,
            })
          }
        >
          <NativeSelectOption value="">Unit…</NativeSelectOption>
          {(Object.keys(COST_UNIT_LABEL) as CostUnit[]).map((u) => (
            <NativeSelectOption key={u} value={u}>
              {COST_UNIT_LABEL[u]}
            </NativeSelectOption>
          ))}
        </NativeSelect>
      </div>
    </div>
  );
}

// ── Dialog ───────────────────────────────────────────────────────────────────

/** What the dashboard may ask of an open Quick Quote before switching drafts. */
export type QuickQuoteHandle = {
  /** True when a not-yet-generated draft (or typed request) is open. */
  isUnfinished: () => boolean;
  clientRequestId: () => string;
  /** Saves unsaved hand edits, if any. Resolves when done. */
  flush: () => Promise<void>;
};

export function QuickQuoteDialog({
  open,
  draftId,
  onOpenChange,
  handleRef,
  appendText,
}: {
  open: boolean;
  /** Reopen an existing draft; null starts a new one. */
  draftId: number | null;
  onOpenChange: (open: boolean) => void;
  handleRef?: Ref<QuickQuoteHandle>;
  /** A request to add to the open draft: prefilled into the clarification box, never applied silently. */
  appendText?: { nonce: number; text: string } | null;
}) {
  const qc = useQueryClient();
  const [clientId, setClientId] = useState(newClientId);
  const [savedId, setSavedId] = useState<number | null>(null);
  const [request, setRequest] = useState("");
  const [clarifications, setClarifications] = useState<string[]>([]);
  const [intake, setIntake] = useState<QuickQuoteIntake | null>(null);
  const [defaults, setDefaults] = useState<DisclosedDefault[]>([]);
  const [clarify, setClarify] = useState("");
  const [origin, setOrigin] = useState<"dashboard" | "lumen">("dashboard");
  const [context, setContext] = useState<{ text: string; messageId: number }[]>(
    [],
  );
  const [pendingExtraction, setPendingExtraction] = useState(false);
  const [attachments, setAttachments] = useState<QuickQuoteAttachment[]>([]);
  const intakeRef = useRef<QuickQuoteIntake | null>(null);
  intakeRef.current = intake;
  const autoExtracted = useRef<number | null>(null);
  const [aiError, setAiError] = useState<string | null>(null);
  const [dirty, setDirty] = useState(false);
  const [generated, setGenerated] = useState<{
    projectId: number;
    wordingSource: "ai" | "standard" | null;
    notes: string[];
  } | null>(null);
  const saving = useRef(false);

  // Reset or load whenever the dialog opens.
  const loaded = useQuery({
    queryKey: ["quick-quote-draft", draftId],
    queryFn: () => getQuickQuoteDraft({ data: draftId as number }),
    enabled: open && draftId !== null,
    staleTime: 0,
    gcTime: 0,
  });

  useEffect(() => {
    if (!open) return;
    if (draftId === null) {
      setClientId(newClientId());
      setSavedId(null);
      setRequest("");
      setClarifications([]);
      setIntake(null);
      setDefaults([]);
      setClarify("");
      setAiError(null);
      setDirty(false);
      setGenerated(null);
      setOrigin("dashboard");
      setContext([]);
      setPendingExtraction(false);
      setAttachments([]);
    }
  }, [open, draftId]);

  useEffect(() => {
    const d = loaded.data;
    if (!open || draftId === null || !d) return;
    setClientId(d.clientRequestId);
    setSavedId(d.id);
    setRequest(d.payload.request);
    setClarifications(d.payload.clarifications ?? []);
    setIntake(d.payload.intake);
    setDefaults(d.payload.defaults ?? []);
    setOrigin(d.payload.origin ?? "dashboard");
    setContext(d.payload.context ?? []);
    setPendingExtraction(d.payload.pendingExtraction === true && !d.projectId);
    // A reading interrupted by closing the dialog is shown as ready to retry.
    setAttachments(
      (d.payload.attachments ?? []).map((a) =>
        a.status === "processing" ? { ...a, status: "uploaded" } : a,
      ),
    );
    setClarify("");
    setAiError(null);
    setDirty(false);
    setGenerated(
      d.projectId
        ? { projectId: d.projectId, wordingSource: d.wordingSource, notes: [] }
        : null,
    );
  }, [loaded.data, open, draftId]);

  // Disclose the workspace markup as the starting value: shown, editable,
  // never applied without being on screen.
  useEffect(() => {
    const markup = defaults.find((d) => d.markupPct !== undefined)?.markupPct;
    if (!intake || markup === undefined) return;
    // Only fill a markup nobody has stated; an explicit 0% stays 0%.
    if (intake.pricing && intake.pricing.markupPct !== null) return;
    if (intake.pricing && intake.pricing.markupSource !== "missing") return;
    setIntake({
      ...intake,
      pricing: {
        salesTaxPct: null,
        ...intake.pricing,
        markupPct: markup,
        markupSource: "default",
      },
    });
  }, [defaults, intake]);

  const save = useMutation({
    mutationFn: (next: {
      intake: QuickQuoteIntake;
      clarifications: string[];
      defaults: DisclosedDefault[];
      pendingExtraction?: boolean;
      attachments?: QuickQuoteAttachment[];
    }) =>
      saveQuickQuoteDraft({
        data: {
          id: savedId,
          clientRequestId: clientId,
          payload: {
            version: 1,
            request,
            clarifications: next.clarifications,
            intake: next.intake,
            defaults: next.defaults,
            origin,
            context,
            pendingExtraction: next.pendingExtraction ?? pendingExtraction,
            attachments: next.attachments ?? attachments,
          },
        },
      }),
    onSuccess: (row) => {
      setSavedId(row.id);
      setDirty(false);
      qc.invalidateQueries({ queryKey: QUICK_QUOTE_DRAFTS_KEY });
    },
    onError: (e) =>
      toast.error(e instanceof Error ? e.message : "Couldn't save the draft."),
    onSettled: () => {
      saving.current = false;
    },
  });

  const doSave = (
    next: {
      intake: QuickQuoteIntake;
      clarifications: string[];
      defaults: DisclosedDefault[];
      pendingExtraction?: boolean;
      attachments?: QuickQuoteAttachment[];
    } = { intake: intake as QuickQuoteIntake, clarifications, defaults },
  ) => {
    if (saving.current || !next.intake) return Promise.resolve();
    saving.current = true;
    return save.mutateAsync(next).then(
      () => undefined,
      () => undefined,
    );
  };

  const extract = useMutation({
    mutationFn: (args: {
      clarifications: string[];
      current: QuickQuoteIntake | null;
    }) =>
      extractQuickQuote({
        data: {
          request,
          clarifications: args.clarifications,
          context: context.map((c) => c.text),
          current: args.current,
        },
      }),
    onSuccess: (res, args) => {
      setDefaults(res.defaults);
      setAiError(res.error);
      if (res.error) {
        // A failed reading never touches the draft: the request, the
        // clarification being typed and every manual edit stay as they
        // are. Only when AI isn't set up at all does an empty review open,
        // so the job can still be entered by hand — a temporary failure
        // keeps the user on their request (nothing is falsely "missing").
        if (!args.current && !res.aiConfigured) setIntake(res.intake);
        return;
      }
      setIntake(res.intake);
      setClarifications(args.clarifications);
      setClarify("");
      setPendingExtraction(false);
      void doSave({
        intake: res.intake,
        clarifications: args.clarifications,
        defaults: res.defaults,
        pendingExtraction: false,
      });
    },
    onError: (e) =>
      setAiError(
        e instanceof Error ? e.message : "Lumen couldn't read that request.",
      ),
  });

  const generate = useMutation({
    mutationFn: (current: QuickQuoteIntake) =>
      generateQuickQuoteProposal({
        data: {
          id: savedId,
          clientRequestId: clientId,
          payload: {
            version: 1,
            request,
            clarifications,
            intake: current,
            defaults,
            origin,
            context,
            pendingExtraction: false,
            attachments,
          },
        },
      }),
    onSuccess: (res) => {
      setSavedId(res.draft.id);
      setIntake(res.draft.payload.intake);
      setDirty(false);
      setGenerated({
        projectId: res.projectId,
        wordingSource: res.wordingSource,
        notes: res.notes,
      });
      qc.invalidateQueries({ queryKey: QUICK_QUOTE_DRAFTS_KEY });
      qc.invalidateQueries({ queryKey: ["dashboard"] });
      toast.success(
        res.alreadyGenerated
          ? "This Quick Quote already has a draft proposal."
          : "Draft proposal created.",
      );
    },
    onError: (e) =>
      toast.error(
        e instanceof Error ? e.message : "Couldn't create the draft proposal.",
      ),
  });

  const update = (fn: (i: QuickQuoteIntake) => QuickQuoteIntake) => {
    setIntake((prev) => (prev ? pruneResolvedQuestions(fn(prev)) : prev));
    setDirty(true);
  };
  /** After an upload/reading: keep the attachment list on the saved draft. */
  const saveAttachments = (next: QuickQuoteAttachment[]) => {
    const current = intakeRef.current;
    if (!current || locked) return;
    if (saving.current) {
      setDirty(true);
      return;
    }
    void doSave({
      intake: current,
      clarifications,
      defaults,
      attachments: next,
    });
  };
  const updateLine = (id: string, fn: (l: QuickQuoteLine) => QuickQuoteLine) =>
    update((i) => ({
      ...i,
      lines: i.lines.map((l) => (l.id === id ? fn(l) : l)),
    }));

  // One completeness check — the same one the saved draft status and the
  // Generate button use. Open questions are listed separately below.
  const blockers = intake ? proposalBlockers(intake) : [];
  const missing = blockers.filter((b) => !b.startsWith("Open question: "));
  const ready = !!intake && blockers.length === 0;
  const badgeFn: BadgeFn = (source, upload) => (
    <SourceBadge source={source} upload={upload} />
  );
  const laborDefault = defaults.find((d) => d.laborRatePerHour !== undefined);
  const busy = extract.isPending || save.isPending || generate.isPending;
  const preview =
    intake && blockers.length === 0
      ? buildProposalSheet(intake, {
          estimatorName: "",
          estimatorEmail: "",
          quickQuoteRef: "preview",
          request,
        })
      : null;
  const locked = generated !== null;
  const price =
    intake && preview ? quickQuotePriceSummary(intake, preview) : null;
  const suggestion = intake ? suggestProjectName(intake) : null;
  // Budgets and lump sums not listed as their own additional-cost row.
  const otherCharges =
    intake && price
      ? price.projectCharges -
        (intake.additionalCosts ?? [])
          .filter((c) => c.basis === "lump_sum")
          .reduce((n, c) => n + (c.amount ?? 0), 0)
      : 0;

  // The user's own expected figures, compared AFTER computing independently.
  const expected = expectedTotals(splitValidationNotes(request).validation);
  const comparisons =
    intake && price
      ? (
          [
            ["Fixtures", expected.fixtures, price.fixtures, false],
            ["Material", expected.material, price.materialCost, true],
            ["Labor", expected.labor, price.labor, true],
            ["Proposal total", expected.total, price.total, true],
          ] as const
        ).filter(([, want]) => want !== null)
      : [];

  // A Lumen handoff arrives with the request but not yet read: read it once.
  useEffect(() => {
    if (!open || !pendingExtraction || savedId === null || !intake) return;
    if (autoExtracted.current === savedId || extract.isPending) return;
    autoExtracted.current = savedId;
    extract.mutate({ clarifications, current: intake });
  }, [open, pendingExtraction, savedId, intake, clarifications, extract]);

  // "Add to the current draft": prefill, never apply.
  useEffect(() => {
    if (appendText?.text) setClarify(appendText.text);
  }, [appendText]);

  useImperativeHandle(handleRef, () => ({
    isUnfinished: () =>
      open && !locked && (intake !== null || request.trim() !== ""),
    clientRequestId: () => clientId,
    flush: async () => {
      if (open && dirty && intake && !locked) await doSave();
    },
  }));

  const close = (next: boolean) => {
    if (
      !next &&
      (dirty || (!intake && savedId === null && attachments.length > 0)) &&
      !window.confirm(
        "You have unsaved changes to this Quick Quote draft. Close anyway?",
      )
    ) {
      return;
    }
    onOpenChange(next);
  };

  return (
    <Dialog open={open} onOpenChange={close}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-3xl">
        <DialogHeader>
          <DialogTitle className="flex flex-wrap items-center gap-2">
            <IconBolt className="size-5 text-primary" />
            {intake ? "Quick Quote draft" : "Quick Quote"}
            {intake &&
              (locked ? (
                <Badge className="bg-primary text-primary-foreground">
                  Proposal generated
                </Badge>
              ) : (
                <StatusBadge ready={ready} />
              ))}
            {savedId !== null && (
              <span className="text-xs font-normal text-muted-foreground">
                {dirty ? "Unsaved changes" : "Saved"}
              </span>
            )}
          </DialogTitle>
          <DialogDescription>
            {intake
              ? "Check what Lumen read from your request. Edit anything, answer open questions, and save. No proposal is created yet."
              : "Describe the job in plain language. Lumen will pull out the details for you to review."}
          </DialogDescription>
        </DialogHeader>

        {draftId !== null && loaded.isLoading ? (
          <Skeleton className="h-64 w-full" />
        ) : draftId !== null && loaded.isFetched && !loaded.data ? (
          <p className="text-sm text-muted-foreground">
            This Quick Quote draft couldn't be found.
          </p>
        ) : !intake ? (
          <div className="space-y-3">
            <Textarea
              aria-label="Describe the job"
              rows={6}
              value={request}
              onChange={(e) => setRequest(e.target.value)}
              placeholder={QUICK_QUOTE_EXAMPLE}
            />
            <div className="rounded-md border border-dashed bg-muted/40 p-3 text-sm">
              <p className="mb-1 text-xs font-medium text-muted-foreground">
                Example
              </p>
              <p className="italic">“{QUICK_QUOTE_EXAMPLE}”</p>
              <Button
                variant="link"
                size="sm"
                className="h-auto px-0"
                onClick={() => setRequest(QUICK_QUOTE_EXAMPLE)}
              >
                Use this example
              </Button>
            </div>
            <UploadPanel
              attachments={attachments}
              setAttachments={setAttachments}
              intake={null}
              disabled={extract.isPending}
            />
            {aiError && <ErrorNote text={aiError} />}
          </div>
        ) : (
          <div className="space-y-5">
            {locked && generated && (
              <div className="space-y-2 rounded-md border border-primary/30 bg-primary/5 p-3 text-sm">
                <p className="font-medium">
                  A draft proposal was created from this Quick Quote.
                </p>
                <p className="text-muted-foreground">
                  It's a normal project with an unsent draft quote. Everyone in
                  your workspace can see it, like any other project. This Quick
                  Quote draft stays private to you and is kept below, unchanged,
                  for reference.
                  {generated.wordingSource === "standard" &&
                    " The scope uses your workspace's standard wording because AI wording wasn't available or didn't pass checks; edit it on the quote."}
                </p>
                {generated.notes.length > 0 && (
                  <ul className="list-disc pl-5 text-xs text-muted-foreground">
                    {generated.notes.map((n) => (
                      <li key={n}>{n}</li>
                    ))}
                  </ul>
                )}
                <Link
                  to="/quote/$projectId"
                  params={{ projectId: String(generated.projectId) }}
                  className={cn(buttonVariants({ size: "sm" }), "gap-1.5")}
                >
                  <IconExternalLink className="size-4" />
                  Open draft proposal
                </Link>
              </div>
            )}
            <fieldset disabled={locked} className="min-w-0 space-y-5">
              <div>
                <Label className="text-xs text-muted-foreground">
                  Original request
                </Label>
                <blockquote className="mt-1 whitespace-pre-wrap rounded-md border-l-2 border-primary/50 bg-muted/40 px-3 py-2 text-sm">
                  {request || (
                    <span className="italic text-muted-foreground">
                      No typed request — started from an uploaded photo/scan.
                    </span>
                  )}
                </blockquote>
                {intake.proposalFormat === "one_page" && (
                  <p className="mt-2 flex items-center gap-1.5 text-xs text-muted-foreground">
                    <Badge variant="secondary" className="text-[10px]">
                      One-page proposal
                    </Badge>
                    You asked for a one-page proposal. It's kept with the draft
                    and noted on the quote, whose one-page Proposal Summary you
                    can use; the full quote document isn't limited to one page.
                  </p>
                )}
                {clarifications.length > 0 && (
                  <ul className="mt-2 space-y-1 text-xs text-muted-foreground">
                    {clarifications.map((c, i) => (
                      // biome-ignore lint/suspicious/noArrayIndexKey: append-only history
                      <li key={i}>
                        Clarification {i + 1}: {c}
                      </li>
                    ))}
                  </ul>
                )}
              </div>

              {origin === "lumen" && (
                <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
                  <Badge variant="secondary" className="text-[10px]">
                    From Lumen chat
                  </Badge>
                  Your request was carried over from dashboard Lumen.
                </p>
              )}
              {context.length > 0 && (
                <div className="rounded-md border bg-muted/30 p-3 text-sm">
                  <p className="text-xs font-medium text-muted-foreground">
                    Carried over from your earlier Lumen messages (your words
                    only)
                  </p>
                  <ul className="mt-1 space-y-1">
                    {context.map((c) => (
                      <li key={c.messageId} className="flex items-start gap-2">
                        <span className="flex-1">“{c.text}”</span>
                        {pendingExtraction && (
                          <Button
                            variant="ghost"
                            size="sm"
                            className="h-6 px-2 text-xs"
                            onClick={() =>
                              setContext((all) =>
                                all.filter((x) => x.messageId !== c.messageId),
                              )
                            }
                          >
                            Don't use
                          </Button>
                        )}
                      </li>
                    ))}
                  </ul>
                </div>
              )}
              <UploadPanel
                attachments={attachments}
                setAttachments={setAttachments}
                intake={intake}
                compact
                disabled={locked || busy}
                onApply={(next) => {
                  intakeRef.current = next;
                  setIntake(next);
                  setDirty(true);
                }}
                onChanged={saveAttachments}
              />
              {(intake.notices ?? []).map((n) => (
                <p
                  key={n}
                  className="rounded-md border border-sky-500/40 bg-sky-500/5 p-2.5 text-sm"
                >
                  {n}
                </p>
              ))}
              <SourcePicker
                key={clientId}
                intake={intake}
                ready={!pendingExtraction}
                onApply={(next) => {
                  update(() => next);
                  toast.success(
                    "Previous quote applied to the intake. Review it, then save or generate.",
                  );
                }}
                onContinueFromScratch={() =>
                  update((i) =>
                    i.sourceQuote?.status === "pending_selection"
                      ? { ...i, sourceQuote: null }
                      : i,
                  )
                }
              />
              {pendingExtraction && (
                <div className="flex items-center gap-2 rounded-md border border-dashed p-3 text-sm">
                  {extract.isPending ? (
                    <>
                      <Spinner className="size-4" /> Reading your request…
                    </>
                  ) : (
                    <>
                      <span className="flex-1">
                        Lumen hasn't read this request yet.
                      </span>
                      <Button
                        size="sm"
                        className="gap-1.5"
                        onClick={() =>
                          intake &&
                          extract.mutate({ clarifications, current: intake })
                        }
                      >
                        <IconSparkles className="size-4" />
                        Extract requirements
                      </Button>
                    </>
                  )}
                </div>
              )}

              {aiError && <ErrorNote text={aiError} />}

              <div className="grid gap-3 sm:grid-cols-2">
                {(
                  [
                    ["customer", "Customer"],
                    ["projectName", "Project name"],
                    ["location", "Location (as written)"],
                  ] as const
                ).map(([key, label]) => (
                  <div key={key} className="space-y-1">
                    <div className="flex items-center gap-1.5">
                      <Label htmlFor={`qq-${key}`}>{label}</Label>
                      <SourceBadge
                        source={intake[key].source}
                        upload={intake[key].upload}
                      />
                    </div>
                    <Input
                      id={`qq-${key}`}
                      value={intake[key].value ?? ""}
                      placeholder="Not provided"
                      onChange={(e) => {
                        const v = e.target.value;
                        update((i) => ({
                          ...i,
                          [key]: {
                            value: v.trim() ? v : null,
                            source: v.trim() ? "user" : "missing",
                            edited: true,
                          },
                        }));
                      }}
                    />
                    {key === "projectName" && suggestion && (
                      <p className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
                        <span>
                          Suggestion (not used unless you accept it): “
                          {suggestion}”
                        </span>
                        <Button
                          variant="link"
                          size="sm"
                          className="h-auto px-0 text-xs"
                          onClick={() =>
                            update((i) => ({
                              ...i,
                              projectName: {
                                value: suggestion,
                                source: "user",
                                edited: true,
                              },
                            }))
                          }
                        >
                          Use suggestion
                        </Button>
                      </p>
                    )}
                  </div>
                ))}
                <div className="space-y-1">
                  <div className="flex items-center gap-1.5">
                    <Label htmlFor="qq-scope">Turnkey or labor-only</Label>
                    <SourceBadge source={intake.scope.source} />
                  </div>
                  <NativeSelect
                    id="qq-scope"
                    className="w-full"
                    value={intake.scope.value ?? ""}
                    onChange={(e) => {
                      const v = (e.target.value || null) as
                        | "turnkey"
                        | "labor_only"
                        | null;
                      update((i) => ({
                        ...i,
                        scope: { value: v, source: v ? "user" : "missing" },
                      }));
                    }}
                  >
                    <NativeSelectOption value="">
                      Not specified
                    </NativeSelectOption>
                    <NativeSelectOption value="turnkey">
                      Turnkey (material + labor)
                    </NativeSelectOption>
                    <NativeSelectOption value="labor_only">
                      Labor-only
                    </NativeSelectOption>
                  </NativeSelect>
                </div>
              </div>

              <ProjectDetailsSection
                intake={intake}
                update={update}
                badge={badgeFn}
              />

              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <Label>Fixture / product lines</Label>
                  <Button
                    variant="outline"
                    size="sm"
                    className="gap-1"
                    onClick={() =>
                      update((i) => ({
                        ...i,
                        lines: [...i.lines, emptyLine()],
                      }))
                    }
                  >
                    <IconPlus className="size-3.5" /> Add line
                  </Button>
                </div>
                {intake.lines.length === 0 && (
                  <p className="text-sm text-muted-foreground">
                    No product lines yet.
                  </p>
                )}
                {intake.lines.map((l, idx) => (
                  <div key={l.id} className="rounded-md border p-3">
                    <div className="flex flex-wrap items-end gap-3">
                      <div className="min-w-40 flex-1 space-y-1">
                        <div className="flex items-center gap-1.5">
                          <span className="text-xs text-muted-foreground">
                            Line {idx + 1} existing fixture
                          </span>
                          <SourceBadge
                            source={
                              l.existingFixture
                                ? (l.productSource ?? "user")
                                : "missing"
                            }
                            origin={l.basedOn}
                          />
                        </div>
                        <Input
                          aria-label={`Line ${idx + 1} existing fixture`}
                          className="h-8"
                          value={l.existingFixture ?? ""}
                          placeholder="Fixture being replaced (optional)"
                          onChange={(e) => {
                            const v = e.target.value;
                            updateLine(l.id, (x) => ({
                              ...x,
                              existingFixture: v.trim() ? v : null,
                            }));
                          }}
                        />
                      </div>
                      <div className="min-w-40 flex-1 space-y-1">
                        <div className="flex items-center gap-1.5">
                          <span className="text-xs text-muted-foreground">
                            Replacement product
                          </span>
                          <SourceBadge
                            source={
                              l.product
                                ? (l.productSource ?? "user")
                                : "missing"
                            }
                            origin={l.basedOn}
                            upload={l.upload}
                          />
                        </div>
                        <Input
                          aria-label={`Line ${idx + 1} replacement product`}
                          className="h-8"
                          value={l.product ?? ""}
                          placeholder="Product / fixture"
                          onChange={(e) => {
                            const v = e.target.value;
                            updateLine(l.id, (x) => ({
                              ...x,
                              product: v.trim() ? v : null,
                              productSource: "user",
                            }));
                          }}
                        />
                      </div>
                      <div className="space-y-1">
                        <div className="flex items-center gap-1.5">
                          <span className="text-xs text-muted-foreground">
                            Qty
                          </span>
                          <SourceBadge
                            source={
                              l.quantity !== null
                                ? (l.quantitySource ?? "user")
                                : "missing"
                            }
                            origin={l.basedOn}
                            upload={l.upload}
                          />
                        </div>
                        <Input
                          aria-label={`Line ${idx + 1} quantity`}
                          inputMode="numeric"
                          className="h-8 w-20"
                          value={l.quantity ?? ""}
                          onChange={(e) => {
                            const n = parseNum(e.target.value);
                            updateLine(l.id, (x) => ({
                              ...x,
                              quantity: n === null ? null : Math.round(n),
                              quantitySource: "user",
                              quantityEdited: true,
                            }));
                          }}
                        />
                      </div>
                      <CostEditor
                        label="Material cost"
                        cost={l.material}
                        onChange={(c) =>
                          updateLine(l.id, (x) => ({ ...x, material: c }))
                        }
                      />
                      <CostEditor
                        label="Labor cost"
                        cost={l.labor}
                        onChange={(c) =>
                          updateLine(l.id, (x) => ({ ...x, labor: c }))
                        }
                      />
                      {l.labor.unit === "per_hour" && (
                        <LaborTimeEditor
                          idx={idx}
                          hours={l.laborHours}
                          badge={
                            <SourceBadge
                              source={
                                l.laborHours?.value != null ? "user" : "missing"
                              }
                            />
                          }
                          onChange={(h) =>
                            updateLine(l.id, (x) => ({ ...x, laborHours: h }))
                          }
                        />
                      )}
                      <Button
                        variant="ghost"
                        size="icon"
                        aria-label={`Remove line ${idx + 1}`}
                        onClick={() =>
                          update((i) => ({
                            ...i,
                            lines: i.lines.filter((x) => x.id !== l.id),
                          }))
                        }
                      >
                        <IconTrash className="size-4" />
                      </Button>
                    </div>
                    <LineDetailsSection
                      line={l}
                      idx={idx}
                      intake={intake}
                      updateLine={updateLine}
                      badge={badgeFn}
                    />
                  </div>
                ))}
              </div>

              <AdditionalCostsEditor
                intake={intake}
                update={update}
                badge={(c) => (
                  <SourceBadge
                    source={
                      c.amount === null && !c.description ? "missing" : c.source
                    }
                    upload={c.upload}
                  />
                )}
              />

              <ProjectPricingDetails
                intake={intake}
                update={update}
                badge={badgeFn}
              />

              <div className="grid gap-3 sm:grid-cols-2">
                {(
                  [
                    ["requirements", "Other requirements"],
                    ["exclusions", "Exclusions"],
                  ] as const
                ).map(([key, label]) => (
                  <div key={key} className="space-y-1">
                    <Label htmlFor={`qq-${key}`}>{label}</Label>
                    <Textarea
                      id={`qq-${key}`}
                      rows={3}
                      placeholder="One per line"
                      value={intake[key].join("\n")}
                      onChange={(e) => {
                        const v = e.target.value.split("\n");
                        update((i) => ({ ...i, [key]: v }));
                      }}
                      onBlur={() =>
                        update((i) => ({
                          ...i,
                          [key]: i[key].map((s) => s.trim()).filter(Boolean),
                        }))
                      }
                    />
                  </div>
                ))}
              </div>

              {defaults.length > 0 && (
                <div className="rounded-md border border-sky-500/30 bg-sky-500/5 p-3 text-sm">
                  <p className="font-medium">
                    Existing workspace defaults (not applied automatically)
                  </p>
                  <ul className="mt-1 text-muted-foreground">
                    {defaults.map((d) => (
                      <li key={d.label}>
                        {d.label}: {d.value}
                      </li>
                    ))}
                  </ul>
                  {laborDefault?.laborRatePerHour !== undefined &&
                    intake.lines.some((l) => l.labor.amount === null) && (
                      <Button
                        variant="outline"
                        size="sm"
                        className="mt-2"
                        onClick={() =>
                          update((i) =>
                            withUnitQuestions({
                              ...i,
                              lines: i.lines.map((l) =>
                                l.labor.amount === null
                                  ? {
                                      ...l,
                                      labor: {
                                        amount:
                                          laborDefault.laborRatePerHour as number,
                                        unit: "per_hour",
                                        source: "default",
                                      },
                                    }
                                  : l,
                              ),
                            }),
                          )
                        }
                      >
                        Use default labor rate where labor is missing
                      </Button>
                    )}
                </div>
              )}

              <div className="space-y-3 rounded-md border p-3">
                <p className="text-sm font-medium">Pricing for the proposal</p>
                <div className="flex flex-wrap gap-4">
                  {intake.scope.value !== "labor_only" && (
                    <div className="space-y-1">
                      <div className="flex items-center gap-1.5">
                        <Label htmlFor="qq-markup">Material markup %</Label>
                        <SourceBadge
                          source={intake.pricing?.markupSource ?? "missing"}
                        />
                      </div>
                      <Input
                        id="qq-markup"
                        inputMode="decimal"
                        className="h-8 w-24"
                        value={intake.pricing?.markupPct ?? ""}
                        onChange={(e) => {
                          const v = parseNum(e.target.value);
                          update((i) => ({
                            ...i,
                            pricing: {
                              salesTaxPct: null,
                              ...i.pricing,
                              markupPct: v,
                              markupSource: v === null ? "missing" : "user",
                              markupEdited: true,
                            },
                          }));
                        }}
                      />
                    </div>
                  )}
                  <div className="space-y-1">
                    <div className="flex items-center gap-1.5">
                      <Label htmlFor="qq-tax">Sales tax % (optional)</Label>
                      {intake.pricing?.taxSource === "user" && (
                        <SourceBadge source="user" />
                      )}
                    </div>
                    <Input
                      id="qq-tax"
                      inputMode="decimal"
                      className="h-8 w-24"
                      placeholder="None"
                      value={intake.pricing?.salesTaxPct ?? ""}
                      onChange={(e) => {
                        const v = parseNum(e.target.value);
                        update((i) => ({
                          ...i,
                          pricing: {
                            markupPct: null,
                            markupSource: "missing",
                            ...i.pricing,
                            salesTaxPct: v,
                            taxSource: v === null ? "missing" : "user",
                            taxEdited: true,
                          },
                        }));
                      }}
                    />
                  </div>
                </div>
                {(intake.pricing?.laborMarkupPct === 0 ||
                  intake.pricing?.incentives === "none" ||
                  intake.pricing?.additionalCosts === "none") && (
                  <ul
                    className="space-y-0.5 text-xs"
                    data-testid="pricing-instructions"
                  >
                    {intake.pricing?.laborMarkupPct === 0 && (
                      <li className="flex items-center gap-1.5">
                        <SourceBadge source="user" /> Labor markup 0% — labor is
                        priced exactly as entered
                      </li>
                    )}
                    {intake.pricing?.incentives === "none" && (
                      <li className="flex items-center gap-1.5">
                        <SourceBadge source="user" /> No incentives
                      </li>
                    )}
                    {intake.pricing?.additionalCosts === "none" && (
                      <li className="flex items-center gap-1.5">
                        <SourceBadge source="user" /> No additional costs
                      </li>
                    )}
                  </ul>
                )}
                <p className="text-xs text-muted-foreground">
                  {intake.lines.some(
                    (l) =>
                      l.wattsBefore?.value != null ||
                      l.wattsAfter?.value != null,
                  ) || intake.pricing?.incentivesEnabled
                    ? "Wattage and incentives you supplied are carried to the quote; any rate left blank uses your workspace default there."
                    : "No incentives or energy savings are calculated, because no wattage or incentive program was provided."}{" "}
                  Costs are entered as costs; selling prices are calculated by
                  the standard pricing on the quote.
                </p>
                {!price && (
                  <p className="text-xs text-muted-foreground">
                    Totals appear here once everything above is filled in.
                  </p>
                )}
                {(intake.additionalCosts ?? []).length > 0 && (
                  <p
                    className="text-xs text-muted-foreground"
                    data-testid="qq-extra-pricing"
                  >
                    How additional costs are priced: they are added at cost —
                    the material markup is not applied to them, so nothing is
                    marked up twice. Sales tax, when entered, applies to the
                    whole proposal including them.
                  </p>
                )}
                {price && (
                  <div className="space-y-2" data-testid="qq-price-summary">
                    <div>
                      <p className="text-xs font-medium text-muted-foreground">
                        Base costs (before markup and tax)
                      </p>
                      <dl className="grid grid-cols-2 gap-x-4 gap-y-1 text-sm sm:grid-cols-4">
                        <dt className="text-muted-foreground">Fixtures</dt>
                        <dd className="font-medium tabular-nums">
                          {price.fixtures}
                        </dd>
                        {intake.scope.value !== "labor_only" && (
                          <>
                            <dt className="text-muted-foreground">Material</dt>
                            <dd className="font-medium tabular-nums">
                              {fmt(price.materialCost)}
                            </dd>
                          </>
                        )}
                        <dt className="text-muted-foreground">Labor</dt>
                        <dd className="font-medium tabular-nums">
                          {fmt(price.labor)}
                        </dd>
                        {price.misc > 0 && (
                          <>
                            <dt className="text-muted-foreground">
                              {intake.lines.some(
                                (l) =>
                                  l.misc?.label && /recycl/i.test(l.misc.label),
                              )
                                ? "Misc. (incl. recycling)"
                                : "Miscellaneous"}
                            </dt>
                            <dd className="font-medium tabular-nums">
                              {fmt(price.misc)}
                            </dd>
                          </>
                        )}
                        {price.recycling > 0 && (
                          <>
                            <dt className="text-muted-foreground">Recycling</dt>
                            <dd className="font-medium tabular-nums">
                              {fmt(price.recycling)}
                            </dd>
                          </>
                        )}
                        {otherCharges > 0.004 && (
                          <>
                            <dt className="text-muted-foreground">
                              Budgets &amp; lump sums
                            </dt>
                            <dd className="font-medium tabular-nums">
                              {fmt(otherCharges)}
                            </dd>
                          </>
                        )}
                        {(intake.additionalCosts ?? []).map((c) => {
                          // Per-fixture ones are already inside Misc/Recycling.
                          const t =
                            c.basis === "lump_sum"
                              ? additionalCostTotal(c, intake.lines).total
                              : null;
                          return t === null ? null : (
                            <Fragment key={c.id}>
                              <dt className="text-muted-foreground">
                                {c.description}
                              </dt>
                              <dd className="font-medium tabular-nums">
                                {fmt(t)}
                              </dd>
                            </Fragment>
                          );
                        })}
                        <dt className="text-muted-foreground">
                          Base cost total
                        </dt>
                        <dd className="font-semibold tabular-nums">
                          {fmt(price.baseCost)}
                        </dd>
                      </dl>
                    </div>
                    <div>
                      <p className="text-xs font-medium text-muted-foreground">
                        Selling price{" "}
                        {price.unresolvedCharges.length > 0
                          ? `(incomplete — excludes ${price.unresolvedCharges.map((c) => c.description).join(", ")} until its basis is confirmed)`
                          : price.confirmed
                            ? "(markup and tax confirmed)"
                            : "(estimate — confirm markup and tax above)"}
                      </p>
                      <dl className="grid grid-cols-2 gap-x-4 gap-y-1 text-sm sm:grid-cols-4">
                        {intake.scope.value !== "labor_only" && (
                          <>
                            <dt className="text-muted-foreground">
                              Material sell (+{price.markupPct}%
                              {intake.pricing?.markupSource === "default"
                                ? ", workspace default"
                                : ""}
                              )
                            </dt>
                            <dd className="tabular-nums">
                              {fmt(price.materialSell)}
                            </dd>
                          </>
                        )}
                        {price.incentives > 0 && (
                          <>
                            <dt className="text-muted-foreground">
                              Incentives
                            </dt>
                            <dd className="tabular-nums">
                              −{fmt(price.incentives)}
                            </dd>
                          </>
                        )}
                        <dt className="text-muted-foreground">
                          Sales tax
                          {intake.pricing?.taxSource === "user"
                            ? ` (${intake.pricing.salesTaxPct ?? 0}%)`
                            : " (none entered)"}
                        </dt>
                        <dd className="tabular-nums">{fmt(price.salesTax)}</dd>
                        <dt className="text-muted-foreground">
                          Selling price (proposal total)
                        </dt>
                        <dd
                          className="font-semibold tabular-nums"
                          data-testid="qq-proposal-total"
                        >
                          {fmt(price.total)}
                        </dd>
                      </dl>
                    </div>
                  </div>
                )}
              </div>

              {comparisons.length > 0 && (
                <div
                  className="rounded-md border p-3 text-sm"
                  data-testid="expected-check"
                >
                  <p className="text-xs font-medium text-muted-foreground">
                    Your expected figures (from your validation notes — not used
                    as inputs)
                  </p>
                  <ul className="mt-1 space-y-0.5">
                    {comparisons.map(([label, want, got, isMoney]) => {
                      const show = (n: number) =>
                        isMoney ? fmt(n) : String(n);
                      const same = Math.abs((want as number) - got) < 0.005;
                      return (
                        <li
                          key={label}
                          className={
                            same
                              ? "text-emerald-700 dark:text-emerald-400"
                              : "text-amber-700 dark:text-amber-400"
                          }
                        >
                          {label}: expected {show(want as number)} · calculated{" "}
                          {show(got)}
                          {same ? " — matches" : " — differs"}
                        </li>
                      );
                    })}
                  </ul>
                </div>
              )}

              {(intake.questions.length > 0 || missing.length > 0) && (
                <Card className="border-amber-500/40 bg-amber-500/5 py-3">
                  <CardHeader className="px-4 pb-0">
                    <CardTitle className="flex items-center gap-1.5 text-sm">
                      <IconAlertTriangle className="size-4 text-amber-600" />
                      Still needed before a proposal can be generated
                    </CardTitle>
                  </CardHeader>
                  <CardContent className="space-y-2 px-4 text-sm">
                    {intake.questions.length > 0 && (
                      <ul className="space-y-1">
                        {intake.questions.map((q) => (
                          <li key={q.id} className="flex items-start gap-2">
                            <span className="flex-1 font-medium">
                              {q.question}
                            </span>
                            <Button
                              variant="ghost"
                              size="sm"
                              className="h-6 px-2 text-xs"
                              onClick={() => {
                                update((i) => ({
                                  ...i,
                                  questions: i.questions.filter(
                                    (x) => x.id !== q.id,
                                  ),
                                }));
                              }}
                            >
                              Dismiss
                            </Button>
                          </li>
                        ))}
                      </ul>
                    )}
                    {missing.length > 0 && (
                      <p className="text-muted-foreground">
                        Missing: {missing.join(" · ")}
                      </p>
                    )}
                  </CardContent>
                </Card>
              )}
              {ready && (
                <p className="flex items-center gap-1.5 text-sm text-emerald-700 dark:text-emerald-400">
                  <IconCheck className="size-4" /> Everything needed for a
                  proposal is filled in.
                </p>
              )}

              <div className="space-y-1">
                <Label htmlFor="qq-clarify">
                  Answer a question or correct something
                </Label>
                <div className="flex gap-2">
                  <Input
                    id="qq-clarify"
                    value={clarify}
                    placeholder="e.g. The $45 labor is per hour, customer is Acme Corp"
                    onChange={(e) => setClarify(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" && clarify.trim() && !busy) {
                        extract.mutate({
                          clarifications: [...clarifications, clarify.trim()],
                          current: intake,
                        });
                      }
                    }}
                  />
                  <Button
                    variant="secondary"
                    disabled={!clarify.trim() || busy}
                    onClick={() =>
                      extract.mutate({
                        clarifications: [...clarifications, clarify.trim()],
                        current: intake,
                      })
                    }
                  >
                    {extract.isPending ? (
                      <Spinner className="size-4" />
                    ) : (
                      "Update"
                    )}
                  </Button>
                </div>
                <p className="text-xs text-muted-foreground">
                  Everything already filled in is kept; only what you mention
                  changes.
                </p>
              </div>
            </fieldset>
          </div>
        )}

        <DialogFooter className="gap-2">
          {!intake ? (
            !request.trim() && attachments.length > 0 ? (
              <Button
                className="gap-1.5"
                disabled={attachments.some((a) => a.status === "processing")}
                onClick={() => {
                  const start = emptyIntake();
                  setIntake(start);
                  void doSave({
                    intake: start,
                    clarifications: [],
                    defaults,
                    pendingExtraction: false,
                    attachments,
                  });
                }}
              >
                Continue with uploaded document
              </Button>
            ) : (
              <Button
                className="gap-1.5"
                disabled={!request.trim() || extract.isPending}
                onClick={() =>
                  extract.mutate({ clarifications: [], current: null })
                }
              >
                {extract.isPending ? (
                  <Spinner className="size-4" />
                ) : (
                  <IconSparkles className="size-4" />
                )}
                Extract requirements
              </Button>
            )
          ) : (
            <>
              <Button variant="outline" onClick={() => close(false)}>
                Close
              </Button>
              {!locked && (
                <>
                  <Button
                    variant="outline"
                    disabled={busy || (!dirty && savedId !== null)}
                    onClick={() => doSave()}
                  >
                    {save.isPending ? <Spinner className="size-4" /> : null}
                    {savedId === null
                      ? "Save Quick Quote draft"
                      : "Save changes"}
                  </Button>
                  <div className="flex flex-col items-end gap-1">
                    <Button
                      className="gap-1.5"
                      disabled={
                        busy || pendingExtraction || blockers.length > 0
                      }
                      onClick={() => intake && generate.mutate(intake)}
                    >
                      {generate.isPending ? (
                        <Spinner className="size-4" />
                      ) : (
                        <IconFileInvoice className="size-4" />
                      )}
                      Generate draft proposal
                    </Button>
                    {blockers.length > 0 && (
                      <p className="max-w-xs text-right text-xs text-muted-foreground">
                        Needed first: {blockers[0]}
                        {blockers.length > 1 &&
                          ` (+${blockers.length - 1} more)`}
                      </p>
                    )}
                  </div>
                </>
              )}
              {locked && generated && (
                <Link
                  to="/quote/$projectId"
                  params={{ projectId: String(generated.projectId) }}
                  className={cn(buttonVariants(), "gap-1.5")}
                >
                  <IconExternalLink className="size-4" />
                  Open draft proposal
                </Link>
              )}
            </>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

const fmt = (n: number) =>
  n.toLocaleString("en-US", { style: "currency", currency: "USD" });

function ErrorNote({ text }: { text: string }) {
  return (
    <p className="flex items-start gap-1.5 rounded-md border border-destructive/30 bg-destructive/5 p-2 text-sm text-destructive">
      <IconAlertTriangle className="mt-0.5 size-4 shrink-0" />
      {text}
    </p>
  );
}

// ── Dashboard card listing the caller's own Quick Quote drafts ─────────────

export function QuickQuoteDraftsCard({
  enabled,
  onOpen,
}: {
  enabled: boolean;
  onOpen: (id: number) => void;
}) {
  const qc = useQueryClient();
  const { data } = useQuery({
    queryKey: QUICK_QUOTE_DRAFTS_KEY,
    queryFn: () => listQuickQuoteDrafts(),
    enabled,
    staleTime: 0,
  });
  const del = useMutation({
    mutationFn: (id: number) => deleteQuickQuoteDraft({ data: id }),
    onSuccess: () => qc.invalidateQueries({ queryKey: QUICK_QUOTE_DRAFTS_KEY }),
  });
  if (!data || data.length === 0) return null;
  return (
    <Card>
      <CardHeader className="pb-3">
        <div className="flex items-center gap-2">
          <div className="flex size-8 items-center justify-center rounded-md bg-primary/10 text-primary">
            <IconBolt className="size-4" />
          </div>
          <div>
            <CardTitle className="text-base">Quick Quote drafts</CardTitle>
            <p className="text-sm text-muted-foreground">
              Your own requests, saved for review. Only you can see these.
            </p>
          </div>
        </div>
      </CardHeader>
      <CardContent className="divide-y pt-0">
        {data.map((d) => (
          <div key={d.id} className="flex items-center gap-3 py-2">
            <div className="min-w-0 flex-1">
              <p className="truncate text-sm font-medium">{d.title}</p>
              <p className="text-xs text-muted-foreground">
                Quick Quote draft · updated{" "}
                {new Date(d.updatedAt).toLocaleString()}
                {!d.projectId &&
                  d.missingCount > 0 &&
                  ` · ${d.missingCount} item${d.missingCount > 1 ? "s" : ""} still needed`}
              </p>
            </div>
            {d.projectId ? (
              <Link
                to="/quote/$projectId"
                params={{ projectId: String(d.projectId) }}
                className={buttonVariants({ size: "sm", variant: "ghost" })}
              >
                Open draft proposal
              </Link>
            ) : (
              <StatusBadge ready={d.status === "ready_for_proposal"} />
            )}
            <Button size="sm" variant="outline" onClick={() => onOpen(d.id)}>
              Continue
            </Button>
            <Button
              size="icon"
              variant="ghost"
              aria-label={`Delete ${d.title}`}
              disabled={del.isPending}
              onClick={() => {
                if (
                  window.confirm(`Delete the Quick Quote draft “${d.title}”?`)
                )
                  del.mutate(d.id);
              }}
            >
              <IconTrash className="size-4" />
            </Button>
          </div>
        ))}
      </CardContent>
    </Card>
  );
}

// ── Choice shown when Lumen hands off while another draft is open ───────────

export function QuickQuoteSwitchDialog({
  request,
  busy,
  onContinue,
  onSeparate,
  onCancel,
}: {
  /** The new request from Lumen; null hides the dialog. */
  request: string | null;
  busy: boolean;
  onContinue: () => void;
  onSeparate: () => void;
  onCancel: () => void;
}) {
  return (
    <Dialog open={request !== null} onOpenChange={(o) => !o && onCancel()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>You have a Quick Quote in progress</DialogTitle>
          <DialogDescription>
            Lumen has a new quote request. Your current draft won't be changed
            unless you choose to add the request to it.
          </DialogDescription>
        </DialogHeader>
        <blockquote className="rounded-md border-l-2 border-primary/50 bg-muted/40 px-3 py-2 text-sm">
          {request}
        </blockquote>
        <DialogFooter className="gap-2 sm:flex-col sm:items-stretch">
          <Button variant="outline" disabled={busy} onClick={onContinue}>
            Continue current draft (add this as a clarification to review)
          </Button>
          <Button disabled={busy} onClick={onSeparate}>
            {busy ? <Spinner className="size-4" /> : null}
            Start a separate Quick Quote draft
          </Button>
          <Button variant="ghost" disabled={busy} onClick={onCancel}>
            Cancel
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
