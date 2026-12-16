import { Badge } from "@/components/ui/badge";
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
import type { BidResult } from "@/lib/takeoff/bid/types";

const TRADE_LABEL: Record<string, string> = {
  electrical: "Electrical",
  av: "AV",
  rigging: "Rigging",
  theatrical: "Theatrical Lighting",
};

export function BidReport({ bid }: { bid: BidResult }) {
  const counts = Object.keys(TRADE_LABEL).map((t) => {
    const ls = bid.lines.filter((l) => l.trade === t);
    return {
      t,
      lines: ls.length,
      noRate: ls.filter((l) => l.notes.some((n) => n.includes("NO RATE")))
        .length,
      blank: ls.filter((l) => l.qty === null).length,
    };
  });
  return (
    <div className="flex flex-col gap-4">
      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        {counts.map((c) => (
          <Card key={c.t}>
            <CardHeader className="pb-2">
              <CardDescription>{TRADE_LABEL[c.t]}</CardDescription>
              <CardTitle className="text-2xl tabular-nums">
                {c.lines} lines
              </CardTitle>
            </CardHeader>
            <CardContent className="text-xs text-muted-foreground">
              {c.noRate} without a rate · {c.blank} blank quantities
            </CardContent>
          </Card>
        ))}
      </div>

      <Card>
        <CardHeader>
          <CardTitle className="text-base font-medium">
            Checks before delivery
          </CardTitle>
          <CardDescription>
            Drawing series found: {bid.prefixesFound.join(", ")}
          </CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-2">
          {bid.checks.map((c) => (
            <div key={c.check} className="flex items-start gap-2 text-sm">
              <Badge variant={c.ok ? "secondary" : "destructive"}>
                {c.ok ? "Pass" : "Check"}
              </Badge>
              <div>
                <p className="font-medium">{c.check}</p>
                <p className="text-xs text-muted-foreground">{c.detail}</p>
              </div>
            </div>
          ))}
        </CardContent>
      </Card>

      {bid.mismatches.length > 0 && (
        <Card>
          <CardHeader>
            <CardTitle className="text-base font-medium">
              Schedule count vs drawn count
            </CardTitle>
          </CardHeader>
          <CardContent className="flex flex-col gap-1 text-sm">
            {bid.mismatches.map((m) => (
              <p key={m}>{m}</p>
            ))}
          </CardContent>
        </Card>
      )}

      <Card>
        <CardHeader>
          <CardTitle className="text-base font-medium">
            Open items ({bid.openItems.length})
          </CardTitle>
          <CardDescription>
            Things the estimator needs to confirm.
          </CardDescription>
        </CardHeader>
        <CardContent className="flex max-h-96 flex-col gap-1 overflow-y-auto text-sm">
          {bid.openItems.map((o) => (
            <p key={o}>{o}</p>
          ))}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-base font-medium">
            Sheet index ({bid.index.length} sheets, {bid.unreadable.length}{" "}
            unreadable pages)
          </CardTitle>
        </CardHeader>
        <CardContent className="p-0">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Sheet</TableHead>
                <TableHead>Title</TableHead>
                <TableHead>Discipline</TableHead>
                <TableHead>Issue</TableHead>
                <TableHead>File / page</TableHead>
                <TableHead>Status</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {bid.index.map((s) => (
                <TableRow key={`${s.sheet}-${s.fileName}-${s.page}`}>
                  <TableCell className="font-medium">{s.sheet}</TableCell>
                  <TableCell className="text-xs">{s.title ?? "—"}</TableCell>
                  <TableCell className="text-xs">{s.discipline}</TableCell>
                  <TableCell className="text-xs">{s.issue}</TableCell>
                  <TableCell className="text-xs">
                    {s.fileName} p.{s.page}
                  </TableCell>
                  <TableCell>
                    <Badge
                      variant={
                        s.status === "superseded" ? "outline" : "secondary"
                      }
                    >
                      {s.status === "superseded"
                        ? `Superseded by ${s.supersededBy ?? "later issue"}`
                        : "Current"}
                    </Badge>
                  </TableCell>
                </TableRow>
              ))}
              {bid.unreadable.map((u) => (
                <TableRow key={`u-${u.fileName}-${u.page}`}>
                  <TableCell className="font-medium">—</TableCell>
                  <TableCell className="text-xs" colSpan={3}>
                    {u.reason}
                  </TableCell>
                  <TableCell className="text-xs">
                    {u.fileName} p.{u.page}
                  </TableCell>
                  <TableCell>
                    <Badge variant="destructive">Unreadable</Badge>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </CardContent>
      </Card>
    </div>
  );
}
