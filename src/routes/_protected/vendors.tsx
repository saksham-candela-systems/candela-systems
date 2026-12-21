/**
 * Cross-project vendor/package dashboard + company supplier directory.
 */
import { IconPlus } from "@tabler/icons-react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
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
import { Checkbox } from "@/components/ui/checkbox";
import { Field, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  NativeSelect,
  NativeSelectOption,
} from "@/components/ui/native-select";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  CompanyPreferencesCard,
  SupplierImportCard,
} from "@/components/company/supplier-preferences";
import { Textarea } from "@/components/ui/textarea";
import { useCapabilities } from "@/hooks/useCapabilities";
import {
  LIFECYCLE_LABEL,
  PACKAGE_DEFS,
  PACKAGE_TYPES,
  type PackageType,
} from "@/lib/vendor/packages";
import {
  listSuppliers,
  saveSupplier,
  vendorDashboard,
} from "@/services/db/vendorService";

export const Route = createFileRoute("/_protected/vendors")({
  component: VendorsPage,
});

const money = (n: number | null) =>
  n === null
    ? "unknown"
    : `$${n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

function VendorsPage() {
  const { data: caps, isLoading } = useCapabilities();
  const enabled = caps?.databaseEnabled === true;
  if (isLoading) return <Skeleton className="h-64 w-full" />;
  if (!enabled)
    return (
      <p className="text-sm text-muted-foreground">Database not configured.</p>
    );
  return (
    <div className="flex flex-col gap-4">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">
          Vendors &amp; packages
        </h1>
        <p className="text-sm text-muted-foreground">
          Package status across projects and the company supplier directory.
        </p>
      </div>
      <Tabs defaultValue="dashboard">
        <TabsList>
          <TabsTrigger value="dashboard">Package dashboard</TabsTrigger>
          <TabsTrigger value="suppliers">Supplier directory</TabsTrigger>
        </TabsList>
        <TabsContent value="dashboard">
          <Dashboard />
        </TabsContent>
        <TabsContent value="suppliers">
          <div className="flex flex-col gap-4">
            <Suppliers />
            <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
              <div className="lg:col-span-2">
                <CompanyPreferencesCard />
              </div>
              <SupplierImportCard />
            </div>
          </div>
        </TabsContent>
      </Tabs>
    </div>
  );
}

function Dashboard() {
  const q = useQuery({
    queryKey: ["vendor-dashboard"],
    queryFn: () => vendorDashboard(),
  });
  const [filter, setFilter] = useState("all");
  const rows = (q.data ?? []).filter((r) =>
    filter === "all"
      ? true
      : filter === "missing"
        ? r.issues.some((i) => /missing|budget only/.test(i))
        : filter === "expired"
          ? r.issues.some((i) => /expired/.test(i))
          : filter === "pending"
            ? r.issues.some((i) => /pending/.test(i))
            : r.issues.length > 0,
  );
  return (
    <Card>
      <CardHeader>
        <CardTitle>Packages</CardTitle>
        <CardDescription>
          Amount basis shows whether a figure is an accepted quote, a
          provisional budget or unknown.
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        <NativeSelect
          aria-label="Filter"
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
          className="w-64"
        >
          <NativeSelectOption value="all">All packages</NativeSelectOption>
          <NativeSelectOption value="missing">Missing quote</NativeSelectOption>
          <NativeSelectOption value="expired">Expired quote</NativeSelectOption>
          <NativeSelectOption value="pending">
            Pending acceptance
          </NativeSelectOption>
          <NativeSelectOption value="issues">
            Any outstanding issue
          </NativeSelectOption>
        </NativeSelect>
        {q.isLoading ? (
          <Skeleton className="h-32 w-full" />
        ) : !rows.length ? (
          <p className="text-sm text-muted-foreground">No packages match.</p>
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Project</TableHead>
                <TableHead>Package</TableHead>
                <TableHead>Buildings / scope</TableHead>
                <TableHead>Suppliers</TableHead>
                <TableHead>Status</TableHead>
                <TableHead>Basis</TableHead>
                <TableHead className="text-right">Amount</TableHead>
                <TableHead>Valid until</TableHead>
                <TableHead>Outstanding</TableHead>
                <TableHead>Next action</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((r) => (
                <TableRow key={r.id}>
                  <TableCell>
                    <Link
                      to="/takeoff/$projectId"
                      params={{ projectId: String(r.projectId) }}
                      className="underline"
                    >
                      {r.projectName}
                    </Link>
                    {r.fictional && (
                      <Badge variant="outline" className="ml-1">
                        test
                      </Badge>
                    )}
                  </TableCell>
                  <TableCell>{r.label}</TableCell>
                  <TableCell className="text-xs">
                    {r.buildings.join(", ") || "all"} ·{" "}
                    {r.scopes.join(", ") || "all"}
                  </TableCell>
                  <TableCell className="max-w-48 whitespace-normal text-xs">
                    {r.suppliers.join(", ") || "—"}
                  </TableCell>
                  <TableCell>
                    <Badge variant="secondary">
                      {LIFECYCLE_LABEL[r.lifecycle]}
                    </Badge>
                  </TableCell>
                  <TableCell className="text-xs">{r.basis}</TableCell>
                  <TableCell className="text-right">
                    {money(r.amount)}
                  </TableCell>
                  <TableCell>{r.validUntil ?? "—"}</TableCell>
                  <TableCell className="max-w-56 whitespace-normal text-xs">
                    {r.issues.join("; ") || "—"}
                  </TableCell>
                  <TableCell className="text-xs">{r.next}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </CardContent>
    </Card>
  );
}

type Sup = Awaited<ReturnType<typeof listSuppliers>>[number];
const empty = {
  name: "",
  packageTypes: [] as PackageType[],
  email: "",
  phone: "",
  address: "",
  notes: "",
  preferredRank: "",
  contact: "",
  fictional: false,
};

function Suppliers() {
  const qc = useQueryClient();
  const q = useQuery({
    queryKey: ["suppliers"],
    queryFn: () => listSuppliers(),
  });
  const [edit, setEdit] = useState<Sup | null>(null);
  const [f, setF] = useState(empty);
  const save = useMutation({
    mutationFn: () =>
      saveSupplier({
        data: {
          requestId: crypto.randomUUID().replace(/-/g, ""),
          id: edit?.id ?? null,
          baseRevision: edit?.revision ?? null,
          supplier: {
            name: f.name,
            packageTypes: f.packageTypes,
            contacts: f.contact ? [{ name: f.contact }] : [],
            email: f.email || null,
            phone: f.phone || null,
            address: f.address || null,
            notes: f.notes || null,
            preferredRank: f.preferredRank ? Number(f.preferredRank) : null,
            fictional: f.fictional,
          },
        },
      }),
    onSuccess: () => {
      toast.success("Supplier saved.");
      setEdit(null);
      setF(empty);
      qc.invalidateQueries({ queryKey: ["suppliers"] });
    },
    onError: (e) =>
      toast.error(e instanceof Error ? e.message : "Could not save."),
  });
  return (
    <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
      <Card className="lg:col-span-2">
        <CardHeader>
          <CardTitle>Suppliers</CardTitle>
          <CardDescription>
            Company records; projects select preferred/alternate suppliers per
            package.
          </CardDescription>
        </CardHeader>
        <CardContent>
          {q.isLoading ? (
            <Skeleton className="h-32 w-full" />
          ) : !q.data?.length ? (
            <p className="text-sm text-muted-foreground">No suppliers yet.</p>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Rank</TableHead>
                  <TableHead>Name</TableHead>
                  <TableHead>Packages</TableHead>
                  <TableHead>Contact</TableHead>
                  <TableHead className="text-right">Edit</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {q.data.map((s) => (
                  <TableRow key={s.id}>
                    <TableCell>{s.preferredRank ?? "—"}</TableCell>
                    <TableCell className="font-medium">
                      {s.name}{" "}
                      {s.fictional && (
                        <Badge variant="outline">fictional</Badge>
                      )}{" "}
                      {s.origin === "seed" && (
                        <Badge variant="outline">historical source</Badge>
                      )}{" "}
                      {!s.email && (
                        <Badge variant="secondary">contact incomplete</Badge>
                      )}
                    </TableCell>
                    <TableCell className="text-xs">
                      {s.packageTypes
                        .map((t) => PACKAGE_DEFS[t]?.label ?? t)
                        .join(", ") || "any"}
                    </TableCell>
                    <TableCell className="text-xs">
                      {[s.contacts[0]?.name, s.email, s.phone]
                        .filter(Boolean)
                        .join(" · ") || "—"}
                    </TableCell>
                    <TableCell className="text-right">
                      <Button
                        size="sm"
                        variant="ghost"
                        onClick={() => {
                          setEdit(s);
                          setF({
                            name: s.name,
                            packageTypes: s.packageTypes,
                            email: s.email ?? "",
                            phone: s.phone ?? "",
                            address: s.address ?? "",
                            notes: s.notes ?? "",
                            preferredRank: s.preferredRank
                              ? String(s.preferredRank)
                              : "",
                            contact: s.contacts[0]?.name ?? "",
                            fictional: s.fictional,
                          });
                        }}
                      >
                        Edit
                      </Button>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>
      <Card>
        <CardHeader>
          <CardTitle>{edit ? `Edit ${edit.name}` : "New supplier"}</CardTitle>
        </CardHeader>
        <CardContent>
          <FieldGroup>
            <Field>
              <FieldLabel>Name</FieldLabel>
              <Input
                aria-label="Supplier name"
                value={f.name}
                onChange={(e) => setF({ ...f, name: e.target.value })}
              />
            </Field>
            <div className="flex flex-col gap-1">
              <span className="text-sm">Package types</span>
              {PACKAGE_TYPES.map((t) => (
                <span key={t} className="flex items-center gap-2 text-sm">
                  <Checkbox
                    id={`pt-${t}`}
                    checked={f.packageTypes.includes(t)}
                    onCheckedChange={(c) =>
                      setF({
                        ...f,
                        packageTypes: c
                          ? [...f.packageTypes, t]
                          : f.packageTypes.filter((x) => x !== t),
                      })
                    }
                  />
                  <Label htmlFor={`pt-${t}`}>{PACKAGE_DEFS[t].label}</Label>
                </span>
              ))}
            </div>
            <Field>
              <FieldLabel>Contact name</FieldLabel>
              <Input
                aria-label="Contact name"
                value={f.contact}
                onChange={(e) => setF({ ...f, contact: e.target.value })}
              />
            </Field>
            <Field>
              <FieldLabel>Email</FieldLabel>
              <Input
                aria-label="Email"
                value={f.email}
                onChange={(e) => setF({ ...f, email: e.target.value })}
              />
            </Field>
            <Field>
              <FieldLabel>Phone</FieldLabel>
              <Input
                aria-label="Phone"
                value={f.phone}
                onChange={(e) => setF({ ...f, phone: e.target.value })}
              />
            </Field>
            <Field>
              <FieldLabel>Preferred rank (1 = first)</FieldLabel>
              <Input
                aria-label="Preferred rank"
                value={f.preferredRank}
                onChange={(e) => setF({ ...f, preferredRank: e.target.value })}
              />
            </Field>
            <Field>
              <FieldLabel>Address / notes</FieldLabel>
              <Textarea
                aria-label="Notes"
                value={f.notes}
                onChange={(e) => setF({ ...f, notes: e.target.value })}
              />
            </Field>
            <span className="flex items-center gap-2 text-sm">
              <Checkbox
                id="fict"
                checked={f.fictional}
                onCheckedChange={(c) => setF({ ...f, fictional: c === true })}
              />
              <Label htmlFor="fict">Fictional / test record</Label>
            </span>
            <div className="flex gap-2">
              <Button
                disabled={!f.name.trim() || save.isPending}
                onClick={() => save.mutate()}
              >
                <IconPlus className="size-4" />{" "}
                {edit ? "Save changes" : "Add supplier"}
              </Button>
              {edit && (
                <Button
                  variant="outline"
                  onClick={() => {
                    setEdit(null);
                    setF(empty);
                  }}
                >
                  Cancel
                </Button>
              )}
            </div>
          </FieldGroup>
        </CardContent>
      </Card>
    </div>
  );
}
