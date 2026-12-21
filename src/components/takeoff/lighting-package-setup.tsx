/**
 * Start a lighting-fixture takeoff from a whole bid package. Used on the
 * takeoff page and in the project's "Upload bid package" dialog.
 */
import { useQueryClient } from "@tanstack/react-query";
import { IconUpload } from "@tabler/icons-react";
import { useState } from "react";
import { toast } from "sonner";
import {
  BidPackagePicker,
  type PreparedPackage,
  type UploadResume,
  UploadInterruptedError,
  uploadBidPackage,
} from "@/components/takeoff/bid-package";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field";
import { Progress } from "@/components/ui/progress";
import { lightingTakeoffsKey } from "@/hooks/useLightingTakeoff";
import { cn } from "@/lib/utils";

export function VisionOption({
  id,
  checked,
  onChange,
}: {
  id: string;
  checked: boolean;
  onChange: (v: boolean) => void;
}) {
  return (
    <Field orientation="horizontal">
      <Checkbox
        id={id}
        checked={checked}
        onCheckedChange={(v) => onChange(v === true)}
      />
      <div className="flex flex-col gap-1">
        <FieldLabel htmlFor={id}>
          Use the picture reader where text is missing
        </FieldLabel>
        <FieldDescription>
          Only for scanned pages and removals plans whose fixtures carry no
          tags. Those counts are always flagged for review.
        </FieldDescription>
      </div>
    </Field>
  );
}

export function UploadProgress({
  done,
  total,
}: {
  done: number;
  total: number;
}) {
  return (
    <Alert>
      <AlertTitle>Uploading the bid package</AlertTitle>
      <AlertDescription className="flex flex-col gap-2">
        <Progress value={total ? (done / total) * 100 : 0} />
        <span className="text-xs">
          Part {done} of {total} — keep this page open.
        </span>
      </AlertDescription>
    </Alert>
  );
}

export function LightingPackageSetup({
  projectId,
  onCreated,
  bare = false,
}: {
  projectId: number;
  onCreated: (id: number) => void;
  /** Without the card frame (inside a dialog). */
  bare?: boolean;
}) {
  const qc = useQueryClient();
  const [pkg, setPkg] = useState<PreparedPackage | null>(null);
  const [useVision, setUseVision] = useState(true);
  const [progress, setProgress] = useState<{
    done: number;
    total: number;
  } | null>(null);

  const [resume, setResume] = useState<UploadResume | null>(null);
  const start = async () => {
    if (!pkg) return;
    try {
      const id = await uploadBidPackage(projectId, pkg, {
        useVision,
        resume,
        onProgress: (done, total) => setProgress({ done, total }),
      });
      setResume(null);
      qc.invalidateQueries({ queryKey: lightingTakeoffsKey(projectId) });
      onCreated(id);
    } catch (e) {
      // Keep the created takeoff and stored parts: Retry continues.
      if (e instanceof UploadInterruptedError) setResume(e.resume);
      toast.error(e instanceof Error ? e.message : "Upload failed.");
      setProgress(null);
    }
  };

  const body = (
    <div className="flex flex-col gap-4">
      <BidPackagePicker
        value={pkg}
        onChange={(p) => {
          setPkg(p);
          setResume(null);
        }}
        disabled={progress !== null}
      />
      <VisionOption
        id={`use-vision-${bare ? "d" : "p"}`}
        checked={useVision}
        onChange={setUseVision}
      />
      {progress && <UploadProgress {...progress} />}
    </div>
  );
  const button = (
    <Button disabled={!pkg || progress !== null} onClick={start}>
      <IconUpload className="size-4" />{" "}
      {resume ? "Retry upload (continue)" : "Upload and read drawings"}
    </Button>
  );

  if (bare)
    return (
      <div className="flex flex-col gap-4">
        {body}
        <div className={cn("flex justify-end")}>{button}</div>
      </div>
    );
  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base font-medium">
          Upload the bid package
        </CardTitle>
        <CardDescription>
          Choose or drag in the whole folder, or a .zip of it. Zips inside are
          opened, identical copies are read once, and bonds, letters and adverts
          are skipped. All selected electrical systems are counted — power
          devices, lighting, fire alarm, technology, security, AV, theatrical
          and rigging — and priced from the project's Price Book.
        </CardDescription>
      </CardHeader>
      <CardContent>{body}</CardContent>
      <CardFooter>{button}</CardFooter>
    </Card>
  );
}
