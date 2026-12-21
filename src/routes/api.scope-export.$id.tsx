/**
 * Customer scope sheet (no prices) for one lighting/bid takeoff. Built from
 * the same prepared estimate lines as the priced workbook (or an issued
 * snapshot's frozen lines), whitelisted to scope fields only.
 */
import { createFileRoute } from "@tanstack/react-router";
import { getCookie } from "@tanstack/react-start/server";
import { APP_AUTH_COOKIE_NAME } from "@/server/authCookie";

export const Route = createFileRoute("/api/scope-export/$id")({
  server: {
    handlers: {
      GET: async ({ params, request }) => {
        if (!getCookie(APP_AUTH_COOKIE_NAME))
          return new Response("Unauthorized", { status: 401 });
        const id = Number(params.id);
        if (!Number.isInteger(id) || id <= 0)
          return new Response("Invalid id", { status: 400 });
        const { getDb } = await import("@/lib/db");
        const { lightingTakeoffs, projects, estimateSnapshots } = await import(
          "@/server/db/schema"
        );
        const { eq, and } = await import("drizzle-orm");
        const db = await getDb();
        const [run] = await db
          .select()
          .from(lightingTakeoffs)
          .where(eq(lightingTakeoffs.id, id));
        if (!run?.result)
          return new Response("This takeoff has no result yet", {
            status: 404,
          });
        const [project] = await db
          .select({ ref: projects.referenceCode })
          .from(projects)
          .where(eq(projects.id, run.projectId));
        type W = typeof import("@/lib/takeoff/est/workbook");
        let lines: Parameters<W["writeEstimateWorkbook"]>[0];
        let st: Parameters<W["writeEstimateWorkbook"]>[1];
        const snapId = Number(
          new URL(request.url).searchParams.get("snapshot"),
        );
        if (Number.isInteger(snapId) && snapId > 0) {
          const [snap] = await db
            .select()
            .from(estimateSnapshots)
            .where(
              and(
                eq(estimateSnapshots.id, snapId),
                eq(estimateSnapshots.takeoffId, id),
              ),
            );
          if (!snap) return new Response("Snapshot not found", { status: 404 });
          lines = JSON.parse(snap.lines);
          st = JSON.parse(snap.settings);
        } else {
          const prep = await (
            await import("@/server/estimating")
          ).preparedForRun(run);
          if (!prep)
            return new Response("No bid estimate for this takeoff", {
              status: 404,
            });
          lines = prep.lines;
          st = prep.st;
        }
        const { writeCustomerScopeWorkbook } = await import(
          "@/lib/takeoff/est/customerScope"
        );
        const bytes = writeCustomerScopeWorkbook(lines, st);
        const name = `${project?.ref ?? "project"} scope of work (takeoff ${id}).xlsx`;
        const ascii = name.replace(/[^\x20-\x7E]/g, "_").replace(/["\\]/g, "");
        return new Response(new Uint8Array(bytes), {
          status: 200,
          headers: {
            "Content-Type":
              "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
            "Content-Disposition": `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(name)}`,
            "Cache-Control": "private, no-store",
            "X-Content-Type-Options": "nosniff",
          },
        });
      },
    },
  },
});
