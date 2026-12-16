/**
 * General takeoff: repeated sheet numbers whose valid copy could not be
 * proven. The estimator chooses one copy with a reason; the choice is saved
 * and rows are rebuilt from the stored reads.
 */
import { useMutation } from "@tanstack/react-query";
import { useState } from "react";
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
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Field, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import type { TakeoffWorkspace } from "@/hooks/useTakeoff";
import { decideTakeoffSheetIssue } from "@/services/db/takeoffService";

type Group = TakeoffWorkspace["sheetIssueGroups"][number];

export function SheetIssueChoices({
  ws,
  projectId,
  onSaved,
}: {
  ws: TakeoffWorkspace;
  projectId: number;
  onSaved: () => void;
}) {
  const [pick, setPick] = useState<{ group: Group; sheetId: number } | null>(
    null,
  );
  const [reason, setReason] = useState("");
  const decide = useMutation({
    mutationFn: () => {
      if (!pick) throw new Error("Nothing selected");
      return decideTakeoffSheetIssue({
        data: {
          projectId,
          runId: ws.run.id,
          issueKey: pick.group.issueKey,
          sheetId: pick.sheetId,
          reason,
        },
      });
    },
    onSuccess: () => {
      toast.success("Copy chosen — rows recalculated.");
      setPick(null);
      setReason("");
      onSaved();
    },
    onError: (e) =>
      toast.error(e instanceof Error ? e.message : "Could not save"),
  });
  const groups = ws.sheetIssueGroups;
  if (!groups.length) return null;
  const fileName = (sheetId: number) => {
    const s = ws.sheets.find((x) => x.id === sheetId);
    const f = ws.files.find((x) => x.id === s?.fileId);
    return `${f?.filename ?? "file"} p.${s?.pageNumber ?? "?"}`;
  };
  const unresolved = groups.filter((g) => g.status === "unresolved").length;
  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base font-medium">
          Repeated sheets ({groups.length})
        </CardTitle>
        <CardDescription>
          {unresolved
            ? `${unresolved} sheet number(s) appear more than once with no proven valid copy. Their quantities are left unresolved until you choose.`
            : "Every repeated sheet has a valid copy, chosen from issue evidence or by an estimator."}
        </CardDescription>
      </CardHeader>
      <CardContent className="p-0">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Sheet</TableHead>
              <TableHead>Building</TableHead>
              <TableHead>Copy</TableHead>
              <TableHead>Issue evidence</TableHead>
              <TableHead>Status</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {groups.flatMap((g) =>
              g.candidates.map((c, i) => (
                <TableRow key={`${g.issueKey}-${c.sheetId}`}>
                  <TableCell className="font-medium">
                    {i === 0 ? g.sheetLabel : ""}
                  </TableCell>
                  <TableCell className="text-xs">
                    {i === 0 ? (g.building ?? "Unknown") : ""}
                  </TableCell>
                  <TableCell className="text-xs">
                    {fileName(c.sheetId)}
                  </TableCell>
                  <TableCell className="max-w-72 text-xs text-muted-foreground">
                    {c.evidence}
                  </TableCell>
                  <TableCell>
                    {c.status === "unresolved" ? (
                      <div className="flex items-center gap-2">
                        <Badge variant="destructive">Unresolved</Badge>
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={() =>
                            setPick({ group: g, sheetId: c.sheetId })
                          }
                        >
                          Use this copy
                        </Button>
                      </div>
                    ) : (
                      <Badge
                        variant={
                          c.status === "superseded" ? "outline" : "secondary"
                        }
                      >
                        {c.status === "superseded" ? "Not counted" : "Counted"}
                        {g.decision?.state === "applied" &&
                        c.status === "current"
                          ? " · chosen"
                          : ""}
                      </Badge>
                    )}
                  </TableCell>
                </TableRow>
              )),
            )}
          </TableBody>
        </Table>
      </CardContent>
      <Dialog open={!!pick} onOpenChange={(o) => !o && setPick(null)}>
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>
              Use {pick ? fileName(pick.sheetId) : ""} for{" "}
              {pick?.group.sheetLabel}?
            </DialogTitle>
          </DialogHeader>
          <p className="text-sm text-muted-foreground">
            The other copies stay available as evidence but are not counted.
          </p>
          <Field>
            <FieldLabel htmlFor="general-issue-reason">Reason</FieldLabel>
            <Input
              id="general-issue-reason"
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              placeholder="e.g. Confirmed with architect: revision 3 copy is current"
            />
          </Field>
          <DialogFooter>
            <Button
              onClick={() => decide.mutate()}
              disabled={!reason.trim() || decide.isPending}
            >
              Save choice
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </Card>
  );
}
