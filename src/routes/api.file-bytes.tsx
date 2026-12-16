/**
 * src/routes/api.file-bytes.tsx
 *
 * Streams an uploaded document's real bytes by **storage key**, on this app's
 * own origin:
 *
 *   GET /api/file-bytes?key=uploads/drafts/…            → inline (preview)
 *   GET /api/file-bytes?key=uploads/drafts/…&download=1 → attachment
 *
 * The sibling route `api.files.$id.tsx` does the same thing addressed by
 * `files.id`, and its header explains at length why the bytes go through this
 * app rather than a presigned S3 URL (embedded-frame PDF rendering, wrong
 * Content-Type on older objects, and `download` being ignored cross-origin).
 * All of that applies here identically.
 *
 * This route exists because a document attached to an unfinished intake form
 * has **no `files` row** — it lives inside a draft's JSON payload — so there is
 * no id to address it by, and until now it was the one document you couldn't
 * preview.
 *
 * Auth: the app auth cookie, same as the id route. On top of that the key
 * itself is validated (`@/server/uploadKeys`), because unlike an id it is
 * caller-supplied: without that check this would be an unauthenticated read of
 * any object in the bucket.
 */

import { createFileRoute } from "@tanstack/react-router";
import { getCookie } from "@tanstack/react-start/server";
import { APP_AUTH_COOKIE_NAME } from "@/server/authCookie";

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

export const Route = createFileRoute("/api/file-bytes")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        if (!getCookie(APP_AUTH_COOKIE_NAME)) {
          return new Response("Unauthorized", { status: 401 });
        }

        const url = new URL(request.url);
        const key = url.searchParams.get("key") ?? "";

        const { checkUploadKey } = await import("@/server/uploadKeys");
        const check = await checkUploadKey(key);
        if (!check.ok) {
          // 404 rather than 403: whether a given key exists is not something
          // to confirm to a caller who isn't allowed to read it.
          return new Response(check.reason, { status: 404 });
        }

        try {
          const { downloadFile } = await import("@/server/s3/client");
          const raw = await downloadFile(key);
          if (!raw) {
            return new Response("File content is missing in storage", {
              status: 404,
            });
          }
          const { mimeTypeForFilename } = await import("@/lib/fileTypes");
          const download = url.searchParams.get("download") === "1";
          return new Response(new Uint8Array(raw), {
            status: 200,
            headers: {
              "Content-Type": mimeTypeForFilename(check.filename),
              "Content-Length": String(raw.byteLength),
              "Content-Disposition": contentDisposition(
                check.filename,
                download,
              ),
              // Private: these are customer documents behind an auth cookie.
              "Cache-Control": "private, max-age=60",
              "X-Content-Type-Options": "nosniff",
            },
          });
        } catch (err) {
          console.error("[api/file-bytes] failed to stream", key, err);
          return new Response("Could not read the file from storage", {
            status: 502,
          });
        }
      },
    },
  },
});
