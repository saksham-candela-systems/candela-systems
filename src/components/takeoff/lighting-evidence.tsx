/**
 * Evidence thumbnail: renders one drawing page in the browser and outlines
 * the tags that were counted for a row.
 */
import { IconLoader2 } from "@tabler/icons-react";
import { useEffect, useRef, useState } from "react";
import type { Box } from "@/lib/takeoff/lighting/types";
import { cn } from "@/lib/utils";

type Rect = { x: number; y: number; w: number; h: number };

export function PageEvidence({
  takeoffId,
  fileSha,
  page,
  boxes,
  className,
  rect,
  onRect,
  drawLabel,
}: {
  takeoffId: number;
  fileSha: string;
  page: number;
  boxes: Box[];
  className?: string;
  /** Optional drawn rectangle (normalised physical-page coordinates). */
  rect?: Rect | null;
  /** When set, dragging on the page draws a rectangle. */
  onRect?: (r: Rect) => void;
  drawLabel?: string;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [state, setState] = useState<"loading" | "ready" | "error">("loading");
  const [drag, setDrag] = useState<{ x0: number; y0: number; r: Rect } | null>(
    null,
  );
  const shown = drag?.r ?? rect ?? null;
  const pt = (e: React.PointerEvent<HTMLDivElement>) => {
    const b = e.currentTarget.getBoundingClientRect();
    const cl = (v: number) => Math.min(1, Math.max(0, v));
    return {
      x: cl((e.clientX - b.left) / b.width),
      y: cl((e.clientY - b.top) / b.height),
    };
  };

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
      <div className={cn("relative", state !== "ready" && "hidden")}>
        <canvas ref={canvas} className="w-full" />
        {onRect && (
          <div
            role="application"
            aria-label={drawLabel ?? "Drag to draw a rectangle on the page"}
            className="absolute inset-0 cursor-crosshair touch-none"
            onPointerDown={(e) => {
              e.currentTarget.setPointerCapture(e.pointerId);
              const p = pt(e);
              setDrag({ x0: p.x, y0: p.y, r: { x: p.x, y: p.y, w: 0, h: 0 } });
            }}
            onPointerMove={(e) => {
              if (!drag) return;
              const p = pt(e);
              setDrag({
                ...drag,
                r: {
                  x: Math.min(drag.x0, p.x),
                  y: Math.min(drag.y0, p.y),
                  w: Math.abs(p.x - drag.x0),
                  h: Math.abs(p.y - drag.y0),
                },
              });
            }}
            onPointerUp={() => {
              if (drag && drag.r.w > 0.002 && drag.r.h > 0.002) onRect(drag.r);
              setDrag(null);
            }}
          />
        )}
        {shown && (
          <div
            className="pointer-events-none absolute border-2 border-sky-600 bg-sky-500/15"
            style={{
              left: `${shown.x * 100}%`,
              top: `${shown.y * 100}%`,
              width: `${shown.w * 100}%`,
              height: `${shown.h * 100}%`,
            }}
          />
        )}
      </div>
    </div>
  );
}
