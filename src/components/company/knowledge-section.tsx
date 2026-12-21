/**
 * "Company knowledge & estimating practices" — historical Lumen learnings
 * (verbatim, immutable) next to the current Candela practice record
 * (append-only versions). Text here never changes a calculation.
 */
import { IconExternalLink, IconSearch } from "@tabler/icons-react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useMemo, useState } from "react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Field, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import {
  NativeSelect,
  NativeSelectOption,
} from "@/components/ui/native-select";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import { LUMEN_STATUS_LABEL, type LumenStatus } from "@/lib/company/learnings";
import {
  PRACTICE_STATUS_LABEL,
  type PracticeStatus,
} from "@/lib/company/practices";
import {
  addPracticeVersion,
  getCompanyKnowledge,
} from "@/services/db/companyKnowledgeService";

type Data = Awaited<ReturnType<typeof getCompanyKnowledge>>;
type Item = Data["items"][number];
type Version = Item["versions"][number];

const who = (v: { actorName: string | null; actorKey: string | null }) =>
  v.actorName ?? v.actorKey ?? "automatic import (no person)";

const statusVariant = (s: PracticeStatus) =>
  s === "implemented" ? "default" : s === "partial" ? "secondary" : "outline";

export function CompanyKnowledgeSection() {
  const q = useQuery({
    queryKey: ["company-knowledge"],
    queryFn: () => getCompanyKnowledge(),
  });
  const [search, setSearch] = useState("");
  const [section, setSection] = useState<string>("all");
  const items = useMemo(() => {
    const t = search.trim().toLowerCase();
    return (q.data?.items ?? []).filter(
      (i) =>
        (section === "all" || i.sectionId === section) &&
        (!t ||
          [
            i.title,
            i.learned,
            i.quote,
            i.source,
            i.lumenUsed,
            i.versions.at(-1)?.explanation ?? "",
            i.versions.at(-1)?.location ?? "",
          ]
            .join(" ")
            .toLowerCase()
            .includes(t)),
    );
  }, [q.data, search, section]);

  return (
    <Card id="company-knowledge" className="scroll-mt-4">
      <CardHeader>
        <CardTitle>Company knowledge &amp; estimating practices</CardTitle>
        <CardDescription>
          What Lumen learned from Candela's estimating calls (historical, quoted
          verbatim) and how the current app handles each point. Notes here never
          change a calculation; numbers come from the estimating settings.
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        {q.isLoading ? (
          <Skeleton className="h-64 w-full" />
        ) : q.error ? (
          <p className="text-sm text-destructive">
            {q.error instanceof Error ? q.error.message : "Could not load."}
          </p>
        ) : q.data ? (
          <>
            <p className="text-xs text-muted-foreground">
              Source {q.data.source.sourceName} · SHA-256{" "}
              <span className="font-mono">
                {q.data.source.sha256.slice(0, 12)}…
              </span>{" "}
              · calls {q.data.source.calls.join(", ")} · imported{" "}
              {new Date(q.data.source.importedAt).toLocaleDateString()}
            </p>
            <nav
              aria-label="Knowledge sections"
              className="flex flex-wrap items-center gap-2"
            >
              <Button
                size="sm"
                variant={section === "all" ? "default" : "outline"}
                onClick={() => setSection("all")}
              >
                All ({q.data.items.length})
              </Button>
              {q.data.sections.map((s) => (
                <Button
                  key={s.id}
                  size="sm"
                  variant={section === s.id ? "default" : "outline"}
                  onClick={() => setSection(s.id)}
                >
                  {s.title} (
                  {q.data.items.filter((i) => i.sectionId === s.id).length})
                </Button>
              ))}
            </nav>
            <div className="relative max-w-sm">
              <IconSearch className="absolute top-2.5 left-2.5 size-4 text-muted-foreground" />
              <Input
                className="pl-8"
                placeholder="Search lessons, quotes, practices…"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
              />
            </div>
            {q.data.sections
              .filter((s) => section === "all" || s.id === section)
              .map((s) => {
                const mine = items.filter((i) => i.sectionId === s.id);
                if (!mine.length) return null;
                return (
                  <section
                    key={s.id}
                    id={`knowledge-${s.id}`}
                    className="flex flex-col gap-3"
                  >
                    <div>
                      <h3 className="font-semibold">{s.title}</h3>
                      <p className="text-sm text-muted-foreground">{s.intro}</p>
                    </div>
                    {mine.map((i) => (
                      <KnowledgeCard
                        key={i.externalId}
                        item={i}
                        defaultsVersion={q.data.defaultsVersion}
                      />
                    ))}
                  </section>
                );
              })}
            {!items.length && (
              <p className="text-sm text-muted-foreground">
                Nothing matches your search.
              </p>
            )}
          </>
        ) : null}
      </CardContent>
    </Card>
  );
}

function KnowledgeCard({
  item,
  defaultsVersion,
}: {
  item: Item;
  defaultsVersion: number | null;
}) {
  const cur = item.versions.at(-1) as Version | undefined;
  const [showHistory, setShowHistory] = useState(false);
  const [editing, setEditing] = useState(false);
  return (
    <div
      id={`knowledge-item-${item.externalId}`}
      className="rounded-lg border p-4 text-sm"
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <h4 className="font-medium">{item.title}</h4>
        {cur && (
          <Badge variant={statusVariant(cur.status)}>
            Current: {PRACTICE_STATUS_LABEL[cur.status]}
          </Badge>
        )}
      </div>
      <div className="mt-3 grid grid-cols-1 gap-4 lg:grid-cols-2">
        <div className="flex flex-col gap-2">
          <p className="text-xs font-medium uppercase text-muted-foreground">
            Historical lesson
          </p>
          <p>{item.learned}</p>
          <blockquote className="border-l-2 pl-3 italic text-muted-foreground">
            “{item.quote}”
          </blockquote>
          <p className="text-xs text-muted-foreground">
            {item.source}
            {item.callDate ? ` · call ${item.callDate}` : ""}
            {item.timecode ? ` · at ${item.timecode}` : ""}
          </p>
          <div className="rounded-md bg-muted/50 p-2 text-xs">
            <Badge variant="outline" className="mb-1">
              {LUMEN_STATUS_LABEL[item.lumenStatus as LumenStatus] ??
                item.lumenStatus}
            </Badge>
            <p>
              <span className="font-medium">Lumen used (historical): </span>
              {item.lumenUsed}
            </p>
          </div>
        </div>
        <div className="flex flex-col gap-2">
          <p className="text-xs font-medium uppercase text-muted-foreground">
            Current Candela practice
          </p>
          {cur ? (
            <>
              <p>{cur.explanation}</p>
              <p className="text-xs">
                <span className="font-medium">Where: </span>
                <span className="font-mono">{cur.location}</span>
              </p>
              <p className="text-xs text-muted-foreground">
                Verification: {cur.verificationScope}
              </p>
              {cur.linkPath && (
                <a
                  href={cur.linkPath}
                  className="inline-flex items-center gap-1 text-xs text-primary underline"
                >
                  Open the relevant screen{" "}
                  <IconExternalLink className="size-3" />
                </a>
              )}
              <p className="text-xs text-muted-foreground">
                Last review v{cur.version} · effective {cur.effectiveDate} ·
                recorded by {who(cur)}
                {cur.owner ? ` · owner ${cur.owner}` : ""}
                {cur.reviewer ? ` · reviewer ${cur.reviewer}` : ""}
              </p>
            </>
          ) : (
            <p className="text-muted-foreground">No practice recorded.</p>
          )}
          {item.effective.length > 0 && (
            <div className="rounded-md border p-2 text-xs">
              <p className="mb-1 font-medium">Effective values</p>
              {item.effective.map((e) => (
                <p key={e.legacyKey}>
                  {e.label}:{" "}
                  <span className="font-medium">{e.company ?? "—"}</span>{" "}
                  (company defaults
                  {defaultsVersion ? ` v${defaultsVersion}` : ""}; app preset/
                  rule default {e.code})
                  {e.requiresConfirmation && (
                    <Badge variant="outline" className="ml-1">
                      requires project confirmation
                    </Badge>
                  )}
                </p>
              ))}
            </div>
          )}
        </div>
      </div>
      <div className="mt-3 flex flex-wrap gap-2">
        <Button
          size="sm"
          variant="ghost"
          onClick={() => setShowHistory((v) => !v)}
        >
          {showHistory ? "Hide" : "Show"} version history (
          {item.versions.length})
        </Button>
        <Button size="sm" variant="outline" onClick={() => setEditing(true)}>
          Add practice version
        </Button>
      </div>
      {showHistory && (
        <ol className="mt-2 flex flex-col gap-2 border-l pl-3 text-xs">
          {[...item.versions].reverse().map((v) => (
            <li key={v.id}>
              <span className="font-medium">
                v{v.version} · {PRACTICE_STATUS_LABEL[v.status]}
              </span>{" "}
              · effective {v.effectiveDate} · {who(v)} ·{" "}
              {new Date(v.createdAt).toLocaleString()}
              <br />
              Reason: {v.reason}
            </li>
          ))}
        </ol>
      )}
      {editing && (
        <PracticeForm
          item={item}
          current={cur}
          onDone={() => setEditing(false)}
        />
      )}
    </div>
  );
}

function PracticeForm({
  item,
  current,
  onDone,
}: {
  item: Item;
  current: Version | undefined;
  onDone: () => void;
}) {
  const qc = useQueryClient();
  const [requestId] = useState(() => crypto.randomUUID().replace(/-/g, ""));
  const [f, setF] = useState({
    status: (current?.status ?? "partial") as PracticeStatus,
    verificationScope: current?.verificationScope ?? "",
    location: current?.location ?? "",
    explanation: current?.explanation ?? "",
    linkPath: current?.linkPath ?? "",
    effectiveDate: new Date().toISOString().slice(0, 10),
    owner: current?.owner ?? "",
    reviewer: "",
    reason: "",
  });
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) =>
    setF((p) => ({ ...p, [k]: e.target.value }));
  const save = useMutation({
    mutationFn: () =>
      addPracticeVersion({
        data: {
          requestId,
          knowledgeExternalId: item.externalId,
          baseVersion: current?.version ?? 0,
          ...f,
          linkPath: f.linkPath || null,
          owner: f.owner || null,
          reviewer: f.reviewer || null,
        },
      }),
    onSuccess: (r) => {
      toast.success(`Saved practice version ${r.version}.`);
      qc.invalidateQueries({ queryKey: ["company-knowledge"] });
      onDone();
    },
    onError: (e) =>
      toast.error(e instanceof Error ? e.message : "Could not save."),
  });
  return (
    <div className="mt-3 rounded-md border bg-muted/30 p-3">
      <p className="mb-2 text-xs text-muted-foreground">
        Adds a new version of the current practice. The historical record above
        is never edited.
      </p>
      <FieldGroup className="grid grid-cols-1 gap-3 md:grid-cols-2">
        <Field>
          <FieldLabel>Status</FieldLabel>
          <NativeSelect value={f.status} onChange={set("status")}>
            {Object.entries(PRACTICE_STATUS_LABEL).map(([k, v]) => (
              <NativeSelectOption key={k} value={k}>
                {v}
              </NativeSelectOption>
            ))}
          </NativeSelect>
        </Field>
        <Field>
          <FieldLabel>Effective date</FieldLabel>
          <Input
            type="date"
            value={f.effectiveDate}
            onChange={set("effectiveDate")}
          />
        </Field>
        <Field>
          <FieldLabel>Verification</FieldLabel>
          <Input
            value={f.verificationScope}
            onChange={set("verificationScope")}
          />
        </Field>
        <Field>
          <FieldLabel>Location (screen / code)</FieldLabel>
          <Input value={f.location} onChange={set("location")} />
        </Field>
        <Field className="md:col-span-2">
          <FieldLabel>Explanation</FieldLabel>
          <Textarea value={f.explanation} onChange={set("explanation")} />
        </Field>
        <Field>
          <FieldLabel>Link (app path)</FieldLabel>
          <Input
            placeholder="/vendors"
            value={f.linkPath}
            onChange={set("linkPath")}
          />
        </Field>
        <Field>
          <FieldLabel>Owner</FieldLabel>
          <Input value={f.owner} onChange={set("owner")} />
        </Field>
        <Field>
          <FieldLabel>Reviewer</FieldLabel>
          <Input value={f.reviewer} onChange={set("reviewer")} />
        </Field>
        <Field>
          <FieldLabel>Reason for the change (required)</FieldLabel>
          <Input value={f.reason} onChange={set("reason")} />
        </Field>
      </FieldGroup>
      <div className="mt-3 flex gap-2">
        <Button
          size="sm"
          disabled={!f.reason.trim() || save.isPending}
          onClick={() => save.mutate()}
        >
          {save.isPending ? "Saving…" : "Save new version"}
        </Button>
        <Button size="sm" variant="ghost" onClick={onDone}>
          Cancel
        </Button>
      </div>
    </div>
  );
}
