/**
 * Builds and streams the lighting-fixture estimate workbook for one lighting
 * takeoff. Built on request from the stored result and current settings, so
 * a settings change is reflected immediately. Same auth bar as other files.
 */
import { createFileRoute } from "@tanstack/react-router";
import { getCookie } from "@tanstack/react-start/server";
import { APP_AUTH_COOKIE_NAME } from "@/server/authCookie";

export const Route = createFileRoute("/api/lighting-export/$id")({
  server: {
    handlers: {
      GET: async ({ params, request }) => {
        if (!getCookie(APP_AUTH_COOKIE_NAME))
          return new Response("Unauthorized", { status: 401 });
        const id = Number(params.id);
        if (!Number.isInteger(id) || id <= 0)
          return new Response("Invalid id", { status: 400 });
        const { getDb } = await import("@/lib/db");
        const { lightingTakeoffs, projects } = await import(
          "@/server/db/schema"
        );
        const { eq } = await import("drizzle-orm");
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
          .select({ name: projects.name, ref: projects.referenceCode })
          .from(projects)
          .where(eq(projects.id, run.projectId));
        const { adaptSettings, toLightingSettings } = await import(
          "@/lib/takeoff/est/settingsContract"
        );
        const result = JSON.parse(run.result);
        // One settings contract for the screen and the export.
        const settings = toLightingSettings(
          adaptSettings(JSON.parse(run.settings || "{}")),
        );
        const files = JSON.parse(run.files);
        let bytes: Uint8Array;
        let name: string;
        const snapId = Number(
          new URL(request.url).searchParams.get("snapshot"),
        );
        if (result.bid) {
          // Five-sheet estimate from the one estimate pipeline (selected
          // pricing policy, adjustments, assemblies). An issued snapshot is
          // rebuilt from its frozen lines/settings, never from current rates.
          const { writeEstimateWorkbook, readinessOf } = await import(
            "@/lib/takeoff/est/workbook"
          );
          let lines: import("@/lib/takeoff/est/workbook").EstimateLine[];
          let st: import("@/lib/takeoff/est/workbook").EstimateSettings;
          let tag = "";
          if (Number.isInteger(snapId) && snapId > 0) {
            const { estimateSnapshots } = await import("@/server/db/schema");
            const { and } = await import("drizzle-orm");
            const [snap] = await db
              .select()
              .from(estimateSnapshots)
              .where(
                and(
                  eq(estimateSnapshots.id, snapId),
                  eq(estimateSnapshots.takeoffId, id),
                ),
              );
            if (!snap)
              return new Response("Snapshot not found", { status: 404 });
            lines = JSON.parse(snap.lines);
            st = JSON.parse(snap.settings);
            tag = ` issued snapshot ${snap.id}`;
          } else {
            // The current estimate: the SAME workbook model the screen
            // renders (Summary, trade sheets, supporting sheets).
            const { workbookForRun } = await import(
              "@/services/db/takeoffWorkbookService"
            );
            const built = await workbookForRun(run);
            if (!built) return new Response("No estimate", { status: 404 });
            const { writeBidWorkbook } = await import(
              "@/lib/takeoff/est/bidWorkbook"
            );
            const draft = !built.workbook.complete;
            const out = writeBidWorkbook(built.workbook);
            const fname = `${draft ? "DRAFT - " : ""}${project?.ref ?? "project"} estimate (takeoff ${id}).xlsx`;
            const asciiName = fname
              .replace(/[^\x20-\x7E]/g, "_")
              .replace(/["\\]/g, "");
            return new Response(new Uint8Array(out), {
              status: 200,
              headers: {
                "Content-Type":
                  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
                "Content-Disposition": `attachment; filename="${asciiName}"; filename*=UTF-8''${encodeURIComponent(fname)}`,
                "Cache-Control": "private, no-store",
                "X-Content-Type-Options": "nosniff",
              },
            });
          }
          bytes = writeEstimateWorkbook(lines, st).bytes;
          // A file with open readiness blockers is a draft: its complete
          // BASE BID PRICE is blank and the Readiness sheet lists why.
          const draft = readinessOf(lines, st).length > 0;
          name = `${draft ? "DRAFT - " : ""}${project?.ref ?? "project"} electrical estimate (takeoff ${id}${tag}).xlsx`;
        } else {
          const { buildLightingWorkbook } = await import(
            "@/lib/takeoff/lighting/workbook"
          );
          bytes = buildLightingWorkbook(result, settings, files);
          name = `${project?.ref ?? "project"} lighting estimate (takeoff ${id}).xlsx`;
        }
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
