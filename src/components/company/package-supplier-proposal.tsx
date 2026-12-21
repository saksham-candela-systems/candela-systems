/**
 * Read-only: the company's proposed preferred supplier and alternates for a
 * package. A proposal only — suppliers already selected on the project win.
 */
import { useQuery } from "@tanstack/react-query";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import { listCompanyPreferences } from "@/services/db/companySupplierService";

export function PackageSupplierProposal({
  packageType,
  selectedSupplierIds,
}: {
  packageType: string;
  selectedSupplierIds: number[];
}) {
  const q = useQuery({
    queryKey: ["company-prefs", packageType],
    queryFn: () => listCompanyPreferences({ data: { packageType } }),
  });
  if (q.isLoading) return <Skeleton className="h-10 w-full" />;
  const list = (q.data ?? []).filter((p) => p.active);
  if (!list.length)
    return (
      <p className="text-xs text-muted-foreground">
        No company supplier preference for this package.
      </p>
    );
  const [first, ...alts] = list;
  const chosen = (id: number) => selectedSupplierIds.includes(id);
  return (
    <div className="flex flex-col gap-1 text-xs">
      <p className="text-muted-foreground">
        Company proposal (project selection overrides):
      </p>
      <p>
        <span className="font-medium">Preferred: {first.supplierName}</span>{" "}
        {chosen(first.supplierId) && <Badge variant="outline">selected</Badge>}{" "}
        {!first.contactComplete && (
          <Badge variant="secondary">contact incomplete</Badge>
        )}
      </p>
      {alts.length > 0 && (
        <p>
          Alternates:{" "}
          {alts
            .map(
              (a) =>
                `${a.supplierName}${chosen(a.supplierId) ? " (selected)" : ""}${a.contactComplete ? "" : " (contact incomplete)"}`,
            )
            .join(", ")}
        </p>
      )}
      {list.some((p) => p.note && p.origin === "seed") && (
        <p className="text-muted-foreground italic">
          Notes on these suppliers are historical internal notes — not current
          quotes.
        </p>
      )}
    </div>
  );
}
