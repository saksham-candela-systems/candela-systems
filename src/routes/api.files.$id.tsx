/**
 * src/routes/api.files.$id.tsx
 *
 * Streams an uploaded file's real bytes from S3 through this app, on this app's
 * own origin:
 *
 *   GET /api/files/12            → inline (for previewing in an iframe/img)
 *   GET /api/files/12?download=1 → attachment, keeping the original filename
 *
 * Why not just hand the browser a presigned S3 URL (which is what the preview
 * used to do)?
 *
 *  1. **PDF/image preview inside the platform's embedded frame.** A presigned
 *     URL is a *cross-origin* document; the browser's PDF viewer is unavailable
 *     to a plugin-restricted embedded frame, so the preview rendered as an empty
 *     grey panel ("Couldn't load plugin") with no explanation. Same-origin bytes
 *     with a correct `Content-Type` render in a plain <iframe>.
 *  2. **Wrong or missing Content-Type on older objects.** Files uploaded before
 *     the content-type bug was fixed are stored as `application/octet-stream`, so
 *     a PDF would download instead of displaying no matter what the UI did. The
 *     type is set here from the filename, so it is always right.
 *  3. **Download filenames.** The `download` attribute is ignored on a
 *     cross-origin URL, so downloads were saved as the S3 key's basename
 *     (`1787…-0-Site Audit.csv`). `Content-Disposition` fixes that properly.
 *
 * Auth: requires the app auth cookie, the same bar as every protected route
 * (see `getAuthState`). Without it this would be an unauthenticated read of
 * every uploaded customer document.
 */

import { createFileRoute } from "@tanstack/react-router";
import { getCookie } from "@tanstack/react-start/server";
import { APP_AUTH_COOKIE_NAME } from "@/server/authCookie";

/** Same extension → MIME map the preview uses, kept in one place there. */
async function resolveMime(filename: string): Promise<string> {
  const { mimeTypeForFilename } = await import("@/lib/fileTypes");
  return mimeTypeForFilename(filename);
}

/**
 * RFC 5987 filename, so a name with spaces, quotes or non-ASCII characters
 * can't break the header (or be used to inject one).
 */
function contentDisposition(filename: string, download: boolean): string {
  const safeAscii = filename
    .replace(/[^\x20-\x7E]/g, "_")
    .replace(/["\\]/g, "");
  const encoded = encodeURIComponent(filename);
  return `${download ? "attachment" : "inline"}; filename="${safeAscii}"; filename*=UTF-8''${encoded}`;
}

export const Route = createFileRoute("/api/files/$id")({
  server: {
    handlers: {
      GET: async ({ request, params }) => {
        if (!getCookie(APP_AUTH_COOKIE_NAME)) {
          return new Response("Unauthorized", { status: 401 });
        }

        const id = Number(params.id);
        if (!Number.isInteger(id) || id <= 0) {
          return new Response("Invalid file id", { status: 400 });
        }

        const { getDb } = await import("@/lib/db");
        const { files } = await import("@/server/db/schema");
        const { eq } = await import("drizzle-orm");
        const db = await getDb();
        const [file] = await db.select().from(files).where(eq(files.id, id));

        if (!file) return new Response("File not found", { status: 404 });
        if (!file.s3Key) {
          // Metadata-only row (uploaded before storage was configured).
          return new Response("File content was never stored", { status: 404 });
        }

        try {
          const { downloadFile } = await import("@/server/s3/client");
          const raw = await downloadFile(file.s3Key);
          if (!raw) {
            return new Response("File content is missing in storage", {
              status: 404,
            });
          }
          const download =
            new URL(request.url).searchParams.get("download") === "1";
          // downloadFile() returns a Uint8Array; hand the bytes straight to the
          // Response so nothing re-encodes them.
          return new Response(new Uint8Array(raw), {
            status: 200,
            headers: {
              "Content-Type": await resolveMime(file.filename),
              "Content-Length": String(raw.byteLength),
              "Content-Disposition": contentDisposition(
                file.filename,
                download,
              ),
              // Private: these are customer documents behind an auth cookie.
              "Cache-Control": "private, max-age=60",
              "X-Content-Type-Options": "nosniff",
            },
          });
        } catch (err) {
          console.error("[api/files] failed to stream file", id, err);
          return new Response("Could not read the file from storage", {
            status: 502,
          });
        }
      },
    },
  },
});
