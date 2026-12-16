/**
 * Streams a saved drawing-takeoff workbook from private storage through this
 * app (same auth bar as /api/files/:id — the app auth cookie). Exports are
 * never exposed as permanent public URLs.
 */
import { createFileRoute } from "@tanstack/react-router";
import { getCookie } from "@tanstack/react-start/server";
import { APP_AUTH_COOKIE_NAME } from "@/server/authCookie";

export const Route = createFileRoute("/api/takeoff-exports/$id")({
  server: {
    handlers: {
      GET: async ({ params }) => {
        if (!getCookie(APP_AUTH_COOKIE_NAME)) {
          return new Response("Unauthorized", { status: 401 });
        }
        const id = Number(params.id);
        if (!Number.isInteger(id) || id <= 0) {
          return new Response("Invalid export id", { status: 400 });
        }
        const { getDb } = await import("@/lib/db");
        const { takeoffExports } = await import("@/server/db/schema");
        const { eq } = await import("drizzle-orm");
        const db = await getDb();
        const [row] = await db
          .select()
          .from(takeoffExports)
          .where(eq(takeoffExports.id, id));
        if (!row) return new Response("Export not found", { status: 404 });
        if (!row.s3Key.startsWith("exports/")) {
          return new Response("This export was not stored", { status: 404 });
        }
        try {
          const { downloadFile } = await import("@/server/s3/client");
          const raw = await downloadFile(row.s3Key);
          if (!raw)
            return new Response("Export is missing in storage", {
              status: 404,
            });
          const ascii = row.filename
            .replace(/[^\x20-\x7E]/g, "_")
            .replace(/["\\]/g, "");
          return new Response(new Uint8Array(raw), {
            status: 200,
            headers: {
              "Content-Type":
                "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
              "Content-Disposition": `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(row.filename)}`,
              "Cache-Control": "private, no-store",
              "X-Content-Type-Options": "nosniff",
            },
          });
        } catch (err) {
          console.error("[api/takeoff-exports] failed", id, err);
          return new Response("Could not read the export from storage", {
            status: 502,
          });
        }
      },
    },
  },
});
