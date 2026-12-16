/**
 * Evidence thumbnail: renders one drawing page in the browser and outlines
 * the tags that were counted for a row.
 */
import { IconLoader2 } from "@tabler/icons-react";
import { useEffect, useRef, useState } from "react";
import type { Box } from "@/lib/takeoff/lighting/types";
import { cn } from "@/lib/utils";

export function PageEvidence({
  takeoffId,
  fileSha,
  page,
  boxes,
  className,
}: {
  takeoffId: number;
  fileSha: string;
  page: number;
  boxes: Box[];
  className?: string;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [state, setState] = useState<"loading" | "ready" | "error">("loading");

  useEffect(() => {
    let cancelled = false;
    setState("loading");
    (async () => {
      try {
        const pdfjs = await import("pdfjs-dist");
        const worker = await import("pdfjs-dist/build/pdf.worker.min.mjs?url");
        pdfjs.GlobalWorkerOptions.workerSrc = worker.default;
        const res = await fetch(
          `/api/lighting-page/${takeoffId}?sha=${fileSha}&page=${page}`,
        );
        if (!res.ok) throw new Error(await res.text());
        const doc = await pdfjs.getDocument({
          data: new Uint8Array(await res.arrayBuffer()),
          isEvalSupported: false,
        }).promise;
        const pg = await doc.getPage(1);
        const base = pg.getViewport({ scale: 1 });
        const scale = 1400 / Math.max(base.width, base.height);
        const vp = pg.getViewport({ scale });
        const c = canvas.current;
        if (!c || cancelled) return;
        c.width = vp.width;
        c.height = vp.height;
        const ctx = c.getContext("2d");
        if (!ctx) return;
        await pg.render({ canvasContext: ctx, viewport: vp }).promise;
        ctx.lineWidth = 3;
        ctx.strokeStyle = "rgb(220, 38, 38)";
        for (const b of boxes) {
          const pad = 4;
          ctx.strokeRect(
            b.x * vp.width - pad,
            b.y * vp.height - pad,
            b.w * vp.width + pad * 2,
            b.h * vp.height + pad * 2,
          );
        }
        await doc.destroy();
        if (!cancelled) setState("ready");
      } catch {
        if (!cancelled) setState("error");
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [takeoffId, fileSha, page, boxes]);

  return (
    <div
      className={cn(
        "relative overflow-auto rounded-md border bg-muted",
        className,
      )}
    >
      {state === "loading" && (
        <div className="flex h-40 items-center justify-center gap-2 text-sm text-muted-foreground">
          <IconLoader2 className="size-4 animate-spin" /> Rendering page…
        </div>
      )}
      {state === "error" && (
        <div className="flex h-40 items-center justify-center text-sm text-muted-foreground">
          Could not render this page.
        </div>
      )}
      <canvas
        ref={canvas}
        className={cn("w-full", state !== "ready" && "hidden")}
      />
    </div>
  );
}
