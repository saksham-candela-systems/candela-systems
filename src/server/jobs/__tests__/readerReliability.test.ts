// @vitest-environment node
/**
 * Reliability of the drawing reader through the REAL worker handlers and
 * lighting state machine (FakeDb, synthetic vector PDF, injected reader):
 * per-task saves, the persisted AI budget across retry layers, relevance
 * triage on a large mixed-discipline set, scanned / cover-first intake and
 * no-progress detection.
 */
import { createHash } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as schema from "@/server/db/schema";
import { FakeDb } from "@/services/db/__tests__/fakeDb";
import {
  makePdf,
  planPage,
  schedulePage,
  titleBlock,
} from "@/lib/takeoff/lighting/__tests__/fixtures";
import { LeaseLostError, type JobRow, type JobStore } from "../core";

const holder = vi.hoisted(() => ({
  db: null as unknown,
  bytes: new Uint8Array() as Uint8Array,
  reader: vi.fn(),
  downloads: 0,
  fp: "h",
  beforeClaim: null as null | (() => void),
  store: null as null | { rows: { leaseOwner: string | null }[] },
  ocr: null as null | {
    available: boolean;
    read: (o: {
      page: number;
    }) => Promise<{ text: string } | { error: string } | null>;
    calls: number;
  },
}));
vi.mock("@/server/takeoff/titleBlockOcr", async (orig) => {
  const actual = await orig<typeof import("@/server/takeoff/titleBlockOcr")>();
  return {
    ...actual,
    titleOcrAvailable: async () =>
      holder.ocr ? holder.ocr.available : actual.titleOcrAvailable(),
    ocrTitleBlock: async (o: Parameters<typeof actual.ocrTitleBlock>[0]) => {
      if (!holder.ocr) return actual.ocrTitleBlock(o);
      holder.ocr.calls++;
      return holder.ocr.read(o);
    },
  };
});
vi.mock("@tanstack/react-start/server-only", () => ({}));
vi.mock("@/lib/db", () => ({ getDb: async () => holder.db }));
vi.mock("/base/src/lib/db.ts", () => ({ getDb: async () => holder.db }));
vi.mock("@/server/s3/client", () => ({
  downloadFile: async () => {
    holder.downloads++;
    return holder.bytes;
  },
}));
vi.mock("@/server/takeoff/ai", () => ({
  aiKeyPresent: () => true,
  callStage: holder.reader,
  checkTakeoffAi: vi.fn(),
  invalidateAiCheck: vi.fn(),
  promptFingerprint: async () => ({ model: "m", hash: holder.fp }),
}));
vi.mock("drizzle-orm", async (importOriginal) => {
  const actual = await importOriginal<typeof import("drizzle-orm")>();
  const stubs = await import("@/services/db/__tests__/fakeSql");
  return { ...actual, ...stubs, sql: stubs.excludedSql };
});

await import("@/server/takeoff/ai");
const pkg = await import("@/server/takeoff/lightingPackage");
const { jobHandlers } = await import("../worker");
const { drain } = await import("../core");
const { TASK_BUDGET } = await import("@/server/takeoff/readerRuntime");

type Row = JobRow & { nextRunAt: number; lastError: string | null };
function store(clock: { now: number }): JobStore & { rows: Row[] } {
  const rows: Row[] = [
    {
      id: 1,
      kind: "lighting",
      targetId: 1,
      projectId: 1,
      status: "queued",
      leaseOwner: null,
      stepsDone: 0,
      attempts: 0,
      nextRunAt: 0,
      lastError: null,
    },
  ];
  const r0 = () => rows[0];
  return {
    rows,
    async claim(owner) {
      const r = r0();
      if (!(r.status === "queued" || r.status === "running") || r.leaseOwner)
        return null;
      // Time jumps to the next scheduled run (Retry-After / backoff), so the
      // test exercises waiting tasks without sleeping.
      if (r.nextRunAt > clock.now) clock.now = r.nextRunAt;
      holder.beforeClaim?.();
      vi.setSystemTime(clock.now);
      Object.assign(r, { status: "running", leaseOwner: owner });
      return { ...r };
    },
    async heartbeat(_id, owner) {
      return r0().leaseOwner === owner;
    },
    async guard(_id, owner, w) {
      if (r0().leaseOwner !== owner) throw new LeaseLostError();
      return await w;
    },
    async completeStep(_id, owner, r) {
      if (r0().leaseOwner !== owner) return false;
      Object.assign(r0(), {
        status: r.partial ? "partial" : r.done ? "done" : "running",
        leaseOwner: null,
        attempts: 0,
        stepsDone: r0().stepsDone + 1,
        nextRunAt: r.delayUntil ? r.delayUntil.getTime() : clock.now,
      });
      return true;
    },
    async fail(_id, owner, e) {
      if (r0().leaseOwner !== owner) return;
      Object.assign(r0(), {
        status: e.retryAt
          ? "queued"
          : e.kind === "configuration"
            ? "blocked"
            : "failed",
        attempts: r0().attempts + (e.kind === "transient" ? 1 : 0),
        lastError: e.message,
        leaseOwner: null,
        nextRunAt: e.retryAt ? e.retryAt.getTime() : clock.now,
      });
    },
  };
}

let db: FakeDb;
async function seed(pages: Parameters<typeof makePdf>[0], useVision = true) {
  holder.bytes = await makePdf(pages);
  const sha = createHash("sha256").update(holder.bytes).digest("hex");
  db = new FakeDb({
    projects: schema.projects,
    lightingTakeoffs: schema.lightingTakeoffs,
    lightingTakeoffPages: schema.lightingTakeoffPages,
    catalogueLabor: schema.catalogueLabor,
    projectCostBooks: schema.projectCostBooks,
    projectSystemScopes: schema.projectSystemScopes,
  });
  holder.db = db;
  db.seed(schema.projects, [{ id: 1, name: "Reliability project" }]);
  db.seed(schema.lightingTakeoffs, [
    {
      id: 1,
      projectId: 1,
      status: "extracting",
      useVision,
      settings: "{}",
      decisions: "[]",
      intakeLog: "[]",
      result: null,
      error: null,
      progress: null,
      files: JSON.stringify([
        {
          path: "001.pdf",
          name: "001.pdf",
          sha256: sha,
          size: holder.bytes.length,
          kind: null,
          reason: null,
          addendumNo: null,
          pageCount: null,
          pagesDone: 0,
          storageKey: `k/${sha}`,
          chunks: 1,
          duplicates: [],
        },
      ]),
    },
  ]);
}

const takeoff = () =>
  db.all(schema.lightingTakeoffs)[0] as Record<string, unknown>;
const pages = () =>
  db
    .all(schema.lightingTakeoffPages)
    .map((r) =>
      JSON.parse(String((r as { record: string }).record)),
    ) as import("@/lib/takeoff/lighting/types").PageRecord[];
const pageOf = (sheet: string) => pages().find((p) => p.sheet === sheet);
const callsFor = (sheet: string) =>
  holder.reader.mock.calls.filter((c) =>
    new RegExp(`-devices-${sheet}$`).test((c[0] as { refId: string }).refId),
  ).length;

const ok = { devices: [], unreadRegions: [], complete: true };
/** A valid reply for every non-device stage. */
function other(refId: string) {
  if (/-schedule-|-legend-/.test(refId))
    return { data: { symbols: [] }, attempts: 1 };
  if (/-index-/.test(refId)) return { data: { pages: [] }, attempts: 1 };
  return {
    data: { counts: [], feeders: [], unreadRegions: [], complete: true },
    attempts: 1,
  };
}
const devicePlan = (sheet: string, title = "POWER PLAN") =>
  planPage(sheet, title, [], [{ t: "RECEPTACLE NOTES", x: 0.6, y: 0.1 }]);

function transient(message: string, attempts: number, retryAfterSec = 0) {
  return Object.assign(new Error(message), {
    info: { scope: "transient", retryable: true, attempts, retryAfterSec },
  });
}

async function run(clock = { now: Date.now() }) {
  const s = store(clock);
  holder.store = s;
  await drain({
    store: s,
    owner: "w",
    handlers: await jobHandlers(),
    concurrency: 1,
    maxSteps: 400,
  });
  return s;
}

beforeEach(() => {
  holder.reader.mockReset();
  holder.downloads = 0;
  holder.fp = "h";
  holder.ocr = null;
  holder.beforeClaim = null;
  vi.useFakeTimers({ toFake: ["Date"] });
});
afterEach(() => vi.useRealTimers());

describe("per-task saves and the persisted AI budget", () => {
  it("one failed page preserves its successful siblings; only the failed task is retried", async () => {
    await seed([
      schedulePage("E001", [["F1", "2X4 LED TROFFER", "LITHONIA"]]),
      devicePlan("E101"),
      devicePlan("E102"),
      devicePlan("E103"),
    ]);
    let e102 = 0;
    holder.reader.mockImplementation(async (a: { refId: string }) => {
      if (/-devices-E102$/.test(a.refId) && ++e102 === 1)
        throw transient("Request timed out", 2, 30);
      if (/-devices-/.test(a.refId)) return { data: ok, attempts: 1 };
      return other(a.refId);
    });
    const s = await run();
    // Successful siblings were saved by the first batch and never re-read.
    expect(callsFor("E101")).toBe(1);
    expect(callsFor("E103")).toBe(1);
    // The failed task waited for Retry-After and was retried once.
    expect(callsFor("E102")).toBe(2);
    expect(pageOf("E102")?.aiTasks?.devices).toMatchObject({
      status: "done",
      calls: 3,
      failures: 1,
    });
    expect(takeoff().status).toBe("ready");
    expect(s.rows[0].status).toMatch(/done|partial/);
  });

  it("repeated timeouts are bounded by ONE budget across stage and job retries, then end with an actionable error", async () => {
    await seed([
      schedulePage("E001", [["F1", "2X4 LED TROFFER", "LITHONIA"]]),
      devicePlan("E101"),
      devicePlan("E102"),
    ]);
    holder.reader.mockImplementation(async (a: { refId: string }) => {
      // Each stage call reports the 4 provider calls it consumed.
      if (/-devices-E102$/.test(a.refId))
        throw transient("Request timed out after 180s", 4);
      if (/-devices-/.test(a.refId)) return { data: ok, attempts: 1 };
      return other(a.refId);
    });
    const s = await run();
    const st = pageOf("E102")?.aiTasks?.devices;
    // 4 + 4 calls > budget of 6: two stage calls, never 5 × 4 = 20.
    expect(callsFor("E102")).toBe(2);
    expect(st?.status).toBe("failed");
    expect(st?.calls).toBeLessThanOrEqual(TASK_BUDGET.maxCalls + 3);
    expect(pageOf("E102")?.deviceVisionError).toMatch(
      /Stopped after 8 AI call\(s\).*Retry failed reads/,
    );
    // The job never failed: the takeoff finishes as a partial draft with the
    // unread page visible (not deleted, not zero).
    expect(s.rows[0].attempts).toBe(0);
    expect(takeoff().status).toBe("ready");
    expect(s.rows[0].status).toBe("partial");
    // The sibling read once.
    expect(callsFor("E101")).toBe(1);
    // Explicit Retry gives a fresh budget to the failed task only.
    const n = await pkg.resetFailedVision(1);
    expect(n).toBeGreaterThan(0);
    expect(pageOf("E102")?.aiTasks?.devices).toBeUndefined();
    expect(pageOf("E101")?.aiTasks?.devices?.status).toBe("done");
  });

  it("the source PDF is downloaded once per process run, not per target/legend", async () => {
    await seed([
      schedulePage("E001", [["F1", "2X4 LED TROFFER", "LITHONIA"]]),
      devicePlan("E101"),
      devicePlan("E102"),
      devicePlan("E103"),
      devicePlan("E104"),
    ]);
    holder.reader.mockImplementation(async (a: { refId: string }) =>
      /-devices-/.test(a.refId) ? { data: ok, attempts: 1 } : other(a.refId),
    );
    await run();
    expect(holder.downloads).toBeLessThanOrEqual(1);
    const prog = JSON.parse(String(takeoff().progress ?? "null"));
    // Progress is only kept while reading; the finished takeoff keeps the last snapshot.
    expect(prog === null || typeof prog.aiCalls === "number").toBe(true);
  });
});

describe("relevance triage on a large mixed-discipline folder", () => {
  it("30 architectural sheets are not all sent to the device reader; electrical scope on them is kept", async () => {
    const arch = Array.from({ length: 30 }, (_, i) => {
      const n = 101 + i;
      const title =
        i < 20
          ? "FLOOR PLAN - DOOR AND WALL TYPES"
          : i < 25
            ? "BUILDING ELEVATIONS"
            : i < 28
              ? "REFLECTED CEILING PLAN"
              : "FLOOR PLAN";
      const extra =
        i >= 28
          ? [{ t: "DUPLEX RECEPTACLE AT 18 IN AFF", x: 0.5, y: 0.5 }]
          : [];
      return { texts: [...titleBlock(`A${n}`, title), ...extra] };
    });
    await seed([
      schedulePage("E001", [["F1", "2X4 LED TROFFER", "LITHONIA"]]),
      ...arch,
      devicePlan("E101"),
      devicePlan("E102"),
    ]);
    holder.reader.mockImplementation(async (a: { refId: string }) =>
      /-devices-/.test(a.refId) ? { data: ok, attempts: 1 } : other(a.refId),
    );
    await run();
    const read = holder.reader.mock.calls
      .map((c) => (c[0] as { refId: string }).refId)
      .filter((r) => /-devices-/.test(r));
    // 2 electrical + 2 architectural sheets with receptacle callouts in the
    // plan area (genuine coordination). The 3 bare ceiling plans are a weak
    // hint: kept as visible review, not full-sheet AI reads — not 32.
    expect(read).toHaveLength(4);
    const tri = (s: string) => pageOf(s)?.deviceTriage;
    expect(tri("A101")?.disposition).toBe("exclude");
    expect(tri("A101")?.reason).toMatch(/names no selected system/);
    expect(tri("A126")?.disposition).toBe("review");
    expect(tri("A126")?.reason).toMatch(/ceiling plan/);
    expect(tri("A129")?.disposition).toBe("include");
    expect(tri("E101")?.disposition).toBe("include");
    const prog = JSON.parse(String(takeoff().progress));
    expect(prog.visual.excluded).toBe(25);
    expect(prog.visual.review).toBe(3);
    expect(prog.manifest.byReader.devices.review).toBe(3);
    const t = takeoff();
    const bid = JSON.parse(String(t.result)).bid;
    expect(bid.openItems.join(" ")).toMatch(
      /Device scope to review on 3 sheet/,
    );
  });
});

describe("intake: scanned and cover-first drawing sets", () => {
  it("a scanned generic 001.pdf is read as drawings (sheets identified by picture), not admin", async () => {
    // No text layer on any page.
    await seed([{ texts: [] }, { texts: [] }, { texts: [] }]);
    holder.reader.mockImplementation(async (a: { refId: string }) => {
      const m = /-index-(\d+)$/.exec(a.refId);
      if (m)
        return {
          data: {
            pages: [{ page: 1, sheetLabel: `E10${m[1]}`, title: "POWER PLAN" }],
          },
          attempts: 1,
        };
      return /-devices-/.test(a.refId)
        ? { data: ok, attempts: 1 }
        : other(a.refId);
    });
    await run();
    const f = JSON.parse(String(takeoff().files))[0];
    expect(f.kind).toBe("drawings");
    expect(f.reason).toMatch(/Scanned/);
    expect(f.disposition).toMatch(/All 3 pages read/);
    expect(pages().filter((p) => p.indexSource === "vision")).toHaveLength(3);
  });

  it("a combined set whose cover is an invitation to bid keeps every drawing page", async () => {
    await seed([
      {
        texts: [
          { t: "INVITATION TO BID", x: 0.3, y: 0.3, size: 20 },
          { t: "NFA NORTH AUDITORIUM RENOVATION", x: 0.3, y: 0.4 },
        ],
      },
      { texts: [{ t: "INSTRUCTIONS TO BIDDERS", x: 0.3, y: 0.3 }] },
      devicePlan("E101"),
      devicePlan("E102"),
      devicePlan("E103"),
      devicePlan("E104"),
    ]);
    holder.reader.mockImplementation(async (a: { refId: string }) =>
      /-devices-/.test(a.refId) ? { data: ok, attempts: 1 } : other(a.refId),
    );
    await run();
    const f = JSON.parse(String(takeoff().files))[0];
    expect(f.kind).toBe("drawings");
    expect(f.pagesDone).toBe(6);
    expect(pages().filter((p) => /^E10/.test(p.sheet ?? ""))).toHaveLength(4);
  });

  it("classification rules: scans, cover-first and large-format sets", async () => {
    const { classifyFile, classificationSample } = await import(
      "@/lib/takeoff/lighting/intake"
    );
    expect(
      classifyFile({ name: "001.pdf", firstPageText: "", scanned: true }).kind,
    ).toBe("drawings");
    expect(
      classifyFile({ name: "Bid Bond.pdf", firstPageText: "", scanned: true })
        .kind,
    ).toBe("admin");
    expect(
      classifyFile({
        name: "NFA Combined.pdf",
        firstPageText: "INVITATION TO BID",
        laterSheetPages: 4,
      }).kind,
    ).toBe("drawings");
    expect(
      classifyFile({
        name: "Advertisement.pdf",
        firstPageText: "ADVERTISEMENT FOR BIDS",
        laterSheetPages: 0,
      }).kind,
    ).toBe("admin");
    expect(classificationSample(96)).toEqual([1, 2, 18, 33, 49, 65, 80, 96]);
    expect(classificationSample(1)).toEqual([1]);
  });

  it("system files are filtered the same way loose and zipped", async () => {
    const { isJunkEntry, expandEntries } = await import(
      "@/lib/takeoff/lighting/intake"
    );
    expect(isJunkEntry(".DS_Store")).toBe(true);
    expect(isJunkEntry("Bid/__MACOSX/._E101.pdf")).toBe(true);
    expect(isJunkEntry("Bid/Thumbs.db")).toBe(true);
    expect(isJunkEntry("Bid/E101.pdf")).toBe(false);
    const log: string[] = [];
    const out = expandEntries(
      [
        { path: ".DS_Store", bytes: new Uint8Array([1]) },
        { path: "a.pdf", bytes: new Uint8Array([1]) },
      ],
      0,
      log,
    );
    expect(out.map((e) => e.path)).toEqual(["a.pdf"]);
    expect(log[0]).toMatch(/Ignored system file/);
  });
});

describe("AI reply repair for the failing theatrical sheets", () => {
  it("the stored NFA-TL304 reply shape ('counts', item types as categories, 'diagram') validates", async () => {
    const { deviceVisionReplySchema } = await import("@/lib/takeoff/aiSchemas");
    // Shape of the real reply recorded in http_logs for lighting-88-devices-NFA-TL304.
    const reply = {
      counts: [
        {
          tag: "Stage lighting fixture (typical, on stage electric pipes)",
          system: "theatrical",
          category: "theatrical_fixture",
          itemType: "theatrical_fixture",
          action: "new",
          qty: 1,
          context: "diagram",
          ambiguous: false,
          box: null,
        },
        {
          tag: "Batten",
          system: "rigging",
          category: "rigging",
          itemType: "rigging_item",
          action: "new",
          qty: 2,
          context: "plan",
          ambiguous: false,
        },
        {
          tag: "Screen",
          system: "av",
          category: "screen",
          itemType: "av_speaker",
          action: "new",
          qty: 1,
          context: "plan",
          ambiguous: false,
        },
      ],
      unreadRegions: [],
      complete: true,
    };
    const r = deviceVisionReplySchema.safeParse(reply);
    expect(r.success).toBe(true);
    if (!r.success) return;
    expect(r.data.devices[0]).toMatchObject({
      system: "theatrical",
      category: "theatrical",
      itemType: "theatrical_fixture",
      context: "riser",
    });
    expect(r.data.devices[2].category).toBeNull();
    // Unknown structure still fails (nothing is guessed).
    expect(deviceVisionReplySchema.safeParse({ items: [] }).success).toBe(
      false,
    );
  });
});

describe("no-progress detection", () => {
  it("counts only steps that change nothing and are not waiting for a retry", () => {
    const prev = { fingerprint: "trades|4|0|0|0|3|0", idleSteps: 3 };
    expect(pkg.nextIdleSteps(prev, prev.fingerprint, null)).toBe(4);
    expect(pkg.nextIdleSteps(prev, "trades|4|1|0|0|2|0", null)).toBe(0);
    expect(pkg.nextIdleSteps(prev, prev.fingerprint, new Date())).toBe(0);
  });

  it("a stalled takeoff stops the job (failed → takeoff stopped, resumable) instead of looping", async () => {
    const spy = vi
      .spyOn(pkg, "advanceLightingTakeoff")
      .mockResolvedValue({ done: false, message: "same", stalled: true });
    const h = await jobHandlers();
    const r = await h.lighting(
      { targetId: 1 } as JobRow,
      {
        fence: async () => true,
      } as never,
    );
    expect(r.outcome).toBe("failed");
    expect(r.message).toMatch(/No progress after 25 steps.*Resume/);
    spy.mockRestore();
  });
});

// ─── Fix 3: targeted, reusable reading ────────────────────────────────────

const dev = (symbol: string, y: number) => ({
  system: "electrical",
  category: "wiring_device",
  itemType: null,
  symbol,
  definition: "DUPLEX RECEPTACLE",
  definitionSheet: null,
  action: "new",
  scope: "BASE",
  qty: 1,
  unit: "EA",
  basis: "counted",
  region: null,
  size: null,
  poles: null,
  furnishedByOthers: false,
  confidence: "high",
  context: "plan",
  ambiguous: false,
  note: null,
  box: { x: 0.4, y, w: 0.02, h: 0.02 },
});
const reply = (devices: unknown[]) => ({
  data: {
    devices,
    equipment: [],
    feeders: [],
    scopeNotes: [],
    questions: [],
    unreadRegions: [],
    complete: true,
  },
  attempts: 1,
});
const cutOff = () =>
  Object.assign(new Error("Reply was cut off (max tokens) after repair"), {
    info: { attempts: 1, retryable: false },
  });
const refs = () =>
  holder.reader.mock.calls.map((c) => (c[0] as { refId: string }).refId);

describe("dense sheets: cropped bands, checkpoints and invalidation", () => {
  it("splits into cropped bands; a completed band is never re-requested on resume", async () => {
    await seed([
      schedulePage("E001", [["F1", "2X4 LED TROFFER", "LITHONIA"]]),
      devicePlan("E101"),
    ]);
    let band2 = 0;
    holder.reader.mockImplementation(async (a: { refId: string }) => {
      if (/-devices-E101$/.test(a.refId)) throw cutOff();
      // Band boxes are in the BAND's own coordinates.
      if (/-devices-E101-band1of2$/.test(a.refId))
        return reply([dev("R1", 0.5), dev("OVERLAP", 0.97)]);
      if (/-devices-E101-band2of2$/.test(a.refId)) {
        if (++band2 === 1) throw transient("Request timed out", 1, 30);
        return reply([dev("R2", 0.5)]);
      }
      return other(a.refId);
    });
    await run();
    const r = refs();
    expect(r.filter((x) => /-devices-E101$/.test(x))).toHaveLength(1);
    // Zero additional requests for the completed band after the wait.
    expect(r.filter((x) => /band1of2$/.test(x))).toHaveLength(1);
    expect(r.filter((x) => /band2of2$/.test(x))).toHaveLength(2);
    // Each band request is a physical crop: less drawing area (what the
    // model rasterises) than the whole-sheet request. Vector crops share
    // the page content stream, so BYTES are not the measure.
    const { PDFDocument } = await import("pdf-lib");
    const area = async (re: RegExp) => {
      const out: number[] = [];
      for (const c of holder.reader.mock.calls) {
        const a = c[0] as { refId: string; pdfBase64: string };
        if (!re.test(a.refId)) continue;
        const d = await PDFDocument.load(Buffer.from(a.pdfBase64, "base64"));
        out.push(
          d.getPages().reduce((s, pg) => s + pg.getWidth() * pg.getHeight(), 0),
        );
      }
      return out;
    };
    const whole = (await area(/-devices-E101$/))[0];
    for (const n of await area(/band\dof2$/)) expect(n).toBeLessThan(whole);
    const p = pageOf("E101");
    const syms = (p?.deviceVision ?? []).map((d) => d.symbol).sort();
    // The overlap symbol (band-1 crop bottom = below the core) is owned by
    // band 2's core, which did not report it → not double counted.
    expect(syms).toEqual(["R1", "R2"]);
    const r1 = p?.deviceVision?.find((d) => d.symbol === "R1");
    expect(r1?.box?.y ?? 1).toBeLessThan(0.5);
    const r2 = p?.deviceVision?.find((d) => d.symbol === "R2");
    expect(r2?.box?.y ?? 0).toBeGreaterThan(0.5);
    // One task budget across the split, bands and retries.
    expect(p?.aiTasks?.devices?.calls).toBe(4);
    expect(p?.deviceVisionParts).toBeUndefined();
  });

  it("a changed reading context does not reuse checkpointed bands", async () => {
    await seed([
      schedulePage("E001", [["F1", "2X4 LED TROFFER", "LITHONIA"]]),
      devicePlan("E101"),
    ]);
    let band2 = 0;
    holder.reader.mockImplementation(async (a: { refId: string }) => {
      if (/-devices-E101$/.test(a.refId)) throw cutOff();
      if (/band1of2$/.test(a.refId)) return reply([dev("R1", 0.5)]);
      if (/band2of2$/.test(a.refId)) {
        if (++band2 === 1) {
          // Prompt/model changed while the band waits.
          holder.fp = "h2";
          throw transient("Request timed out", 1, 30);
        }
        return reply([dev("R2", 0.5)]);
      }
      return other(a.refId);
    });
    await run();
    expect(refs().filter((x) => /band1of2$/.test(x))).toHaveLength(2);
  });
});

describe("scanned pages: local OCR once, then bounded identification", () => {
  it("a failed OCR is recorded once per page, not repeated on every polling step", async () => {
    holder.ocr = {
      available: true,
      calls: 0,
      read: async () => ({ error: "tesseract crashed" }),
    };
    await seed([{ texts: [] }, { texts: [] }, { texts: [] }]);
    holder.reader.mockImplementation(async (a: { refId: string }) =>
      /-devices-/.test(a.refId) ? { data: ok, attempts: 1 } : other(a.refId),
    );
    await run();
    expect(holder.ocr.calls).toBe(3);
    const ps = pages();
    expect(ps.every((p) => p.titleOcr?.status === "failed")).toBe(true);
    expect(ps[0].titleOcr?.error).toMatch(/tesseract crashed/);
    // Bounded AI identification (no neighbours, under the cap).
    expect(refs().filter((x) => /-index-/.test(x))).toHaveLength(3);
    const prog = JSON.parse(String(takeoff().progress ?? "null"));
    if (prog?.manifest) expect(prog.manifest.byReader.index).toBeTruthy();
  });

  it("unavailable OCR tools are exposed on the page and never called", async () => {
    holder.ocr = { available: false, calls: 0, read: async () => null };
    await seed([{ texts: [] }]);
    holder.reader.mockImplementation(async (a: { refId: string }) =>
      /-devices-/.test(a.refId) ? { data: ok, attempts: 1 } : other(a.refId),
    );
    await run();
    expect(holder.ocr.calls).toBe(0);
    expect(pages()[0].titleOcr?.status).toBe("unavailable");
  });

  it("an unidentified scan between non-selected sheets is review, not an AI read", async () => {
    holder.ocr = {
      available: true,
      calls: 0,
      read: async () => ({ text: "" }),
    };
    await seed([
      schedulePage("E001", [["A", "LED TROFFER", "ACME"]]),
      devicePlan("E101"),
      { texts: titleBlock("A101", "FLOOR PLAN") },
      { texts: [] },
      { texts: titleBlock("A102", "FLOOR PLAN") },
    ]);
    holder.reader.mockImplementation(async (a: { refId: string }) =>
      /-devices-/.test(a.refId) ? { data: ok, attempts: 1 } : other(a.refId),
    );
    await run();
    expect(refs().filter((x) => /-index-/.test(x))).toHaveLength(0);
    const scan = pages().find((p) => p.page === 4);
    expect(scan?.titleOcr?.status).toBe("no_sheet");
    expect(scan?.indexDeferred).toMatch(/A101.*hint only/);
  });
});

describe("unpriced fallback honours the project system scope", () => {
  it("excluded systems are dropped exactly as in the priced bid", async () => {
    await seed([
      schedulePage("E001", [["F1", "2X4 LED TROFFER", "LITHONIA"]]),
      devicePlan("E101"),
    ]);
    holder.reader.mockImplementation(async (a: { refId: string }) =>
      /-devices-/.test(a.refId) ? reply([dev("R1", 0.5)]) : other(a.refId),
    );
    await run();
    const t = takeoff();
    const files = JSON.parse(String(t.files));
    const lighting = JSON.parse(String(t.result));
    const scope = [
      { system: "electrical" as const, included: false, reason: "by owner" },
    ];
    const open = await pkg.buildUnpricedBid(files, pages(), lighting, "x");
    const scoped = await pkg.buildUnpricedBid(
      files,
      pages(),
      lighting,
      "x",
      scope,
    );
    const { buildBid } = await import("@/lib/takeoff/bid/build");
    const priced = buildBid({
      files,
      pages: pages(),
      lighting,
      systemScope: scope,
    });
    const r1 = (b: {
      lines: { code?: string | null; description?: string }[];
    }) =>
      b.lines.filter((l) => /R1|RECEPTACLE/i.test(`${l.code} ${l.description}`))
        .length;
    expect(r1(open)).toBeGreaterThan(0);
    expect(r1(scoped)).toBe(r1(priced));
    expect(r1(scoped)).toBe(0);
  });
});

// ─── Fix 4: continuous bounded scheduling through the real worker ─────────

const { __setAiConcurrencyForTests } = await import(
  "@/server/takeoff/aiConcurrency"
);
const sched = await import("@/server/takeoff/schedulerStats");
const setPage = (sheet: string, f: (p: Record<string, unknown>) => void) => {
  for (const row of db.all(schema.lightingTakeoffPages) as {
    record: string;
  }[]) {
    const rec = JSON.parse(row.record);
    if (rec.sheet !== sheet) continue;
    f(rec);
    row.record = JSON.stringify(rec);
  }
};
const sevenPlans = () => [
  schedulePage("E001", [["F1", "2X4 LED TROFFER", "LITHONIA"]]),
  ...Array.from({ length: 7 }, (_, i) => devicePlan(`E10${i + 1}`)),
];

describe("bounded work queue in the reader", () => {
  afterEach(() => __setAiConcurrencyForTests(null));

  it("a later page starts as soon as capacity frees while a slow first page is still running; the cap is never exceeded", async () => {
    __setAiConcurrencyForTests(4);
    sched.__resetSchedulerStatsForTests();
    await seed(sevenPlans());
    let active = 0;
    let peak = 0;
    let e101Done = false;
    let e107StartedBeforeE101Done = false;
    const started: string[] = [];
    holder.reader.mockImplementation(async (a: { refId: string }) => {
      const m = /-devices-(E\d+)$/.exec(a.refId);
      if (!m) return other(a.refId);
      started.push(m[1]);
      if (m[1] === "E107" && !e101Done) e107StartedBeforeE101Done = true;
      active++;
      peak = Math.max(peak, active);
      try {
        if (m[1] === "E101") {
          // Old batching would deadlock here: E105-E107 only start after
          // the whole first batch (incl. E101) finishes. The queue starts
          // them as soon as E102-E104 free their slots.
          for (let k = 0; k < 5000 && !started.includes("E107"); k++)
            await new Promise((r) => setImmediate(r));
          e101Done = true;
        }
        return reply([dev(`R-${m[1]}`, 0.5)]);
      } finally {
        active--;
      }
    });
    await run();
    expect(e107StartedBeforeE101Done).toBe(true);
    expect(started.slice(0, 7).sort()).toEqual([
      "E101",
      "E102",
      "E103",
      "E104",
      "E105",
      "E106",
      "E107",
    ]);
    expect(peak).toBeLessThanOrEqual(4);
    expect(takeoff().status).toBe("ready");
    // Queue-level: the configured 4 slots were filled, never exceeded.
    expect(sched.schedulerSnapshot(1)?.peakActive).toBe(4);
    expect(sched.schedulerSnapshot(1)?.concurrency).toBe(4);
  });

  it("a page waiting for Retry-After does not block ready pages", async () => {
    __setAiConcurrencyForTests(2);
    await seed(sevenPlans());
    let e101 = 0;
    const order: string[] = [];
    holder.reader.mockImplementation(async (a: { refId: string }) => {
      const m = /-devices-(E\d+)$/.exec(a.refId);
      if (!m) return other(a.refId);
      order.push(m[1]);
      if (m[1] === "E101" && ++e101 === 1)
        throw transient("rate limit", 1, 120);
      return reply([dev(`R-${m[1]}`, 0.5)]);
    });
    await run();
    // All six other pages were read before E101's single retry.
    const retryAt = order.lastIndexOf("E101");
    expect(retryAt).toBe(order.length - 1);
    expect(new Set(order.slice(1, -1)).size).toBe(6);
    expect(pageOf("E101")?.aiTasks?.devices?.status).toBe("done");
  });

  it("concurrent reservations cannot overspend the run budget", async () => {
    __setAiConcurrencyForTests(8);
    await seed(sevenPlans());
    const row = db.all(schema.lightingTakeoffs)[0] as Record<string, unknown>;
    row.aiCallLimit = 3;
    holder.reader.mockImplementation(async (a: { refId: string }) => {
      await new Promise((r) => setImmediate(r));
      return /-devices-/.test(a.refId)
        ? reply([dev("R", 0.5)])
        : other(a.refId);
    });
    await run();
    const deviceCalls = refs().filter((x) => /-devices-/.test(x)).length;
    expect(Number(takeoff().aiCalls)).toBeLessThanOrEqual(3);
    expect(deviceCalls).toBeLessThanOrEqual(3);
    // Unread pages stay listed as remaining work, not zero.
    const res = JSON.parse(String(takeoff().result));
    expect(res.aiRemaining?.devices?.length ?? 0).toBeGreaterThan(0);
  });

  it("different completion orders give identical merged counts", async () => {
    const counts: string[] = [];
    for (const order of [
      [1, 2, 3, 4, 5, 6, 7],
      [7, 6, 5, 4, 3, 2, 1],
    ]) {
      __setAiConcurrencyForTests(7);
      await seed(sevenPlans());
      holder.reader.mockReset();
      holder.reader.mockImplementation(async (a: { refId: string }) => {
        const m = /-devices-E10(\d)$/.exec(a.refId);
        if (!m) return other(a.refId);
        const rank = order.indexOf(Number(m[1]));
        for (let k = 0; k < rank * 3; k++)
          await new Promise((r) => setImmediate(r));
        return reply([dev("R", 0.3), dev("R", 0.6)]);
      });
      await run();
      const bid = JSON.parse(String(takeoff().result)).bid;
      counts.push(
        JSON.stringify(
          bid.lines
            .map((l: { code: string; building: string; qty: number }) => [
              l.code,
              l.building,
              l.qty,
            ])
            .sort(),
        ),
      );
    }
    expect(counts[0]).toBe(counts[1]);
  });

  it("estimator decisions survive a queued run", async () => {
    await seed(sevenPlans());
    const row = db.all(schema.lightingTakeoffs)[0] as Record<string, unknown>;
    const decisions = JSON.stringify([
      { key: "x", action: "keep", note: "estimator edit" },
    ]);
    row.decisions = decisions;
    holder.reader.mockImplementation(async (a: { refId: string }) =>
      /-devices-/.test(a.refId) ? reply([dev("R", 0.5)]) : other(a.refId),
    );
    await run();
    expect(takeoff().decisions).toBe(decisions);
  });
});

describe("band checkpoints need an explicit matching fingerprint", () => {
  it("an old checkpoint without a fingerprint is not reused", async () => {
    await seed([
      schedulePage("E001", [["F1", "2X4 LED TROFFER", "LITHONIA"]]),
      devicePlan("E101"),
    ]);
    let band2 = 0;
    let stripped = false;
    holder.beforeClaim = () => {
      // Between steps: turn the saved band-1 checkpoint into a legacy one.
      if (stripped || !db) return;
      setPage("E101", (p) => {
        const parts = p.deviceVisionParts as unknown[] | undefined;
        if (parts?.[0] && !parts[1]) {
          delete p.deviceVisionPartsContext;
          stripped = true;
        }
      });
    };
    holder.reader.mockImplementation(async (a: { refId: string }) => {
      if (/-devices-E101$/.test(a.refId)) throw cutOff();
      if (/band1of2$/.test(a.refId)) return reply([dev("R1", 0.5)]);
      if (/band2of2$/.test(a.refId)) {
        if (++band2 === 1) throw transient("Request timed out", 1, 30);
        return reply([dev("R2", 0.5)]);
      }
      return other(a.refId);
    });
    await run();
    expect(stripped).toBe(true);
    expect(refs().filter((x) => /band1of2$/.test(x))).toHaveLength(2);
    expect(
      (pageOf("E101")?.deviceVision ?? []).map((d) => d.symbol).sort(),
    ).toEqual(["R1", "R2"]);
  });
});

describe("prerequisites, lease loss and stale writes", () => {
  afterEach(() => __setAiConcurrencyForTests(null));

  it("scan identification finishes before any dependent device read starts", async () => {
    __setAiConcurrencyForTests(6);
    await seed([
      schedulePage("E001", [["F1", "2X4 LED TROFFER", "LITHONIA"]]),
      devicePlan("E101"),
      { texts: [] },
      devicePlan("E102"),
    ]);
    holder.ocr = { available: false, calls: 0, read: async () => null };
    const order: string[] = [];
    holder.reader.mockImplementation(async (a: { refId: string }) => {
      order.push(a.refId);
      if (/-index-/.test(a.refId)) {
        await new Promise((r) => setImmediate(r));
        return {
          data: {
            pages: [{ page: 1, sheetLabel: "E103", title: "POWER PLAN" }],
          },
          attempts: 1,
        };
      }
      return /-devices-/.test(a.refId)
        ? reply([dev("R", 0.5)])
        : other(a.refId);
    });
    await run();
    const lastIndex = Math.max(
      ...order.map((r, i) => (/-index-/.test(r) ? i : -1)),
    );
    const firstDevice = order.findIndex((r) => /-devices-/.test(r));
    expect(lastIndex).toBeGreaterThanOrEqual(0);
    expect(firstDevice).toBeGreaterThan(lastIndex);
  });

  it("after lease loss no new read is dispatched and the stale result is not written", async () => {
    __setAiConcurrencyForTests(2);
    await seed(sevenPlans());
    let lost = false;
    holder.reader.mockImplementation(async (a: { refId: string }) => {
      const m = /-devices-(E\d+)$/.exec(a.refId);
      if (!m) return other(a.refId);
      if (m[1] === "E102" && !lost) {
        // Another owner takes the job while this read is in flight.
        lost = true;
        const row = holder.store?.rows[0];
        if (row) row.leaseOwner = "someone-else";
      }
      await new Promise((r) => setImmediate(r));
      return reply([dev(`R-${m[1]}`, 0.5)]);
    });
    await run();
    const calls = refs().filter((x) => /-devices-/.test(x));
    // Only the two reads already in flight were dispatched.
    expect(calls.length).toBeLessThanOrEqual(2);
    // The in-flight result after lease loss was fenced, not saved.
    expect(pageOf("E102")?.deviceVision).toBeUndefined();
  });
});
