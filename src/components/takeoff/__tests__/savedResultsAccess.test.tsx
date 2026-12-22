/**
 * Fix 1 — saved takeoff results stay accessible through the real
 * getter → hook → workbook area path when pricing, calculation or the
 * workbook build fails, and recover on "Retry calculation" without any
 * re-reading, AI call or .xlsx write.
 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { PageRecord, ScheduleRow } from "@/lib/takeoff/lighting/types";

const holder = vi.hoisted(() => ({
  db: null as unknown,
  vendorFails: false,
  bookFails: false,
  summaryFails: false,
  workbookFails: false,
  pricingFails: false,
  getterFails: false,
  xlsxWrites: 0,
  pdfReads: 0,
  aiCalls: 0,
}));

vi.mock("@/lib/db", () => ({ getDb: async () => holder.db }));
vi.mock("@/server/viewer", () => ({
  requireViewer: async () => ({
    authenticated: true,
    name: "QA",
    email: "q@x",
  }),
  actorKeyOf: () => "qa",
}));
vi.mock("@/server/jobs/fence", () => ({ fenced: (db: unknown) => db }));
vi.mock("drizzle-orm", async (importOriginal) => {
  const actual = await importOriginal<typeof import("drizzle-orm")>();
  const stubs = await import("@/services/db/__tests__/fakeSql");
  return { ...actual, ...stubs };
});
vi.mock("@/server/vendor/store", async (orig) => {
  const actual = await orig<typeof import("@/server/vendor/store")>();
  return {
    ...actual,
    loadVendorInput: async (id: number) => {
      if (holder.vendorFails)
        throw new Error("vendor_packages: connection reset");
      return actual.loadVendorInput(id);
    },
  };
});
vi.mock("@/server/costBook/store", async (orig) => {
  const actual = await orig<typeof import("@/server/costBook/store")>();
  return {
    ...actual,
    projectCostBook: async (id: number) => {
      if (holder.bookFails) throw new Error("Price Book unavailable");
      return actual.projectCostBook(id);
    },
  };
});
vi.mock("@/lib/takeoff/bid/verify", async (orig) => {
  const actual = await orig<typeof import("@/lib/takeoff/bid/verify")>();
  return {
    ...actual,
    lineChecks: (...a: Parameters<typeof actual.lineChecks>) => {
      if (holder.pricingFails) throw new Error("pricing service down");
      return actual.lineChecks(...a);
    },
  };
});
vi.mock("@/lib/takeoff/xlsxWriter", async (orig) => {
  const actual = await orig<typeof import("@/lib/takeoff/xlsxWriter")>();
  return {
    ...actual,
    writeXlsx: (...a: Parameters<typeof actual.writeXlsx>) => {
      holder.xlsxWrites++;
      return actual.writeXlsx(...a);
    },
  };
});
vi.mock("pdfjs-dist/legacy/build/pdf.mjs", () => ({
  OPS: {},
  getDocument: () => {
    holder.pdfReads++;
    throw new Error("no PDF parsing expected");
  },
}));
vi.mock("@/server/takeoff/ai", async (orig) => {
  const actual = await orig<typeof import("@/server/takeoff/ai")>();
  return {
    ...actual,
    callStage: async () => {
      holder.aiCalls++;
      throw new Error("no AI call expected");
    },
  };
});
vi.mock("@/lib/takeoff/est/workbook", async (orig) => {
  const actual = await orig<typeof import("@/lib/takeoff/est/workbook")>();
  return {
    ...actual,
    summarizeEstimate: (...a: Parameters<typeof actual.summarizeEstimate>) => {
      if (holder.summaryFails)
        throw new Error("Workbook recalculation failed: Recap!E12 #REF");
      return actual.summarizeEstimate(...a);
    },
  };
});
vi.mock("@/lib/takeoff/est/bidWorkbook", async (orig) => {
  const actual = await orig<typeof import("@/lib/takeoff/est/bidWorkbook")>();
  return {
    ...actual,
    buildBidWorkbook: (...a: Parameters<typeof actual.buildBidWorkbook>) => {
      if (holder.workbookFails) throw new Error("bid workbook layout error");
      return actual.buildBidWorkbook(...a);
    },
  };
});
vi.mock("@/services/db/takeoffWorkbookService", async (orig) => {
  const actual =
    await orig<typeof import("@/services/db/takeoffWorkbookService")>();
  return {
    ...actual,
    getTakeoffWorkbook: (
      a: Parameters<typeof actual.getTakeoffWorkbook>[0],
    ) => {
      if (holder.getterFails) throw new Error("network: 502 Bad Gateway");
      return actual.getTakeoffWorkbook(a);
    },
  };
});

const { FakeDb } = await import("@/services/db/__tests__/fakeDb");
const schema = await import("@/server/db/schema");
const svc = await import("@/services/db/lightingTakeoffService");
const wbSvc = await import("@/services/db/takeoffWorkbookService");
const est = await import("@/server/estimating");
const { defaultTakeoffSettings } = await import(
  "@/lib/takeoff/est/settingsContract"
);
const { buildLightingResult } = await import("@/lib/takeoff/lighting/build");
const { buildBid } = await import("@/lib/takeoff/bid/build");
const { useTakeoffWorkbook, WorkbookBody, WorkbookStageBanner } = await import(
  "@/components/takeoff/workbook-area"
);

const row = (tag: string): ScheduleRow => ({
  tag,
  description: "LED TROFFER",
  manufacturer: "ACME",
  model: "M-1",
  mounting: null,
  voltage: null,
  wattage: null,
  notes: null,
  statedQty: null,
  box: null,
});
const rec = (
  page: number,
  sheet: string,
  kind: PageRecord["kind"],
  tokens: [string, number, number][],
  schedule: ScheduleRow[] | null = null,
): PageRecord => ({
  fileSha: "a",
  fileName: "a.pdf",
  fileKind: "drawings",
  addendumNo: null,
  page,
  hasText: true,
  sheet,
  building: null,
  titleBlock: null,
  title:
    kind === "fixture_schedule" ? "LIGHTING FIXTURE SCHEDULE" : "LIGHTING PLAN",
  kind,
  indexSource: "text",
  tokens: tokens.map(([str, x, y]) => ({
    str,
    box: { x, y, w: 0.01, h: 0.01 },
  })),
  excludedRegions: [],
  markers: [],
  schedule,
  abbreviations: {},
  facts: {},
  panelMentions: [],
  vision: null,
  visionError: null,
});

// Six F1 marks on the plan → saved quantity 6.
const pages = [
  rec(1, "E002", "fixture_schedule", [], [row("F1")]),
  rec(
    2,
    "E101",
    "lighting_plan",
    [0.1, 0.2, 0.3, 0.4, 0.5, 0.6].map(
      (x) => ["F1", x, x] as [string, number, number],
    ),
  ),
];

let db: InstanceType<typeof FakeDb>;
function setup(opts: { status?: string; withResult?: boolean } = {}) {
  Object.assign(holder, {
    vendorFails: false,
    bookFails: false,
    summaryFails: false,
    workbookFails: false,
    pricingFails: false,
    getterFails: false,
    xlsxWrites: 0,
    pdfReads: 0,
    aiCalls: 0,
  });
  est.__clearSummaryCacheForTests();
  wbSvc.__clearLastGoodForTests();
  db = new FakeDb({
    projects: schema.projects,
    lightingTakeoffs: schema.lightingTakeoffs,
    lightingTakeoffPages: schema.lightingTakeoffPages,
    projectCostBooks: schema.projectCostBooks,
    vendorPackages: schema.vendorPackages,
    takeoffLineEdits: schema.takeoffLineEdits,
    projectSystemScopes: schema.projectSystemScopes,
  });
  holder.db = db;
  db.seed(schema.projects, [{ id: 1, name: "P" }]);
  const result = buildLightingResult({ files: [], pages, projectName: null });
  result.bid = buildBid({ files: [], pages, lighting: result });
  db.seed(schema.lightingTakeoffs, [
    {
      id: 10,
      projectId: 1,
      status: opts.status ?? "ready",
      files: "[]",
      settings: JSON.stringify(defaultTakeoffSettings()),
      decisions: "[]",
      useVision: false,
      result: opts.withResult === false ? null : JSON.stringify(result),
      intakeLog: "[]",
      error: opts.status === "stopped" ? "Stopped by user" : null,
      createdBy: null,
      aiCalls: 0,
      aiCallLimit: 30,
      aiDeadlineMs: 300000,
      aiStartedAt: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    },
  ]);
  db.seed(
    schema.lightingTakeoffPages,
    pages.map((p, i) => ({
      id: i + 1,
      takeoffId: 10,
      fileSha: p.fileSha,
      page: p.page,
      record: JSON.stringify(p),
    })),
  );
}
beforeEach(() => setup());

const getWb = () =>
  wbSvc.getTakeoffWorkbook({ data: { projectId: 1, takeoffId: 10 } });
const f1Qty = (v: Awaited<ReturnType<typeof getWb>>) =>
  v?.savedLines.find((l) => /F1/.test(l.description) || /F1/.test(l.id))?.qty;

function Harness({ stamp }: { stamp: string }) {
  const { q, retry, retrying } = useTakeoffWorkbook(1, 10, stamp);
  return (
    <div>
      <span data-testid="status">{q.data?.status ?? ""}</span>
      <WorkbookStageBanner
        data={q.data}
        refreshError={q.error}
        busy={retrying || q.isFetching}
        onRetry={retry}
      />
      <WorkbookBody
        loading={q.isLoading}
        data={q.data}
        error={q.error}
        busy={retrying}
        onRetry={retry}
      >
        {(wb) => (
          <p data-testid="workbook">
            Workbook {wb.sheets.length} sheets · total{" "}
            {wb.bidTotal === null ? "blank" : "final"}
          </p>
        )}
      </WorkbookBody>
    </div>
  );
}
const mount = (stamp = "s1") => {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const ui = render(
    <QueryClientProvider client={client}>
      <Harness stamp={stamp} />
    </QueryClientProvider>,
  );
  return { client, ui };
};

describe("server: saved data independent of pricing / calculation", () => {
  it("baseline: workbook complete-path returns saved quantity 6", async () => {
    const v = await getWb();
    expect(v?.workbook).not.toBeNull();
    expect(f1Qty(v)).toBe(6);
    expect(v?.stageErrors).toEqual([]);
  });

  it("1. summaryFor throws: quantity 6 kept, typed calculation error", async () => {
    holder.summaryFails = true;
    const v = await getWb();
    expect(v?.state).toBe("calculation_failed");
    expect(v?.workbook).toBeNull();
    expect(f1Qty(v)).toBe(6);
    expect(v?.stageErrors[0]).toMatchObject({ stage: "calculation" });
    expect(v?.stageErrors[0].message).toMatch(/#REF/);
    // The takeoff view getter stays open too.
    const view = await svc.getLightingTakeoff({
      data: { projectId: 1, takeoffId: 10 },
    });
    expect(view.estimateError?.kind).toBe("workbook");
  });

  it("2. buildBidWorkbook throws: last-good workbook (stale) is returned", async () => {
    const good = await getWb();
    expect(good?.workbook).not.toBeNull();
    holder.workbookFails = true;
    const v = await getWb();
    expect(v?.workbook).not.toBeNull();
    expect(v?.stale?.builtAt).toBeTruthy();
    expect(v?.stageErrors[0].message).toMatch(/layout error/);
    expect(f1Qty(v)).toBe(6);
  });

  it.each([
    ["Price Book", "bookFails"],
    ["Vendor quotes", "vendorFails"],
  ] as const)("3. %s fails: quantities kept, not complete, no final total", async (label, key) => {
    holder[key] = true;
    const v = await getWb();
    expect(f1Qty(v)).toBe(6);
    expect(v?.state).toBe("pricing_failed");
    expect(v?.status).not.toBe("Complete");
    expect(v?.workbook?.complete).toBe(false);
    expect(v?.workbook?.bidTotal).toBeNull();
    expect(v?.stageErrors[0].message).toContain(label);
    const view = await svc.getLightingTakeoff({
      data: { projectId: 1, takeoffId: 10 },
    });
    expect(view.estimate?.complete).toBe(false);
    expect(view.estimate?.baseBid ?? null).toBeNull();
  });

  it("3b. line-edit loading fails (table missing): data survives, not complete", async () => {
    db = new FakeDb({
      projects: schema.projects,
      lightingTakeoffs: schema.lightingTakeoffs,
      lightingTakeoffPages: schema.lightingTakeoffPages,
      projectCostBooks: schema.projectCostBooks,
      vendorPackages: schema.vendorPackages,
    });
    const old = holder.db as InstanceType<typeof FakeDb>;
    db.seed(schema.projects, [{ id: 1, name: "P" }]);
    const [run] = await old.select().from(schema.lightingTakeoffs);
    db.seed(schema.lightingTakeoffs, [run]);
    holder.db = db;
    const v = await getWb();
    expect(f1Qty(v)).toBe(6);
    expect(v?.state).toBe("pricing_failed");
    expect(v?.workbook?.complete).toBe(false);
    expect(v?.stageErrors.map((e) => e.message).join()).toMatch(
      /Workbook edits/,
    );
  });

  it("strict export path still rejects when a source is unavailable", async () => {
    holder.bookFails = true;
    const run = (
      await (holder.db as InstanceType<typeof FakeDb>)
        .select()
        .from(schema.lightingTakeoffs)
    )[0];
    await expect(
      wbSvc.workbookForRun(
        run as unknown as Parameters<typeof wbSvc.workbookForRun>[0],
      ),
    ).rejects.toThrow(/Price Book/);
  });

  it("4. stopped run, saved pages, no result, pricing fails: unpriced draft opens", async () => {
    setup({ status: "stopped", withResult: false });
    holder.pricingFails = true;
    const view = await svc.getLightingTakeoff({
      data: { projectId: 1, takeoffId: 10 },
    });
    expect(view.result).not.toBeNull();
    expect(view.status).toBe("stopped");
    expect(view.result?.bid?.lines.every((l) => l.materialRate === null)).toBe(
      true,
    );
    expect(view.result?.bid?.openItems.join()).toMatch(/pricing service down/);
    holder.pricingFails = false;
    const v = await getWb();
    expect(f1Qty(v)).toBe(6);
    expect(v?.state).toBe("stopped");
    expect(v?.status).not.toBe("Complete");
    expect(holder.pdfReads + holder.aiCalls).toBe(0);
  });

  it("a draft never replaces a valid snapshot with an empty result", async () => {
    const { saveDraftSafely } = await import(
      "@/server/takeoff/lightingPackage"
    );
    await (holder.db as InstanceType<typeof FakeDb>).delete(
      schema.lightingTakeoffPages,
    );
    const before = (
      await (holder.db as InstanceType<typeof FakeDb>)
        .select()
        .from(schema.lightingTakeoffs)
    )[0].result;
    expect(await saveDraftSafely(10, "stopped")).toBe(true);
    const after = (
      await (holder.db as InstanceType<typeof FakeDb>)
        .select()
        .from(schema.lightingTakeoffs)
    )[0].result;
    expect(after).toBe(before);
  });
});

describe("screen: getter → hook → workbook area", () => {
  it("1. calculation failure shows the saved-quantity grid with 6 and the error", async () => {
    holder.summaryFails = true;
    mount();
    await screen.findByTestId("saved-quantity-grid");
    expect(screen.getByText("6 ea", { exact: false })).toBeTruthy();
    expect(screen.getByTestId("stage-errors").textContent).toMatch(
      /Calculation problem: .*#REF/,
    );
    expect(
      screen.getByRole("button", { name: "Retry calculation" }),
    ).toBeTruthy();
  });

  it("2. workbook build failure after a good open keeps the last-good workbook (stale)", async () => {
    const { client } = mount();
    await screen.findByTestId("workbook");
    holder.workbookFails = true;
    await client.invalidateQueries();
    await waitFor(() =>
      expect(screen.getByTestId("stage-errors").textContent).toMatch(
        /last good workbook/,
      ),
    );
    expect(screen.getByTestId("workbook")).toBeTruthy();
  });

  it("3. pricing source missing: workbook shown but total blank, status not Complete", async () => {
    holder.bookFails = true;
    mount();
    await screen.findByTestId("workbook");
    expect(screen.getByTestId("workbook").textContent).toMatch(/total blank/);
    expect(screen.getByTestId("status").textContent).not.toBe("Complete");
    expect(screen.getByTestId("stage-errors").textContent).toMatch(
      /Price Book/,
    );
  });

  it("5. background refetch failure keeps the workbook visible", async () => {
    const { client } = mount();
    await screen.findByTestId("workbook");
    holder.getterFails = true;
    await client.refetchQueries();
    await waitFor(() =>
      expect(screen.getByTestId("stage-errors").textContent).toMatch(
        /Refresh failed.*502/,
      ),
    );
    expect(screen.getByTestId("workbook")).toBeTruthy();
  });

  it("6. restore + Retry: workbook returns, edits/history kept, no re-read/AI/xlsx", async () => {
    const saved = await wbSvc.getTakeoffWorkbook({
      data: { projectId: 1, takeoffId: 10 },
    });
    const lineId = saved?.savedLines.find((l) => l.qty === 6)?.id as string;
    // A saved estimator edit (expression kept) — seeded as stored rows.
    db.seed(schema.takeoffLineEdits, [
      {
        id: 1,
        takeoffId: 10,
        lineId,
        field: "qty",
        expression: "6+1",
        value: "7",
        prevExpression: null,
        prevValue: "6",
        actor: "QA",
        createdAt: new Date(),
      },
    ]);
    holder.summaryFails = true;
    est.__clearSummaryCacheForTests();
    wbSvc.__clearLastGoodForTests();
    mount();
    await screen.findByTestId("saved-quantity-grid");
    expect(screen.getByText("Edited")).toBeTruthy();
    expect(screen.getByText("7 ea", { exact: false })).toBeTruthy();
    holder.summaryFails = false;
    fireEvent.click(screen.getByRole("button", { name: "Retry calculation" }));
    await screen.findByTestId("workbook");
    expect(screen.queryByTestId("saved-quantity-grid")).toBeNull();
    expect(screen.queryByTestId("stage-errors")).toBeNull();
    const hist = await wbSvc.takeoffLineHistory({
      data: { projectId: 1, takeoffId: 10, lineId },
    });
    expect(hist[0]).toMatchObject({ expression: "6+1", value: 7 });
    expect(holder.pdfReads).toBe(0);
    expect(holder.aiCalls).toBe(0);
    expect(holder.xlsxWrites).toBe(0);
  });
});
