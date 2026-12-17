/**
 * Resolve an enlarged-view overlap: choose the enlarged view and the main
 * plan, draw (or type) the matching rectangles on each page, give a reason
 * and save. The link is bound server-side to both exact source pages; the
 * rebuilt result shows matched (repeat) and additional instances.
 */
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { IconLink } from "@tabler/icons-react";
import { useMemo, useState } from "react";
import { toast } from "sonner";
import { PageEvidence } from "@/components/takeoff/lighting-evidence";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Field, FieldError, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import {
  NativeSelect,
  NativeSelectOption,
} from "@/components/ui/native-select";
import { Textarea } from "@/components/ui/textarea";
import { lightingTakeoffKey } from "@/hooks/useLightingTakeoff";
import type { SheetIssue } from "@/lib/takeoff/lighting/types";
import {
  type LightingTakeoffView as View,
  linkEnlargedView,
} from "@/services/db/lightingTakeoffService";

type Rect = { x: number; y: number; w: number; h: number };
const key = (s: { fileSha: string; page: number }) => `${s.fileSha}:${s.page}`;

export function rectError(r: Rect | null): string | null {
  if (!r) return "Draw the rectangle on the page or type its coordinates.";
  const v = [r.x, r.y, r.w, r.h];
  if (!v.every((n) => Number.isFinite(n))) return "Enter numbers only.";
  if (r.x < 0 || r.y < 0) return "x and y must be 0 or more.";
  if (r.w <= 0 || r.h <= 0) return "Width and height must be more than 0.";
  if (r.x + r.w > 1.0001 || r.y + r.h > 1.0001)
    return "The rectangle must stay inside the page (x+width ≤ 1, y+height ≤ 1).";
  return null;
}

function RectFields({
  label,
  rect,
  onChange,
}: {
  label: string;
  rect: Rect | null;
  onChange: (r: Rect) => void;
}) {
  const r = rect ?? { x: 0, y: 0, w: 0, h: 0 };
  return (
    <div className="grid grid-cols-4 gap-2">
      {(["x", "y", "w", "h"] as const).map((k) => (
        <Field key={k}>
          <FieldLabel className="text-xs">
            {label} {k === "w" ? "width" : k === "h" ? "height" : k}
          </FieldLabel>
          <Input
            aria-label={`${label} ${k}`}
            inputMode="decimal"
            value={rect ? String(Number(r[k].toFixed(4))) : ""}
            onChange={(e) =>
              onChange({ ...r, [k]: Number(e.target.value.trim() || "NaN") })
            }
          />
        </Field>
      ))}
    </div>
  );
}

export function ViewLinkPanel({
  view,
  projectId,
}: {
  view: View;
  projectId: number;
}) {
  const [open, setOpen] = useState(false);
  const sheets = view.result?.sheets ?? [];
  const enlarged = sheets.filter(
    (s) => s.status === "current" && s.kind === "enlarged_plan",
  );
  if (!enlarged.length) return null;
  const obs = view.result?.observations ?? [];
  const links = (view.decisions ?? []).filter((d) => d.kind === "link_view");
  const stale = new Set((view.result?.decisions?.stale ?? []).map((d) => d.id));
  const applied = new Set(
    (view.result?.decisions?.applied ?? []).map((d) => d.id),
  );
  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-center justify-between gap-2">
        <p className="font-medium">Enlarged views</p>
        <Button size="sm" variant="outline" onClick={() => setOpen(true)}>
          <IconLink data-icon="inline-start" />
          Link enlarged view
        </Button>
      </div>
      <ul className="flex flex-col gap-1 text-xs">
        {enlarged.map((s) => {
          const mine = obs.filter((o) => o.sheet === s.sheet);
          const amb = mine.filter((o) => o.kind === "ambiguous_view");
          const dup = mine.filter((o) => o.kind === "duplicate_view");
          const extra = mine.filter((o) => o.kind === "linked_extra");
          const last = links
            .filter((d) => d.link?.enlargedSheet === s.sheet)
            .at(-1);
          return (
            <li key={key(s)} className="flex flex-wrap items-center gap-2">
              <span className="font-medium">{s.sheet}</span>
              {s.building && <Badge variant="outline">{s.building}</Badge>}
              {amb.length > 0 && (
                <Badge variant="destructive">unresolved overlap</Badge>
              )}
              {last && stale.has(last.id) && (
                <Badge variant="destructive">link stale — reconfirm</Badge>
              )}
              {last && applied.has(last.id) && (
                <Badge>linked to {last.link?.mainSheet}</Badge>
              )}
              {dup.map((o) => (
                <span key={`d${o.tag}`} className="text-muted-foreground">
                  {o.tag}: {o.qty} matched repeat
                </span>
              ))}
              {extra.map((o) => (
                <span key={`e${o.tag}`} className="text-muted-foreground">
                  {o.tag}: {o.qty} additional
                </span>
              ))}
              {last && (
                <span className="text-muted-foreground">
                  ({last.actor ?? "unattributed"}, {last.at.slice(0, 10)}:{" "}
                  {last.reason})
                </span>
              )}
            </li>
          );
        })}
      </ul>
      {open && (
        <ViewLinkDialog
          view={view}
          projectId={projectId}
          enlarged={enlarged}
          onClose={() => setOpen(false)}
        />
      )}
    </div>
  );
}

function ViewLinkDialog({
  view,
  projectId,
  enlarged,
  onClose,
}: {
  view: View;
  projectId: number;
  enlarged: SheetIssue[];
  onClose: () => void;
}) {
  const qc = useQueryClient();
  const sheets = view.result?.sheets ?? [];
  const [enlKey, setEnlKey] = useState(key(enlarged[0]));
  const enl = enlarged.find((s) => key(s) === enlKey) ?? enlarged[0];
  const mains = useMemo(
    () =>
      sheets.filter(
        (s) =>
          s.status === "current" &&
          s.kind === "lighting_plan" &&
          (s.building ?? null) === (enl.building ?? null),
      ),
    [sheets, enl],
  );
  const [mainKey, setMainKey] = useState(mains[0] ? key(mains[0]) : "");
  const main = mains.find((s) => key(s) === mainKey) ?? null;
  const [enlRect, setEnlRect] = useState<Rect | null>(null);
  const [mainRect, setMainRect] = useState<Rect | null>(null);
  const [reason, setReason] = useState("");
  const [tried, setTried] = useState(false);
  const errs = {
    enl: rectError(enlRect),
    main: main ? rectError(mainRect) : "Choose the main plan.",
    reason: reason.trim() ? null : "Give a reason for the link.",
  };
  const save = useMutation({
    mutationFn: () => {
      if (!main || !enlRect || !mainRect) throw new Error("Incomplete link");
      return linkEnlargedView({
        data: {
          projectId,
          takeoffId: view.id,
          enlarged: { fileSha: enl.fileSha, page: enl.page },
          main: { fileSha: main.fileSha, page: main.page },
          enlargedRect: enlRect,
          mainRect,
          reason,
        },
      });
    },
    onSuccess: (r) => {
      const matched = r.observations
        .filter((o) => o.kind === "duplicate_view")
        .reduce((n, o) => n + (o.qty ?? 0), 0);
      const extra = r.observations
        .filter((o) => o.kind === "linked_extra")
        .reduce((n, o) => n + (o.qty ?? 0), 0);
      toast.success(
        `View link saved — ${matched} matched repeat${matched === 1 ? "" : "s"}, ${extra} additional.`,
      );
      void qc.invalidateQueries({
        queryKey: lightingTakeoffKey(projectId, view.id),
      });
      onClose();
    },
    onError: (e) =>
      toast.error(e instanceof Error ? e.message : "Could not save the link"),
  });
  const boxesOn = (s: { fileSha: string; page: number } | null) =>
    s
      ? (view.result?.groups ?? [])
          .filter((g) => g.fileSha === s.fileSha && g.page === s.page)
          .flatMap((g) => g.boxes)
      : [];
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[92vh] overflow-y-auto sm:max-w-5xl">
        <DialogHeader>
          <DialogTitle>Link enlarged view to main plan</DialogTitle>
          <DialogDescription>
            Drag a rectangle around the area the enlarged view shows, then the
            same area on the main plan. Matching positions count once; the rest
            are additional fixtures.
          </DialogDescription>
        </DialogHeader>
        <div className="grid gap-4 md:grid-cols-2">
          <div className="flex flex-col gap-2">
            <Field>
              <FieldLabel htmlFor="vl-enl">Enlarged view</FieldLabel>
              <NativeSelect
                id="vl-enl"
                value={enlKey}
                onChange={(e) => {
                  setEnlKey(e.target.value);
                  setEnlRect(null);
                  setMainRect(null);
                  setMainKey("");
                }}
              >
                {enlarged.map((s) => (
                  <NativeSelectOption key={key(s)} value={key(s)}>
                    {s.sheet} — {s.title ?? ""} ({s.fileName} p.{s.page})
                  </NativeSelectOption>
                ))}
              </NativeSelect>
            </Field>
            <PageEvidence
              takeoffId={view.id}
              fileSha={enl.fileSha}
              page={enl.page}
              boxes={boxesOn(enl)}
              rect={enlRect}
              onRect={setEnlRect}
              drawLabel="Draw the enlarged-view rectangle"
              className="max-h-[50vh]"
            />
            <RectFields label="Enlarged" rect={enlRect} onChange={setEnlRect} />
            {tried && errs.enl && <FieldError>{errs.enl}</FieldError>}
          </div>
          <div className="flex flex-col gap-2">
            <Field>
              <FieldLabel htmlFor="vl-main">
                Main plan (same building)
              </FieldLabel>
              <NativeSelect
                id="vl-main"
                value={mainKey}
                onChange={(e) => {
                  setMainKey(e.target.value);
                  setMainRect(null);
                }}
              >
                <NativeSelectOption value="">Choose…</NativeSelectOption>
                {mains.map((s) => (
                  <NativeSelectOption key={key(s)} value={key(s)}>
                    {s.sheet} — {s.title ?? ""} ({s.fileName} p.{s.page})
                  </NativeSelectOption>
                ))}
              </NativeSelect>
            </Field>
            {main ? (
              <PageEvidence
                takeoffId={view.id}
                fileSha={main.fileSha}
                page={main.page}
                boxes={boxesOn(main)}
                rect={mainRect}
                onRect={setMainRect}
                drawLabel="Draw the main-plan rectangle"
                className="max-h-[50vh]"
              />
            ) : (
              <p className="text-sm text-muted-foreground">
                No current plan of the same building is available.
              </p>
            )}
            <RectFields label="Main" rect={mainRect} onChange={setMainRect} />
            {tried && errs.main && <FieldError>{errs.main}</FieldError>}
          </div>
        </div>
        <Field>
          <FieldLabel htmlFor="vl-reason">Reason</FieldLabel>
          <Textarea
            id="vl-reason"
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            placeholder="e.g. Key plan on E701 shows this area of E201"
          />
          {tried && errs.reason && <FieldError>{errs.reason}</FieldError>}
        </Field>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button
            disabled={save.isPending}
            onClick={() => {
              setTried(true);
              if (errs.enl || errs.main || errs.reason) return;
              save.mutate();
            }}
          >
            {save.isPending ? "Saving…" : "Save link"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
