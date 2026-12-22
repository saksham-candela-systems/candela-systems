import { Badge } from "@/components/ui/badge";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import type { SavedQuantityRow } from "@/services/db/takeoffWorkbookService";

/** Read-only saved quantities shown when no workbook can be built. */
export function SavedQuantityGrid({ rows }: { rows: SavedQuantityRow[] }) {
  if (!rows.length)
    return (
      <p className="p-3 text-sm text-muted-foreground">
        No saved quantities yet.
      </p>
    );
  return (
    <div
      className="min-h-0 flex-1 overflow-auto rounded border"
      data-testid="saved-quantity-grid"
    >
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>Building</TableHead>
            <TableHead>Drawing</TableHead>
            <TableHead>Description / tag</TableHead>
            <TableHead>Work action</TableHead>
            <TableHead className="text-right">Quantity</TableHead>
            <TableHead>Status</TableHead>
            <TableHead>Source</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {rows.map((r) => (
            <TableRow key={r.id} data-line-id={r.id}>
              <TableCell>{r.building}</TableCell>
              <TableCell>{r.dwg}</TableCell>
              <TableCell className="max-w-[28rem] truncate">
                {r.description}
              </TableCell>
              <TableCell>{r.action}</TableCell>
              <TableCell className="text-right tabular-nums">
                {r.qty === null ? "—" : r.qty} {r.unit}
              </TableCell>
              <TableCell>
                {r.qtyStatus === "unknown" ? (
                  <Badge variant="destructive">Unknown</Badge>
                ) : r.qtyStatus === "minimum" ? (
                  <Badge variant="secondary">At least</Badge>
                ) : (
                  <Badge variant="outline">Counted</Badge>
                )}
                {r.edited && (
                  <Badge variant="outline" className="ml-1">
                    Edited
                  </Badge>
                )}
              </TableCell>
              <TableCell className="max-w-[16rem] truncate text-xs text-muted-foreground">
                {r.source}
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  );
}
