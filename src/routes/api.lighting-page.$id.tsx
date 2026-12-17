/**
 * One page of a lighting-takeoff drawing as a small PDF, for the evidence
 * thumbnail: GET /api/lighting-page/12?sha=<file sha256>&page=34
 */
import { createFileRoute } from "@tanstack/react-router";
import { getCookie } from "@tanstack/react-start/server";
import { APP_AUTH_COOKIE_NAME } from "@/server/authCookie";

export const Route = createFileRoute("/api/lighting-page/$id")({
  server: {
    handlers: {
      GET: async ({ params, request }) => {
        if (!getCookie(APP_AUTH_COOKIE_NAME))
          return new Response("Unauthorized", { status: 401 });
        const id = Number(params.id);
        const url = new URL(request.url);
        const sha = url.searchParams.get("sha") ?? "";
        const page = Number(url.searchParams.get("page"));
        if (
          !Number.isInteger(id) ||
          !/^[a-f0-9]{64}$/.test(sha) ||
          !Number.isInteger(page) ||
          page < 1
        )
          return new Response("Bad request", { status: 400 });
        const { getDb } = await import("@/lib/db");
        const { lightingTakeoffs } = await import("@/server/db/schema");
        const { eq } = await import("drizzle-orm");
        const db = await getDb();
        const [run] = await db
          .select({
            files: lightingTakeoffs.files,
            projectId: lightingTakeoffs.projectId,
          })
          .from(lightingTakeoffs)
          .where(eq(lightingTakeoffs.id, id));
        // Evidence is project content: a caller naming a project must name
        // the takeoff's own project.
        const project = url.searchParams.get("project");
        if (run && project !== null && Number(project) !== run.projectId)
          return new Response("Forbidden", { status: 403 });
        const file = run
          ? (
              JSON.parse(
                run.files,
              ) as import("@/lib/takeoff/lighting/types").PackageFile[]
            ).find((f) => f.sha256 === sha)
          : undefined;
        if (!file || (file.pageCount !== null && page > file.pageCount))
          return new Response("Not found", { status: 404 });
        try {
          const { packageFileBytes, singlePagePdf } = await import(
            "@/server/takeoff/lightingPackage"
          );
          const one = await singlePagePdf(await packageFileBytes(file), page);
          return new Response(new Uint8Array(one), {
            status: 200,
            headers: {
              "Content-Type": "application/pdf",
              "Cache-Control": "private, max-age=3600",
              "X-Content-Type-Options": "nosniff",
            },
          });
        } catch (err) {
          console.error("[api/lighting-page] failed", id, err);
          return new Response("Could not read the page", { status: 502 });
        }
      },
    },
  },
});
