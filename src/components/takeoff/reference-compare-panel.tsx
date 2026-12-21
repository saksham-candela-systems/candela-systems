import { IconFileSpreadsheet } from "@tabler/icons-react";
import { useMutation } from "@tanstack/react-query";
import { useRef } from "react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { compareReferenceWorkbook } from "@/services/db/referenceImportService";

function toBase64(buf: ArrayBuffer): string {
  const bytes = new Uint8Array(buf);
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000)
    bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

const fmt = (v: number | string | null) =>
  v === null ? "—" : typeof v === "number" ? String(+v.toFixed(4)) : v;

export function ReferenceComparePanel({
  projectId,
  takeoffId,
}: {
  projectId: number;
  takeoffId: number;
}) {
  const input = useRef<HTMLInputElement>(null);
  const run = useMutation({
    mutationFn: async (file: File) =>
      compareReferenceWorkbook({
        data: {
          projectId,
          takeoffId,
          fileBase64: toBase64(await file.arrayBuffer()),
        },
      }),
  });
  const rep = run.data?.report;
  const c = rep?.counts;

  return (
    <Card>
      <CardHeader className="flex flex-row items-start gap-4">
        <div className="flex-1">
          <CardTitle>Reference check</CardTitle>
          <CardDescription>
            Compare a past or customer estimate workbook (.xlsx) with this
            estimate. Nothing is saved, and the reference never changes your
            quantities.
          </CardDescription>
        </div>
        <input
          ref={input}
          type="file"
          accept=".xlsx"
          className="hidden"
          onChange={(e) => {
            const f = e.target.files?.[0];
            if (f) run.mutate(f);
            e.target.value = "";
          }}
        />
        <Button
          size="sm"
          disabled={run.isPending}
          onClick={() => input.current?.click()}
        >
          <IconFileSpreadsheet className="size-4" />
          {run.isPending ? "Comparing…" : "Upload reference workbook"}
        </Button>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        {run.error && (
          <Alert variant="destructive">
            <AlertDescription>{run.error.message}</AlertDescription>
          </Alert>
        )}
        {rep && c && (
          <>
            <div className="flex flex-wrap gap-2 text-sm">
              <Badge variant="secondary">
                Matched {c.matched} of {c.referenceDetailLines} reference lines
              </Badge>
              <Badge variant="outline">Needs review {c.needsReview}</Badge>
              <Badge variant="outline">
                Not found in estimate {c.unmatchedReference}
              </Badge>
              <Badge variant="outline">
                Only in estimate {c.estimateOnly} of {c.estimateLines}
              </Badge>
              <Badge variant="outline">
                Quote/allowance lines {c.quoteOrAllowanceLines}
              </Badge>
              <Badge variant="outline">
                Material-list rows ignored {c.materialListRowsIgnored}
              </Badge>
            </div>
            <p className="text-xs text-muted-foreground">
              Sheets:{" "}
              {run.data?.sheets
                .map(
                  (s) =>
                    `${s.name} (${s.kind}${s.headerRow ? `, header row ${s.headerRow}` : ""}, ${s.lines} lines)`,
                )
                .join(" · ")}
            </p>
            {rep.review.length > 0 && (
              <Alert>
                <AlertDescription>
                  <ul className="list-disc pl-4">
                    {rep.review.map((r) => (
                      <li key={r}>{r}</li>
                    ))}
                  </ul>
                </AlertDescription>
              </Alert>
            )}
            {rep.policy.length > 0 && (
              <div className="text-sm">
                <div className="font-medium">Policy differences</div>
                {rep.policy.map((p) => (
                  <div key={p.item}>
                    {p.item}: reference {p.reference} · estimate {p.estimate}
                  </div>
                ))}
              </div>
            )}
            <div>
              <div className="mb-1 text-sm font-medium">Categories</div>
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Section</TableHead>
                    <TableHead className="text-right">Matched</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {rep.categories.map((k) => (
                    <TableRow key={k.section}>
                      <TableCell>
                        {k.section}{" "}
                        {k.missing && (
                          <Badge variant="destructive">missing</Badge>
                        )}
                      </TableCell>
                      <TableCell className="text-right">
                        {k.matched} of {k.of}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
            <div>
              <div className="mb-1 text-sm font-medium">
                Differences on matched lines
              </div>
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Reference (sheet/row)</TableHead>
                    <TableHead>Description</TableHead>
                    <TableHead>Differences</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {rep.matched
                    .filter((m) => m.diffs.length)
                    .map((m) => (
                      <TableRow key={`${m.reference.sheet}:${m.reference.row}`}>
                        <TableCell className="whitespace-nowrap">
                          {m.reference.sheet} · {m.reference.row}
                        </TableCell>
                        <TableCell>{m.reference.description}</TableCell>
                        <TableCell className="text-xs">
                          {m.diffs.map((d) => (
                            <div key={d.field}>
                              {d.field}: ref {fmt(d.reference)} · est{" "}
                              {fmt(d.estimate)}
                              {d.note ? ` (${d.note})` : ""}
                            </div>
                          ))}
                        </TableCell>
                      </TableRow>
                    ))}
                </TableBody>
              </Table>
            </div>
            {rep.needsReview.length > 0 && (
              <div className="text-sm">
                <div className="font-medium">Possible matches to review</div>
                {rep.needsReview.slice(0, 50).map((n) => (
                  <div key={`${n.reference.sheet}:${n.reference.row}`}>
                    {n.reference.sheet} row {n.reference.row}: “
                    {n.reference.description}” →{" "}
                    {n.candidates
                      .map((x) => `${x.description} (${x.score})`)
                      .join("; ")}
                  </div>
                ))}
              </div>
            )}
            <p className="text-xs text-muted-foreground">
              {rep.notes.join(" ")}
            </p>
          </>
        )}
      </CardContent>
    </Card>
  );
}
