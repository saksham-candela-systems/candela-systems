import { createFileRoute, redirect } from "@tanstack/react-router";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { useState } from "react";
import {
  IconAlertTriangle,
  IconArrowsExchange,
  IconChevronLeft,
  IconChevronRight,
  IconRefresh,
  IconX,
} from "@tabler/icons-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  NativeSelect,
  NativeSelectOption,
} from "@/components/ui/native-select";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { useCapabilities } from "@/hooks/useCapabilities";
import {
  HTTP_LOG_METHODS,
  HTTP_LOG_PAGE_SIZES,
  type HttpLogFilters,
} from "@/lib/httpLogQuery";
import { cn } from "@/lib/utils";
import {
  checkHttpLogAccess,
  getHttpLog,
  listHttpLogs,
} from "@/services/db/httpLogService";

export const Route = createFileRoute("/_protected/http-logs")({
  // Same rule as Prompt Config, checked server-side before the page loads.
  // Every server function behind this page checks again on its own.
  beforeLoad: async () => {
    const access = await checkHttpLogAccess().catch(() => ({
      allowed: false,
    }));
    if (!access.allowed) throw redirect({ to: "/" });
  },
  component: HttpLogsPage,
});

const EMPTY_FILTERS: HttpLogFilters = {
  urlIncludes: "",
  urlExcludes: "",
  dateFrom: "",
  dateTo: "",
  method: "",
  status: "",
  refId: "",
  module: "",
};

function HttpLogsPage() {
  const { data: caps } = useCapabilities();
  const [draft, setDraft] = useState<HttpLogFilters>(EMPTY_FILTERS);
  const [applied, setApplied] = useState<HttpLogFilters>(EMPTY_FILTERS);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState<number>(50);
  const [selectedId, setSelectedId] = useState<string | null>(null);

  const query = useQuery({
    queryKey: ["http-logs", applied, page, pageSize],
    queryFn: () => listHttpLogs({ data: { ...applied, page, pageSize } }),
    enabled: caps?.databaseEnabled === true,
    placeholderData: keepPreviousData,
    staleTime: 0,
    retry: false,
  });

  const apply = () => {
    setApplied(draft);
    setPage(1);
  };
  const clear = () => {
    setDraft(EMPTY_FILTERS);
    setApplied(EMPTY_FILTERS);
    setPage(1);
  };
  const set = (key: keyof HttpLogFilters) => (value: string) =>
    setDraft((d) => ({ ...d, [key]: value }));

  if (caps && !caps.databaseEnabled) {
    return (
      <div className="flex h-64 items-center justify-center text-sm text-muted-foreground">
        Database not configured.
      </div>
    );
  }

  const data = query.data;
  const totalPages = data
    ? Math.max(1, Math.ceil(data.total / data.pageSize))
    : 1;
  const activeFilters = Object.values(applied).filter(Boolean).length;

  return (
    <div className="space-y-6 page-enter">
      <div className="flex items-start justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">HTTP Logs</h1>
          <p className="mt-1 text-sm text-muted-foreground">
            Every call this app makes to an outside service — Claude and the
            AiSquared platform — with its request and response. Passwords, keys
            and tokens are masked before anything is saved. Logs are kept for 30
            days.
          </p>
          <p className="mt-1.5 text-xs text-muted-foreground">
            Only AiSquared staff can open this page.
          </p>
        </div>
        <Button
          variant="outline"
          size="sm"
          onClick={() => void query.refetch()}
          disabled={query.isFetching}
        >
          <IconRefresh
            className={cn("size-4", query.isFetching && "animate-spin")}
          />
          Refresh
        </Button>
      </div>

      <Card>
        <CardContent className="space-y-4 pt-6">
          <form
            className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4"
            onSubmit={(e) => {
              e.preventDefault();
              apply();
            }}
          >
            <Field label="URL contains">
              <Input
                value={draft.urlIncludes}
                onChange={(e) => set("urlIncludes")(e.target.value)}
                placeholder="e.g. anthropic.com"
              />
            </Field>
            <Field label="URL does not contain">
              <Input
                value={draft.urlExcludes}
                onChange={(e) => set("urlExcludes")(e.target.value)}
                placeholder="e.g. users/me"
              />
            </Field>
            <Field label="From (UTC date)">
              <Input
                type="date"
                value={draft.dateFrom}
                onChange={(e) => set("dateFrom")(e.target.value)}
              />
            </Field>
            <Field label="To (UTC date)">
              <Input
                type="date"
                value={draft.dateTo}
                onChange={(e) => set("dateTo")(e.target.value)}
              />
            </Field>
            <Field label="Method">
              <NativeSelect
                className="w-full"
                value={draft.method}
                onChange={(e) => set("method")(e.target.value)}
              >
                <NativeSelectOption value="">Any method</NativeSelectOption>
                {HTTP_LOG_METHODS.map((m) => (
                  <NativeSelectOption key={m} value={m}>
                    {m}
                  </NativeSelectOption>
                ))}
              </NativeSelect>
            </Field>
            <Field label="Response status">
              <NativeSelect
                className="w-full"
                value={
                  ["", "2xx", "3xx", "4xx", "5xx", "error"].includes(
                    draft.status ?? "",
                  )
                    ? draft.status
                    : "custom"
                }
                onChange={(e) =>
                  set("status")(
                    e.target.value === "custom" ? "" : e.target.value,
                  )
                }
              >
                <NativeSelectOption value="">Any status</NativeSelectOption>
                <NativeSelectOption value="2xx">
                  2xx — success
                </NativeSelectOption>
                <NativeSelectOption value="3xx">
                  3xx — redirect
                </NativeSelectOption>
                <NativeSelectOption value="4xx">
                  4xx — request error
                </NativeSelectOption>
                <NativeSelectOption value="5xx">
                  5xx — server error
                </NativeSelectOption>
                <NativeSelectOption value="error">
                  No response (network error)
                </NativeSelectOption>
                <NativeSelectOption value="custom" disabled>
                  Exact code (below)
                </NativeSelectOption>
              </NativeSelect>
            </Field>
            <Field label="Reference ID">
              <Input
                value={draft.refId}
                onChange={(e) => set("refId")(e.target.value)}
                placeholder="Exact match"
              />
            </Field>
            <Field label="Module">
              <NativeSelect
                className="w-full"
                value={draft.module}
                onChange={(e) => set("module")(e.target.value)}
              >
                <NativeSelectOption value="">Any module</NativeSelectOption>
                {(data?.modules ?? []).map((m) => (
                  <NativeSelectOption key={m} value={m}>
                    {m}
                  </NativeSelectOption>
                ))}
              </NativeSelect>
            </Field>
            <Field label="Exact status code (optional)">
              <Input
                inputMode="numeric"
                maxLength={3}
                value={/^\d{1,3}$/.test(draft.status ?? "") ? draft.status : ""}
                onChange={(e) =>
                  set("status")(e.target.value.replace(/\D/g, "").slice(0, 3))
                }
                placeholder="e.g. 429"
              />
            </Field>
            <div className="flex items-end gap-2 lg:col-span-3">
              <Button type="submit" size="sm">
                Apply filters
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={clear}
                disabled={
                  activeFilters === 0 && !Object.values(draft).some(Boolean)
                }
              >
                <IconX className="size-4" />
                Clear
              </Button>
              {activeFilters > 0 && (
                <span className="text-xs text-muted-foreground">
                  {activeFilters} filter{activeFilters === 1 ? "" : "s"} applied
                </span>
              )}
            </div>
          </form>
        </CardContent>
      </Card>

      {query.isError ? (
        <Card>
          <CardContent className="flex flex-col items-center gap-3 py-10 text-center">
            <IconAlertTriangle className="size-6 text-destructive" />
            <p className="text-sm font-medium">Couldn't load the logs</p>
            <p className="max-w-md text-xs text-muted-foreground">
              {query.error instanceof Error
                ? query.error.message
                : "Something went wrong."}
            </p>
            <Button
              size="sm"
              variant="outline"
              onClick={() => void query.refetch()}
            >
              Try again
            </Button>
          </CardContent>
        </Card>
      ) : query.isLoading || !data ? (
        <div className="space-y-2">
          {["a", "b", "c", "d", "e", "f"].map((k) => (
            <Skeleton key={k} className="h-10 w-full" />
          ))}
        </div>
      ) : data.items.length === 0 ? (
        <Card>
          <CardContent className="flex flex-col items-center gap-2 py-12 text-center">
            <IconArrowsExchange className="size-6 text-muted-foreground" />
            <p className="text-sm font-medium">
              {activeFilters > 0
                ? "No calls match these filters"
                : "No calls logged yet"}
            </p>
            <p className="max-w-md text-xs text-muted-foreground">
              {activeFilters > 0
                ? "Try widening the date range or clearing a filter."
                : "Calls appear here as soon as the app talks to Claude or the AiSquared platform."}
            </p>
          </CardContent>
        </Card>
      ) : (
        <Card
          className={cn(query.isFetching && "opacity-70 transition-opacity")}
        >
          <CardContent className="p-0">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Time (UTC)</TableHead>
                  <TableHead>Method</TableHead>
                  <TableHead>URL</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead className="text-right">Duration</TableHead>
                  <TableHead>Reference</TableHead>
                  <TableHead>Module</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {data.items.map((row) => (
                  <TableRow
                    key={row.id}
                    className="cursor-pointer"
                    data-state={selectedId === row.id ? "selected" : undefined}
                    onClick={() => setSelectedId(row.id)}
                  >
                    <TableCell className="whitespace-nowrap font-mono text-xs">
                      {formatUtc(row.startedAt)}
                    </TableCell>
                    <TableCell>
                      <Badge variant="outline" className="font-mono">
                        {row.method}
                      </Badge>
                    </TableCell>
                    <TableCell
                      className="max-w-[420px] truncate font-mono text-xs"
                      title={row.url}
                    >
                      {row.url}
                    </TableCell>
                    <TableCell>
                      <StatusBadge
                        status={row.responseStatus}
                        errorType={row.errorType}
                      />
                    </TableCell>
                    <TableCell className="text-right tabular-nums text-xs">
                      {row.durationMs.toLocaleString()} ms
                    </TableCell>
                    <TableCell
                      className="max-w-[160px] truncate text-xs"
                      title={row.refId ?? ""}
                    >
                      {row.refId ?? (
                        <span className="text-muted-foreground">—</span>
                      )}
                    </TableCell>
                    <TableCell className="text-xs">
                      {row.module ?? (
                        <span className="text-muted-foreground">—</span>
                      )}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </CardContent>
        </Card>
      )}

      {data && data.total > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-3 text-sm">
          <span className="text-muted-foreground">
            {((data.page - 1) * data.pageSize + 1).toLocaleString()}–
            {Math.min(data.page * data.pageSize, data.total).toLocaleString()}{" "}
            of {data.total.toLocaleString()} calls
          </span>
          <div className="flex items-center gap-2">
            <Label
              htmlFor="http-logs-page-size"
              className="text-xs text-muted-foreground"
            >
              Per page
            </Label>
            <NativeSelect
              id="http-logs-page-size"
              size="sm"
              value={String(pageSize)}
              onChange={(e) => {
                setPageSize(Number(e.target.value));
                setPage(1);
              }}
            >
              {HTTP_LOG_PAGE_SIZES.map((n) => (
                <NativeSelectOption key={n} value={String(n)}>
                  {n}
                </NativeSelectOption>
              ))}
            </NativeSelect>
            <Button
              variant="outline"
              size="sm"
              disabled={page <= 1 || query.isFetching}
              onClick={() => setPage((p) => Math.max(1, p - 1))}
            >
              <IconChevronLeft className="size-4" />
              Previous
            </Button>
            <span className="tabular-nums text-xs text-muted-foreground">
              Page {data.page} of {totalPages}
            </span>
            <Button
              variant="outline"
              size="sm"
              disabled={page >= totalPages || query.isFetching}
              onClick={() => setPage((p) => p + 1)}
            >
              Next
              <IconChevronRight className="size-4" />
            </Button>
          </div>
        </div>
      )}

      <HttpLogDetailSheet id={selectedId} onClose={() => setSelectedId(null)} />
    </div>
  );
}

function Field({
  label,
  children,
}: {
  label: string;
  children: React.ReactNode;
}) {
  return (
    <div className="space-y-1.5">
      <Label className="text-xs text-muted-foreground">{label}</Label>
      {children}
    </div>
  );
}

function StatusBadge({
  status,
  errorType,
}: {
  status: number | null;
  errorType: string | null;
}) {
  if (status == null) {
    return (
      <Badge variant="destructive" className="gap-1">
        <IconAlertTriangle className="size-3" />
        {humanErrorType(errorType)}
      </Badge>
    );
  }
  const tone =
    status >= 500
      ? "border-red-300 bg-red-500/10 text-red-700"
      : status >= 400
        ? "border-amber-300 bg-amber-500/10 text-amber-700"
        : status >= 300
          ? "border-sky-300 bg-sky-500/10 text-sky-700"
          : "border-emerald-300 bg-emerald-500/10 text-emerald-700";
  return (
    <Badge variant="outline" className={cn("font-mono", tone)}>
      {status}
    </Badge>
  );
}

function humanErrorType(t: string | null): string {
  switch (t) {
    case "timeout":
      return "Timed out";
    case "aborted":
      return "Cancelled";
    case "dns_error":
      return "Host not found";
    case "connection_error":
      return "Connection failed";
    default:
      return "Network error";
  }
}

function formatUtc(iso: string): string {
  return `${iso.slice(0, 10)} ${iso.slice(11, 19)}`;
}

function HttpLogDetailSheet({
  id,
  onClose,
}: {
  id: string | null;
  onClose: () => void;
}) {
  const detail = useQuery({
    queryKey: ["http-log", id],
    queryFn: () => getHttpLog({ data: id as string }),
    enabled: id != null,
    retry: false,
  });
  const log = detail.data;

  return (
    <Sheet open={id != null} onOpenChange={(open) => !open && onClose()}>
      <SheetContent
        side="right"
        className="w-full overflow-y-auto data-[side=right]:w-full data-[side=right]:sm:max-w-3xl"
      >
        <SheetHeader>
          <SheetTitle>Call details</SheetTitle>
          <SheetDescription>
            Sensitive values were masked before this was saved.
          </SheetDescription>
        </SheetHeader>
        <div className="space-y-6 px-4 pb-8">
          {detail.isLoading ? (
            <div className="space-y-2">
              <Skeleton className="h-6 w-2/3" />
              <Skeleton className="h-32 w-full" />
              <Skeleton className="h-32 w-full" />
            </div>
          ) : detail.isError ? (
            <p className="text-sm text-destructive">
              {detail.error instanceof Error
                ? detail.error.message
                : "Couldn't load this call."}
            </p>
          ) : !log ? (
            <p className="text-sm text-muted-foreground">
              This call is no longer available — it may have passed the 30-day
              limit.
            </p>
          ) : (
            <>
              <dl className="grid grid-cols-[140px_1fr] gap-x-3 gap-y-1.5 text-xs">
                <Meta label="Started (UTC)">
                  {log.startedAt.replace("T", " ").replace("Z", "")}
                </Meta>
                <Meta label="Date (UTC)">{log.logDate}</Meta>
                <Meta label="Duration">
                  {log.durationMs.toLocaleString()} ms
                </Meta>
                <Meta label="Module">{log.module ?? "—"}</Meta>
                <Meta label="Reference ID">{log.refId ?? "—"}</Meta>
                <Meta label="Correlation ID">{log.correlationId ?? "—"}</Meta>
                <Meta label="Log ID">{log.id}</Meta>
              </dl>

              <section className="space-y-3">
                <h3 className="flex items-center gap-2 text-sm font-semibold">
                  Request
                  <Badge variant="outline" className="font-mono">
                    {log.method}
                  </Badge>
                </h3>
                <p className="break-all rounded-md bg-muted px-3 py-2 font-mono text-xs">
                  {log.url}
                </p>
                <HeadersBlock headers={log.requestHeaders} />
                <BodyBlock
                  body={log.requestBody}
                  truncated={log.requestBodyTruncated}
                />
              </section>

              <section className="space-y-3">
                <h3 className="flex items-center gap-2 text-sm font-semibold">
                  Response
                  <StatusBadge
                    status={log.responseStatus}
                    errorType={log.errorType}
                  />
                </h3>
                {log.errorMessage && (
                  <div className="rounded-md border border-destructive/30 bg-destructive/5 px-3 py-2 text-xs">
                    <p className="font-medium text-destructive">
                      No response — {humanErrorType(log.errorType)}
                    </p>
                    <p className="mt-1 break-all font-mono text-muted-foreground">
                      {log.errorMessage}
                    </p>
                  </div>
                )}
                {log.responseHeaders && (
                  <HeadersBlock headers={log.responseHeaders} />
                )}
                {log.responseStatus != null && (
                  <BodyBlock
                    body={log.responseBody}
                    truncated={log.responseBodyTruncated}
                  />
                )}
              </section>
            </>
          )}
        </div>
      </SheetContent>
    </Sheet>
  );
}

function Meta({
  label,
  children,
}: {
  label: string;
  children: React.ReactNode;
}) {
  return (
    <>
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="break-all font-mono">{children}</dd>
    </>
  );
}

function HeadersBlock({ headers }: { headers: Record<string, string> }) {
  const entries = Object.entries(headers);
  return (
    <div className="space-y-1">
      <p className="text-xs font-medium text-muted-foreground">Headers</p>
      {entries.length === 0 ? (
        <p className="text-xs text-muted-foreground">None</p>
      ) : (
        <div className="overflow-hidden rounded-md border">
          <table className="w-full text-xs">
            <tbody>
              {entries.map(([k, v]) => (
                <tr key={k} className="border-b last:border-0">
                  <td className="w-1/3 bg-muted/40 px-2 py-1 align-top font-mono">
                    {k}
                  </td>
                  <td className="break-all px-2 py-1 font-mono">{v}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

function BodyBlock({
  body,
  truncated,
}: {
  body: string | null;
  truncated: boolean;
}) {
  const formatted = formatBody(body);
  return (
    <div className="space-y-1">
      <p className="flex items-center gap-2 text-xs font-medium text-muted-foreground">
        Body
        {formatted.kind === "json" && <Badge variant="secondary">JSON</Badge>}
        {truncated && (
          <Badge
            variant="outline"
            className="border-amber-300 bg-amber-500/10 text-amber-700"
          >
            Truncated at 32 KB
          </Badge>
        )}
      </p>
      {body == null ? (
        <p className="text-xs text-muted-foreground">Empty</p>
      ) : (
        <pre className="max-h-[420px] overflow-auto whitespace-pre-wrap break-all rounded-md bg-muted px-3 py-2 font-mono text-xs">
          {formatted.text}
        </pre>
      )}
    </div>
  );
}

function formatBody(body: string | null): {
  kind: "json" | "text";
  text: string;
} {
  if (body == null) return { kind: "text", text: "" };
  try {
    return { kind: "json", text: JSON.stringify(JSON.parse(body), null, 2) };
  } catch {
    return { kind: "text", text: body };
  }
}
