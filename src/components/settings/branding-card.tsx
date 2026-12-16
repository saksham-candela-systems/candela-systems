/**
 * src/components/settings/branding-card.tsx
 *
 * The images the documents carry, and where they go.
 *
 * Two different kinds of setting live here on purpose:
 *
 *  - The IMAGE is an upload. It saves the moment it is chosen (and removing it
 *    deletes it), because a half-uploaded logo waiting behind a Save button is
 *    a state nobody can reason about.
 *  - The SLOT is layout configuration, stored in the same JSON as the header
 *    lines, so it is part of this page's form and saves with it. Writing it
 *    immediately would mean reading the header back from the server and
 *    quietly discarding whatever the line editor above has unsaved.
 *
 * Nothing here knows what a header logo looks like or where it can go: the
 * roles come from `BRANDING_ROLES` and the slots from `HEADER_SLOTS`, so the
 * footer logo, signature image or certification badge that gets asked for next
 * is a value, not a new card.
 */

import { useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import {
  IconAlertTriangle,
  IconInfoCircle,
  IconLoader2,
  IconPhoto,
  IconTrash,
  IconUpload,
} from "@tabler/icons-react";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { useCapabilities } from "@/hooks/useCapabilities";
import {
  BRANDING_ACCEPT_ATTRIBUTE,
  BRANDING_MAX_BYTES,
  checkBrandingUpload,
  formatBytes,
  isSvgAsset,
} from "@/lib/brandingAssets";
import {
  BRANDING_ROLES,
  HEADER_SLOTS,
  HEADER_SLOT_LABEL,
  type HeaderLayout,
  type HeaderSlotName,
  headerAssetSlot,
  setHeaderAssetSlot,
} from "@/lib/documentHeader";
import {
  clearBrandingAsset,
  getBrandingAssetBytes,
  uploadBrandingAsset,
} from "@/services/db/brandingService";

/** "Not shown" has to be a real option, not an empty Select value. */
const NOT_SHOWN = "none";

/** Reads a picked file as base64 — the same approach the New Project form uses. */
function readFileAsBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = reader.result as string;
      resolve(result.split(",")[1] ?? result);
    };
    reader.onerror = () =>
      reject(new Error(`Couldn't read "${file.name}" from your computer.`));
    reader.readAsDataURL(file);
  });
}

export function BrandingCard({
  layout,
  onLayoutChange,
}: {
  layout: HeaderLayout;
  onLayoutChange: (layout: HeaderLayout) => void;
}) {
  const { data: caps } = useCapabilities();

  return (
    <Card className="shadow-none">
      <CardHeader>
        <CardTitle className="text-base flex items-center gap-2">
          <IconPhoto className="size-4" />
          Branding
        </CardTitle>
        <CardDescription>
          Images printed on the documents, and which part of the header they sit
          in. PNG, JPEG or SVG, up to {formatBytes(BRANDING_MAX_BYTES)}.
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-6">
        {caps?.s3Enabled === false ? (
          <div className="flex items-start gap-2.5 rounded-lg border border-amber-300 bg-amber-50 p-3">
            <IconAlertTriangle className="mt-0.5 size-4 shrink-0 text-amber-600" />
            <div>
              <p className="text-sm font-medium text-amber-900">
                File storage isn't set up
              </p>
              <p className="mt-0.5 text-xs text-amber-900">
                Images can't be stored, so the documents keep printing text
                only. Ask an admin to enable storage.
              </p>
            </div>
          </div>
        ) : (
          BRANDING_ROLES.map((entry) => (
            <BrandingRoleRow
              key={entry.role}
              role={entry.role}
              label={entry.label}
              hint={entry.hint}
              layout={layout}
              onLayoutChange={onLayoutChange}
            />
          ))
        )}
      </CardContent>
    </Card>
  );
}

function BrandingRoleRow({
  role,
  label,
  hint,
  layout,
  onLayoutChange,
}: {
  role: string;
  label: string;
  hint: string;
  layout: HeaderLayout;
  onLayoutChange: (layout: HeaderLayout) => void;
}) {
  const qc = useQueryClient();
  const fileInput = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState<"upload" | "remove" | null>(null);

  const { data: asset, isLoading } = useQuery({
    queryKey: ["branding-asset", role],
    queryFn: () => getBrandingAssetBytes({ data: role }),
    staleTime: Number.POSITIVE_INFINITY,
  });

  const slot = headerAssetSlot(layout, role);

  const upload = useMutation({
    mutationFn: async (file: File) => {
      // Checked here as well as on the server, so a 5 MB file is refused
      // before a minute is spent base64-ing it.
      const check = checkBrandingUpload({
        mimeType: file.type,
        filename: file.name,
        size: file.size,
      });
      if (!check.ok) throw new Error(check.message);
      const base64 = await readFileAsBase64(file);
      return uploadBrandingAsset({
        data: {
          role,
          base64,
          filename: file.name,
          mimeType: file.type || "application/octet-stream",
        },
      });
    },
    onSuccess: (row) => {
      qc.invalidateQueries({ queryKey: ["branding-asset", role] });
      toast.success(`${label} uploaded`, {
        description: isSvgAsset(row.mimeType)
          ? "It will show on screen. SVG can't be drawn into the PDFs — upload a PNG for those."
          : slot
            ? `Printing in the ${HEADER_SLOT_LABEL[slot].toLowerCase()} of the header.`
            : "Choose where it should sit, then save this page.",
      });
    },
    onError: (err) => {
      toast.error("Couldn't upload that image", {
        description: err instanceof Error ? err.message : "Please try again.",
      });
    },
    onSettled: () => {
      setBusy(null);
      if (fileInput.current) fileInput.current.value = "";
    },
  });

  const remove = useMutation({
    mutationFn: () => clearBrandingAsset({ data: { role } }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["branding-asset", role] });
      toast.success(`${label} removed`, {
        description: "The documents print without it.",
      });
    },
    onError: () =>
      toast.error("Couldn't remove that image", {
        description: "Please try again.",
      }),
    onSettled: () => setBusy(null),
  });

  const available = asset?.available === true;

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-start gap-4">
        {/* Preview */}
        <div className="flex size-24 shrink-0 items-center justify-center overflow-hidden rounded-md border bg-muted/40 p-2">
          {isLoading ? (
            <Skeleton className="size-full" />
          ) : available ? (
            <img
              src={asset.dataUrl}
              alt={`${label} preview`}
              className="h-full w-full object-contain"
            />
          ) : (
            <IconPhoto className="size-6 text-muted-foreground" />
          )}
        </div>

        <div className="flex min-w-0 flex-1 flex-col gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-sm font-medium text-foreground">{label}</span>
            {available && isSvgAsset(asset.mimeType) && (
              <Badge variant="secondary" className="h-5 px-1.5 text-[10px]">
                SVG — screen only
              </Badge>
            )}
            {!available && (
              <Badge variant="outline" className="h-5 px-1.5 text-[10px]">
                Not uploaded
              </Badge>
            )}
          </div>

          <p className="text-[11px] leading-snug text-muted-foreground">
            {available
              ? `${asset.filename}${asset.width && asset.height ? ` · ${asset.width} × ${asset.height} px` : ""}`
              : hint}
          </p>

          <div className="flex flex-wrap items-center gap-2">
            <input
              ref={fileInput}
              type="file"
              accept={BRANDING_ACCEPT_ATTRIBUTE}
              className="hidden"
              onChange={(e) => {
                const file = e.target.files?.[0];
                if (!file) return;
                setBusy("upload");
                upload.mutate(file);
              }}
            />
            <Button
              size="sm"
              variant="outline"
              className="h-8 gap-1.5 text-xs"
              disabled={busy !== null}
              onClick={() => fileInput.current?.click()}
            >
              {busy === "upload" ? (
                <IconLoader2 className="size-3.5 animate-spin" />
              ) : (
                <IconUpload className="size-3.5" />
              )}
              {available ? "Replace image" : "Upload image"}
            </Button>

            {available && (
              <Button
                size="sm"
                variant="ghost"
                className="h-8 gap-1.5 text-xs text-muted-foreground hover:text-destructive"
                disabled={busy !== null}
                onClick={() => {
                  setBusy("remove");
                  remove.mutate();
                }}
              >
                {busy === "remove" ? (
                  <IconLoader2 className="size-3.5 animate-spin" />
                ) : (
                  <IconTrash className="size-3.5" />
                )}
                Remove
              </Button>
            )}

            {/* Where it goes — layout, so it saves with the page. */}
            <div className="flex items-center gap-2">
              <span className="text-[11px] text-muted-foreground">
                Position
              </span>
              <Select
                value={slot ?? NOT_SHOWN}
                onValueChange={(value) =>
                  onLayoutChange(
                    setHeaderAssetSlot(
                      layout,
                      role,
                      value === NOT_SHOWN ? null : (value as HeaderSlotName),
                    ),
                  )
                }
              >
                <SelectTrigger className="h-8 w-36 text-xs">
                  <SelectValue placeholder="Not shown" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={NOT_SHOWN} className="text-xs">
                    Not shown
                  </SelectItem>
                  {HEADER_SLOTS.map((name) => (
                    <SelectItem key={name} value={name} className="text-xs">
                      {HEADER_SLOT_LABEL[name]} of header
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </div>
        </div>
      </div>

      <div className="flex items-start gap-1.5">
        <IconInfoCircle className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" />
        <p className="text-[11px] leading-snug text-muted-foreground">
          The image saves as soon as you choose it. Its position is part of the
          header, so it applies when you save this page. SVG artwork shows on
          screen but cannot be drawn into the PDFs — upload a PNG or JPEG if it
          has to print.
        </p>
      </div>
    </div>
  );
}
