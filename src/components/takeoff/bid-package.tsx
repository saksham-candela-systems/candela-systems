/**
 * Bid-package picking and upload, shared by the takeoff page, the new /
 * edit project form and the project's Documents card. A package is a folder
 * or a .zip (zips inside are opened); identical files are kept once.
 */
import {
  IconFileZip,
  IconFolderOpen,
  IconLoader2,
  IconX,
} from "@tabler/icons-react";
import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import {
  baseName,
  dedupeBySha,
  expandEntries,
  MAX_PACKAGE_FILES,
  type HashedEntry,
  type RawEntry,
} from "@/lib/takeoff/lighting/intake";
import { cn } from "@/lib/utils";
import {
  createLightingTakeoff,
  startLightingTakeoff,
  uploadLightingChunk,
} from "@/services/db/lightingTakeoffService";

const CHUNK = 4 * 1024 * 1024;

export type PreparedPackage = {
  unique: (HashedEntry & { duplicates: string[] })[];
  dropped: number;
  log: string[];
  totalBytes: number;
};

async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const d = await crypto.subtle.digest("SHA-256", bytes.slice().buffer);
  return [...new Uint8Array(d)]
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

function toBase64(bytes: Uint8Array): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result).split(",")[1] ?? "");
    r.onerror = () => reject(new Error("Could not read a file part."));
    r.readAsDataURL(new Blob([bytes.slice().buffer]));
  });
}

export const formatMb = (n: number) => `${(n / 1024 / 1024).toFixed(1)} MB`;

export async function prepareBidPackage(
  files: { path: string; file: File }[],
): Promise<PreparedPackage> {
  const raw: RawEntry[] = await Promise.all(
    files.map(async (f) => ({
      path: f.path,
      bytes: new Uint8Array(await f.file.arrayBuffer()),
    })),
  );
  const log: string[] = [];
  const entries = expandEntries(raw, 0, log);
  const hashed = await Promise.all(
    entries.map(async (e) => ({ ...e, sha256: await sha256Hex(e.bytes) })),
  );
  const { unique, dropped } = dedupeBySha(hashed);
  if (dropped)
    log.push(`${dropped} byte-identical duplicate file(s) removed (SHA-256).`);
  if (unique.length > MAX_PACKAGE_FILES)
    throw new Error(
      `The package has ${unique.length} distinct files; at most ${MAX_PACKAGE_FILES} can be read in one takeoff. Upload the drawings, addenda and specifications only.`,
    );
  return {
    unique,
    dropped,
    log,
    totalBytes: unique.reduce((a, f) => a + f.bytes.length, 0),
  };
}

/**
 * Upload state kept across retries: the takeoff already created and the
 * parts already stored, so "Retry upload" continues instead of starting a
 * new takeoff and re-sending everything.
 */
export type UploadResume = { takeoffId: number; done: Set<string> };

export class UploadInterruptedError extends Error {
  constructor(
    message: string,
    readonly resume: UploadResume,
  ) {
    super(message);
    this.name = "UploadInterruptedError";
  }
}

const PART_TRIES = 3;

/** Creates the takeoff (once), uploads every missing part and starts reading. */
export async function uploadBidPackage(
  projectId: number,
  pkg: PreparedPackage,
  opts: {
    useVision: boolean;
    onProgress?: (done: number, total: number) => void;
    resume?: UploadResume | null;
  },
): Promise<number> {
  const parts = (f: { bytes: Uint8Array }) =>
    Math.max(1, Math.ceil(f.bytes.length / CHUNK));
  const total = pkg.unique.reduce((a, f) => a + parts(f), 0);
  if (pkg.unique.length > MAX_PACKAGE_FILES)
    throw new Error(
      `A package can have at most ${MAX_PACKAGE_FILES} distinct files (this one has ${pkg.unique.length}).`,
    );
  const id =
    opts.resume?.takeoffId ??
    (
      await createLightingTakeoff({
        data: {
          projectId,
          useVision: opts.useVision,
          intakeLog: pkg.log,
          files: pkg.unique.map((f) => ({
            path: f.path,
            name: baseName(f.path),
            sha256: f.sha256,
            size: f.bytes.length,
            chunks: parts(f),
            duplicates: f.duplicates,
          })),
        },
      })
    ).id;
  const state: UploadResume = opts.resume ?? { takeoffId: id, done: new Set() };
  opts.onProgress?.(state.done.size, total);
  for (const f of pkg.unique) {
    for (let i = 0; i < parts(f); i++) {
      const key = `${f.sha256}:${i}`;
      if (state.done.has(key)) continue;
      let lastErr: unknown = null;
      for (let t = 0; t < PART_TRIES; t++) {
        try {
          await uploadLightingChunk({
            data: {
              takeoffId: id,
              sha256: f.sha256,
              index: i,
              base64: await toBase64(
                f.bytes.subarray(i * CHUNK, (i + 1) * CHUNK),
              ),
            },
          });
          lastErr = null;
          break;
        } catch (e) {
          lastErr = e;
          await new Promise((r) => setTimeout(r, 1000 * 2 ** t));
        }
      }
      if (lastErr)
        throw new UploadInterruptedError(
          `Upload stopped at "${baseName(f.path)}" part ${i + 1} (${state.done.size} of ${total} parts stored): ${lastErr instanceof Error ? lastErr.message : String(lastErr)}. Retry continues from here.`,
          state,
        );
      state.done.add(key);
      opts.onProgress?.(state.done.size, total);
    }
  }
  await startLightingTakeoff({ data: id });
  return id;
}

// ─── drag & drop of folders ────────────────────────────────────────────────

type FsEntry = {
  isFile: boolean;
  isDirectory: boolean;
  name: string;
  fullPath: string;
  file?: (ok: (f: File) => void, err: (e: unknown) => void) => void;
  createReader?: () => {
    readEntries: (
      ok: (e: FsEntry[]) => void,
      err: (e: unknown) => void,
    ) => void;
  };
};

async function walk(entry: FsEntry, out: { path: string; file: File }[]) {
  if (entry.isFile && entry.file) {
    const file = await new Promise<File>((ok, err) => entry.file?.(ok, err));
    out.push({ path: entry.fullPath.replace(/^\//, ""), file });
    return;
  }
  if (entry.isDirectory && entry.createReader) {
    const reader = entry.createReader();
    // readEntries returns batches until an empty one.
    for (;;) {
      const batch = await new Promise<FsEntry[]>((ok, err) =>
        reader.readEntries(ok, err),
      );
      if (!batch.length) break;
      for (const e of batch) await walk(e, out);
    }
  }
}

async function filesFromDrop(dt: DataTransfer) {
  const out: { path: string; file: File }[] = [];
  const entries = [...dt.items]
    .map((i) => i.webkitGetAsEntry?.() as unknown as FsEntry | null)
    .filter((e): e is FsEntry => !!e);
  if (entries.length) for (const e of entries) await walk(e, out);
  else for (const f of [...dt.files]) out.push({ path: f.name, file: f });
  return out;
}

// ─── picker ────────────────────────────────────────────────────────────────

/**
 * Drop zone + "Choose folder" / "Choose .zip" buttons. Reports the prepared
 * (unzipped, de-duplicated) package; shows what will be uploaded.
 */
export function BidPackagePicker({
  value,
  onChange,
  disabled,
  showFiles = true,
}: {
  value: PreparedPackage | null;
  onChange: (pkg: PreparedPackage | null) => void;
  disabled?: boolean;
  showFiles?: boolean;
}) {
  const folderInput = useRef<HTMLInputElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const [preparing, setPreparing] = useState(false);
  const [over, setOver] = useState(false);

  useEffect(() => {
    folderInput.current?.setAttribute("webkitdirectory", "");
    folderInput.current?.setAttribute("directory", "");
  }, []);

  const take = async (list: { path: string; file: File }[]) => {
    if (!list.length) return;
    setPreparing(true);
    try {
      onChange(await prepareBidPackage(list));
    } catch (e) {
      toast.error(
        e instanceof Error ? e.message : "Could not read the package.",
      );
    } finally {
      setPreparing(false);
    }
  };
  const fromInput = (fl: FileList | null) =>
    take(
      [...(fl ?? [])].map((f) => ({
        path: f.webkitRelativePath || f.name,
        file: f,
      })),
    );
  const busy = disabled || preparing;

  return (
    <div className="flex flex-col gap-3">
      <input
        ref={folderInput}
        type="file"
        multiple
        className="hidden"
        onChange={(e) => {
          fromInput(e.target.files);
          e.target.value = "";
        }}
      />
      <input
        ref={fileInput}
        type="file"
        multiple
        accept=".zip,.pdf,.doc,.docx"
        className="hidden"
        onChange={(e) => {
          fromInput(e.target.files);
          e.target.value = "";
        }}
      />
      {/* biome-ignore lint/a11y/noStaticElementInteractions: drop target; the buttons inside are the keyboard path */}
      <div
        onDragOver={(e) => {
          e.preventDefault();
          if (!busy) setOver(true);
        }}
        onDragLeave={() => setOver(false)}
        onDrop={async (e) => {
          e.preventDefault();
          setOver(false);
          if (busy) return;
          await take(await filesFromDrop(e.dataTransfer));
        }}
        className={cn(
          "flex flex-col items-center justify-center gap-3 rounded-lg border border-dashed p-6 text-center transition-colors",
          over ? "border-primary bg-primary/5" : "bg-muted/40",
        )}
      >
        {preparing ? (
          <p className="flex items-center gap-2 text-sm text-muted-foreground">
            <IconLoader2 className="size-4 animate-spin" /> Unzipping and
            checking for duplicates…
          </p>
        ) : value ? (
          <div className="flex flex-wrap items-center justify-center gap-2 text-sm">
            <Badge variant="secondary">{value.unique.length} files</Badge>
            <Badge variant="outline">{formatMb(value.totalBytes)}</Badge>
            {value.dropped > 0 && (
              <Badge variant="outline">
                {value.dropped} duplicates removed
              </Badge>
            )}
            <Button
              size="sm"
              variant="ghost"
              disabled={busy}
              onClick={() => onChange(null)}
            >
              <IconX className="size-4" /> Clear
            </Button>
          </div>
        ) : (
          <p className="text-sm text-muted-foreground">
            Drag the bid package folder or .zip here
          </p>
        )}
        <div className="flex flex-wrap justify-center gap-2">
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={busy}
            onClick={() => folderInput.current?.click()}
          >
            <IconFolderOpen className="size-4" /> Choose folder
          </Button>
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={busy}
            onClick={() => fileInput.current?.click()}
          >
            <IconFileZip className="size-4" /> Choose .zip or files
          </Button>
        </div>
      </div>
      {showFiles && value && (
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>File</TableHead>
              <TableHead className="text-right">Size</TableHead>
              <TableHead>Identical copies</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {value.unique.map((f) => (
              <TableRow key={f.sha256}>
                <TableCell className="max-w-md truncate text-sm">
                  {f.path}
                </TableCell>
                <TableCell className="text-right text-sm">
                  {formatMb(f.bytes.length)}
                </TableCell>
                <TableCell className="text-xs text-muted-foreground">
                  {f.duplicates.join(", ") || "—"}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
    </div>
  );
}
