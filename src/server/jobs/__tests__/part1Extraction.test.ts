// @vitest-environment node
/**
 * Part 1 extraction/runtime acceptance (INJECTED readers / fake clocks — no
 * provider calls): absolute task deadline, interrupted-attempt accounting,
 * heartbeat failures, device reply contract (LF, equipment, feeders),
 * partial regions, enlarged-view overlap, triage of notes sheets.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import type { PageRecord, SheetIssue } from "@/lib/takeoff/lighting/types";

vi.mock("@tanstack/react-start/server-only", () => ({}));
const prompt = vi.hoisted(() => ({
  model: "test-model",
  content: "x",
  maxTokens: 1000,
  source: "default" as const,
}));
vi.mock("@/services/ai/promptLoader", () => ({
  loadPrompt: vi.fn(async () => prompt),
}));

const ai = await import("@/server/takeoff/ai");
const rt = await import("@/server/takeoff/readerRuntime");
const core = await import("../core");
const { deviceVisionReplySchema } = await import("@/lib/takeoff/aiSchemas");
const { toDeviceObservation, mergePictureFeeders } = await import(
  "@/lib/takeoff/evidence/deviceAdapter"
);
const { deviceVisionLines } = await import("@/lib/takeoff/bid/build");
const { triageDevicePage } = await import(
  "@/lib/takeoff/lighting/deviceTriage"
);
const { categoryOfItemType } = await import("@/lib/takeoff/itemTypes");
const { PROMPT_DEFAULTS } = await import("@/services/db/promptConfigService");

describe("absolute task deadline across sequential requests", () => {
  let clock = 0;
  beforeEach(() => {
    vi.stubEnv("AIS_ANTHROPIC_API_KEY", "test-only-placeholder");
    clock = 1_000_000;
    ai.__setNowForTests(() => clock);
    ai.__setSleepForTests(async (ms) => {
      clock += ms;
    });
  });

  it("never exceeds the 480 s task budget (old code accepted 720 s)", async () => {
    const timeouts: number[] = [];
    ai.__setClientFactoryForTests(async () => ({
      messages: {
        create: async (_b, opts) => {
          timeouts.push(opts?.timeout ?? -1);
          // Each request hangs until its own timeout, then resets.
          clock += opts?.timeout ?? 180_000;
          throw Object.assign(new Error("read ECONNRESET"), {
            code: "ECONNRESET",
          });
        },
      },
    }));
    const page = { aiTasks: {} } as unknown as PageRecord;
    const t0 = clock;
    const r = await rt.runAiTask(
      page,
      "devices",
      async (lim) => {
        const out = await ai.callStage({
          promptKey: "takeoff_devices",
          pdfBase64: "X",
          instruction: "read",
          schema: z.object({}),
          refId: "t",
          budget: lim.budget,
          timeoutMs: lim.timeoutMs,
          deadlineAt: lim.deadlineAt,
        });
        return { data: out.data, attempts: out.attempts };
      },
      { now: () => clock },
    );
    expect(r.ok).toBe(false);
    expect(clock - t0).toBeLessThanOrEqual(rt.TASK_BUDGET.maxElapsedMs);
    // Later requests get only what remains, not a fresh 180 s.
    expect(timeouts[0]).toBe(180_000);
    expect(timeouts.at(-1)).toBeLessThan(180_000);
    expect(page.aiTasks?.devices?.elapsedMs).toBeLessThanOrEqual(
      rt.TASK_BUDGET.maxElapsedMs,
    );
  });

  it("cancellation stops before the next request", async () => {
    const ctl = new AbortController();
    let calls = 0;
    ai.__setClientFactoryForTests(async () => ({
      messages: {
        create: async () => {
          calls++;
          ctl.abort();
          throw new Error("aborted");
        },
      },
    }));
    await expect(
      ai.callStage({
        promptKey: "takeoff_devices",
        pdfBase64: "X",
        instruction: "read",
        schema: z.object({}),
        refId: "t",
        signal: ctl.signal,
      }),
    ).rejects.toThrow(/Cancelled/);
    expect(calls).toBe(1);
  });
});

describe("resume keeps call accounting for interrupted attempts", () => {
  it("an attempt that started but never settled is counted on resume", async () => {
    let now = 10_000_000;
    const page = { aiTasks: {} } as unknown as PageRecord;
    const saved: string[] = [];
    // Attempt 1 starts, is persisted, then the process "dies".
    const dying = rt.runAiTask(page, "devices", () => new Promise(() => {}), {
      now: () => now,
      persist: async () => {
        saved.push(JSON.stringify(page.aiTasks));
      },
    });
    void dying;
    await Promise.resolve();
    await Promise.resolve();
    expect(saved[0]).toContain("startedAt");
    // Resume from the persisted record 200 s later.
    const resumed = JSON.parse(saved[0]) as PageRecord["aiTasks"];
    const page2 = { aiTasks: resumed } as unknown as PageRecord;
    now += 200_000;
    const r = await rt.runAiTask(
      page2,
      "devices",
      async () => ({
        data: 1,
        attempts: 1,
      }),
      { now: () => now },
    );
    expect(r.ok).toBe(true);
    const s = page2.aiTasks?.devices;
    expect(s?.calls).toBe(2); // interrupted + successful
    expect(s?.interrupted).toBe(1);
    expect(s?.elapsedMs).toBeGreaterThanOrEqual(200_000);
  });
});

type Ctx = Parameters<import("../core").StepHandler>[1];
describe("heartbeat failures", () => {
  const job = {
    id: 7,
    kind: "lighting" as const,
    targetId: 1,
    projectId: 1,
    status: "running" as const,
    leaseOwner: "w",
    stepsDone: 0,
    attempts: 0,
  };
  const baseStore = () => ({
    claim: vi.fn(async () => job),
    heartbeat: vi.fn(async () => true),
    guard: vi.fn(async (_id: number, _o: string, w: unknown) => w),
    completeStep: vi.fn(async () => true),
    fail: vi.fn(async () => true),
  });

  it("a rejecting heartbeat is handled (no unhandled rejection) and fences once the lease cannot be assured", async () => {
    const unhandled: unknown[] = [];
    const h = (e: unknown) => unhandled.push(e);
    process.on("unhandledRejection", h);
    let t = 0;
    const store = baseStore();
    store.heartbeat.mockRejectedValue(new Error("fetch failed"));
    let fenceResult: boolean | null = null;
    let guardError: unknown = null;
    const out = await core.runOneStep({
      store: store as unknown as import("../core").JobStore,
      owner: "w",
      leaseMs: 3_000,
      now: () => t,
      handlers: {
        lighting: (async (_j: unknown, ctx: Ctx) => {
          t += 1_000; // temporary failure inside the lease window
          expect(await ctx.fence()).toBe(false);
          t += 5_000; // now past the lease: ownership not assured
          fenceResult = await ctx.fence();
          try {
            await ctx.lease.guard(Promise.resolve(1) as never);
          } catch (e) {
            guardError = e;
          }
          return { outcome: "partial", message: "x", done: false };
        }) as never,
        general: async () => ({ outcome: "ok", message: "", done: true }),
      } as unknown as Record<
        import("../core").JobKind,
        import("../core").StepHandler
      >,
    });
    await new Promise((r) => setTimeout(r, 20));
    process.off("unhandledRejection", h);
    expect(unhandled).toEqual([]);
    expect(fenceResult).toBe(false);
    expect(guardError).toBeInstanceOf(core.LeaseLostError);
    expect(out?.error).toBe("lease lost");
    expect(store.completeStep).not.toHaveBeenCalled();
  });

  it("a false heartbeat is confirmed lease loss", async () => {
    const store = baseStore();
    store.heartbeat.mockResolvedValue(false);
    const out = await core.runOneStep({
      store: store as unknown as import("../core").JobStore,
      owner: "w",
      handlers: {
        lighting: (async (_j: unknown, ctx: Ctx) => {
          expect(await ctx.fence()).toBe(false);
          return { outcome: "partial", message: "x", done: false };
        }) as never,
      } as unknown as Record<
        import("../core").JobKind,
        import("../core").StepHandler
      >,
    });
    expect(out?.error).toBe("lease lost");
    expect(store.completeStep).not.toHaveBeenCalled();
  });
});

describe("device reply contract", () => {
  it("the device prompt is its own key and does not ask for 'counts'", () => {
    const p = PROMPT_DEFAULTS.takeoff_devices;
    expect(p).toBeTruthy();
    expect(p.content).toMatch(/"devices"/);
    expect(p.content).not.toMatch(/"counts"\s*:/);
    expect(PROMPT_DEFAULTS.takeoff_plan.content).toMatch(/"counts"/);
  });

  it("validates grouped LF, equipment and feeders; older replies get conservative defaults", () => {
    const r = deviceVisionReplySchema.parse({
      devices: [
        {
          system: "electrical",
          category: "raceway_wire",
          symbol: "CT",
          definition: "Cable tray 12in",
          definitionSheet: "E001",
          action: "new",
          scope: "BASE",
          qty: 84.5,
          unit: "LF",
          basis: "stated",
          region: "Corridor 100",
          context: "plan",
          ambiguous: false,
          note: null,
          box: null,
        },
        {
          system: "electrical",
          category: "wiring_device",
          symbol: "GFI",
          definition: null,
          definitionSheet: null,
          action: "new",
          scope: null,
          qty: 6,
          context: "plan",
          ambiguous: false,
          note: null,
          box: null,
        },
      ],
      equipment: [
        {
          tag: "LP-1",
          kind: "panelboard",
          amps: 225,
          kva: null,
          context: "riser",
        },
      ],
      feeders: [
        { from: "MDP", to: "ATS-1", sets: 2, conductorSize: "500 kcmil" },
      ],
      unreadRegions: [],
      complete: true,
    });
    expect(r.devices[1].unit).toBe("EA");
    expect(r.devices[1].basis).toBe("counted");
    expect(r.equipment[0].action).toBe("new");
    expect(r.feeders[0].statedLengthFt).toBeNull();
    const lf = toDeviceObservation(r.devices[0], categoryOfItemType);
    expect(lf).toMatchObject({ unit: "LF", qty: 84.5, basis: "stated" });
  });

  it("never takes a model-'measured' length, or a fractional count", () => {
    const base = deviceVisionReplySchema.parse({
      devices: [
        {
          system: "electrical",
          category: "raceway_wire",
          symbol: "UG",
          definition: null,
          definitionSheet: null,
          action: "new",
          scope: null,
          qty: 300,
          unit: "LF",
          basis: "measured",
          context: "plan",
          ambiguous: false,
          note: null,
          box: null,
        },
        {
          system: "electrical",
          category: "wiring_device",
          symbol: "R",
          definition: null,
          definitionSheet: null,
          action: "new",
          scope: null,
          qty: 2.5,
          context: "plan",
          ambiguous: false,
          note: null,
          box: null,
        },
      ],
      unreadRegions: [],
      complete: true,
    });
    expect(
      toDeviceObservation(base.devices[0], categoryOfItemType).qty,
    ).toBeNull();
    expect(
      toDeviceObservation(base.devices[1], categoryOfItemType),
    ).toMatchObject({
      qty: null,
      ambiguous: true,
    });
  });

  it("two sources feeding the same ATS stay separate; same run across views merges", () => {
    const f = (from: string, len: number | null) => ({
      from,
      to: "ATS-1",
      sets: 1,
      conductorsPerSet: 4,
      conductorSize: "3/0",
      conductorMaterial: "CU" as const,
      groundSize: "4",
      groundsPerSet: 1,
      conduitSize: '2"',
      conduitType: "EMT",
      statedLengthFt: len,
      note: null,
    });
    const out = mergePictureFeeders([
      {
        building: "A",
        sheet: "E601",
        feeders: [f("MDP", null), f("GEN-1", null)],
      },
      { building: "A", sheet: "E101", feeders: [f("MDP", 120)] },
    ]);
    expect(out).toHaveLength(2);
    expect(out[0].sheets).toEqual(["E601", "E101"]);
    expect(out[0].lengths).toEqual([120]);
  });
});

// ─── deviceVisionLines: partial regions, overlap, enlargement-only ──────────

const sheet = (
  n: string,
  kind: SheetIssue["kind"],
  sha: string,
): SheetIssue => ({
  sheet: n,
  title: null,
  kind,
  fileName: "f.pdf",
  fileSha: sha,
  page: 1,
  issue: "Base set",
  addendumNo: null,
  supersedes: [],
  superseded: false,
  hasText: true,
  building: "A",
});
const obs = (symbol: string, qty: number | null, extra: object = {}) => ({
  system: "electrical" as const,
  category: "wiring_device" as const,
  symbol,
  definition: `${symbol} device`,
  definitionSheet: "E001",
  action: "new" as const,
  viewScope: "BASE",
  qty,
  box: null,
  ambiguous: qty === null,
  note: null,
  ...extra,
});
const page = (sha: string, kind: PageRecord["kind"], o: object) =>
  ({
    fileSha: sha,
    page: 1,
    kind,
    deviceVisionSystems: ["electrical"],
    deviceVisionComplete: true,
    ...o,
  }) as unknown as PageRecord;

describe("device lines from picture observations", () => {
  it("an unreadable room never clears a valid count elsewhere (at least N)", () => {
    const r = deviceVisionLines(
      [sheet("E101", "other_electrical", "a")],
      [
        page("a", "other_electrical", {
          deviceVisionComplete: false,
          deviceVisionUnread: ["Room 110 (hatched)"],
          deviceVision: [
            obs("GFI", 6, { region: "Room 101" }),
            obs("GFI", null, { region: "Room 110" }),
          ],
        }),
      ],
      [],
      [],
      null,
    );
    const l = r.lines.find((x) => x.code === "GFI");
    expect(l?.qty).toBe(6);
    expect(l?.qtyAtLeast).toBe(true);
    expect(l?.notes[0]).toMatch(/at least 6/);
    expect(r.unresolvedSystems.has("electrical")).toBe(true);
  });

  it("a group that cannot be counted anywhere is unknown, not zero", () => {
    const r = deviceVisionLines(
      [sheet("E101", "other_electrical", "a")],
      [page("a", "other_electrical", { deviceVision: [obs("JB", null)] })],
      [],
      [],
      null,
    );
    expect(r.lines[0].qty).toBeNull();
  });

  it("LF lines keep their unit", () => {
    const r = deviceVisionLines(
      [sheet("E101", "other_electrical", "a")],
      [
        page("a", "other_electrical", {
          deviceVision: [
            obs("CT", 84.5, { unit: "LF", category: "raceway_wire" }),
          ],
        }),
      ],
      [],
      [],
      null,
    );
    expect(r.lines[0]).toMatchObject({ unit: "LF", qty: 84.5 });
  });

  it("enlarged view: overlap with the main plan needs review; enlargement-only items are kept", () => {
    const r = deviceVisionLines(
      [
        sheet("E101", "other_electrical", "a"),
        sheet("E501", "enlarged_plan", "b"),
      ],
      [
        page("a", "other_electrical", { deviceVision: [obs("GFI", 4)] }),
        page("b", "enlarged_plan", {
          deviceVision: [obs("GFI", 3), obs("FB", 2)],
        }),
      ],
      [],
      [],
      null,
    );
    const gfi = r.lines.find((x) => x.code === "GFI");
    expect(gfi?.qty).toBe(4); // not 7
    expect(gfi?.qtyAtLeast).toBe(true);
    expect(r.openItems.some((o) => /possible overlap/.test(o))).toBe(true);
    expect(r.lines.find((x) => x.code === "FB")?.qty).toBe(2);
  });

  it("separate buildings with the same tag stay separate", () => {
    const b = { ...sheet("E101", "other_electrical", "b"), building: "B" };
    const r = deviceVisionLines(
      [sheet("E101", "other_electrical", "a"), b],
      [
        page("a", "other_electrical", { deviceVision: [obs("GFI", 4)] }),
        page("b", "other_electrical", { deviceVision: [obs("GFI", 5)] }),
      ],
      [],
      [],
      null,
    );
    expect(r.lines.map((l) => l.qty).sort()).toEqual([4, 5]);
  });
});

describe("device triage", () => {
  const items = (t: string) => t.split(" ").map((w) => [w, 0, 0, 1, 1]);
  it("an E-series general-notes sheet is not device-counted by prefix alone", () => {
    const t = triageDevicePage({
      page: {
        sheet: "E001",
        title: "ELECTRICAL GENERAL NOTES",
        kind: "other_electrical",
        hasText: true,
        textItems: items("ALL WORK SHALL COMPLY") as never,
      },
      selected: ["electrical"],
      named: [],
    });
    expect(t.disposition).toBe("exclude");
    expect(t.reason).toMatch(/notes/);
  });
  it("an E-series riser stays included (equipment and feeders)", () => {
    const t = triageDevicePage({
      page: {
        sheet: "E601",
        title: "POWER RISER DIAGRAM",
        kind: "other_electrical",
        hasText: true,
        textItems: items("MDP ATS-1") as never,
      },
      selected: ["electrical"],
      named: [],
    });
    expect(t.disposition).toBe("include");
  });
});

// ─── Part 2 integration repairs (runtime) ──────────────────────────────────

describe("provider slot queue honours deadline and cancellation", () => {
  it("a queued request never starts after its deadline, and a cancelled one leaves the queue", async () => {
    vi.stubEnv("AIS_ANTHROPIC_API_KEY", "test-only-placeholder");
    let clock = 5_000_000;
    ai.__setNowForTests(() => clock);
    const release: (() => void)[] = [];
    let dispatched = 0;
    ai.__setClientFactoryForTests(async () => ({
      messages: {
        create: () => {
          dispatched++;
          return new Promise((res) => {
            release.push(() =>
              res({
                content: [{ type: "text", text: "{}" }],
                stop_reason: "end_turn",
              }),
            );
          });
        },
      },
    }));
    const call = (extra: object) =>
      ai.callStage({
        promptKey: "takeoff_devices",
        pdfBase64: "X",
        instruction: "read",
        schema: z.object({}),
        refId: "slot",
        ...extra,
      });
    // Fill every slot with a request that has not finished.
    const holders = Array.from({ length: ai.PROVIDER_CONCURRENCY }, () =>
      call({}),
    );
    for (let i = 0; i < 100 && dispatched < ai.PROVIDER_CONCURRENCY; i++)
      await new Promise((r) => setTimeout(r, 5));
    expect(dispatched).toBe(ai.PROVIDER_CONCURRENCY);
    // Deadline already too close: rejected while queued, never dispatched.
    await expect(call({ deadlineAt: clock + 3_000 })).rejects.toThrow(
      /budget used up/,
    );
    // Cancelled while queued.
    const ctl = new AbortController();
    const queued = call({ signal: ctl.signal });
    await new Promise((r) => setTimeout(r, 5));
    ctl.abort();
    await expect(queued).rejects.toThrow(/Cancelled/);
    expect(ai.providerSlotsInUse().queued).toBe(0);
    expect(dispatched).toBe(ai.PROVIDER_CONCURRENCY);
    for (const r of release) r();
    await Promise.all(holders);
    expect(ai.providerSlotsInUse().active).toBe(0);
    clock += 1;
  });
});

describe("Fix 4: configured provider cap and throttle cooldown", () => {
  it("the provider semaphore uses the one configured cap (6 here)", async () => {
    vi.stubEnv("AIS_ANTHROPIC_API_KEY", "test-only-placeholder");
    const cfg = await import("@/server/takeoff/aiConcurrency");
    cfg.__setAiConcurrencyForTests(6);
    ai.__setNowForTests(() => Date.now());
    let dispatched = 0;
    const release: (() => void)[] = [];
    ai.__setClientFactoryForTests(async () => ({
      messages: {
        create: () => {
          dispatched++;
          return new Promise((res) =>
            release.push(() =>
              res({
                content: [{ type: "text", text: "{}" }],
                stop_reason: "end_turn",
              }),
            ),
          );
        },
      },
    }));
    const calls = Array.from({ length: 9 }, () =>
      ai.callStage({
        promptKey: "takeoff_devices",
        pdfBase64: "X",
        instruction: "read",
        schema: z.object({}),
        refId: "cap6",
      }),
    );
    for (let i = 0; i < 100 && dispatched < 6; i++)
      await new Promise((r) => setTimeout(r, 2));
    await new Promise((r) => setTimeout(r, 10));
    expect(dispatched).toBe(6);
    expect(ai.providerSlotsInUse()).toMatchObject({
      active: 6,
      queued: 3,
      limit: 6,
    });
    while (release.length || dispatched < 9) {
      release.shift()?.();
      await new Promise((r) => setTimeout(r, 2));
    }
    await Promise.all(calls);
    expect(ai.providerSlotsInUse().active).toBe(0);
    cfg.__setAiConcurrencyForTests(null);
  });

  it("a 429 puts scheduled tasks into a timed wait and blocks an immediate burst", async () => {
    vi.stubEnv("AIS_ANTHROPIC_API_KEY", "test-only-placeholder");
    ai.__resetProviderStateForTests();
    ai.__setNowForTests(() => Date.now());
    let dispatched = 0;
    ai.__setClientFactoryForTests(async () => ({
      messages: {
        create: () => {
          dispatched++;
          return Promise.reject({
            status: 429,
            headers: { "retry-after": "30" },
          });
        },
      },
    }));
    const call = () =>
      ai.callStage({
        promptKey: "takeoff_devices",
        pdfBase64: "X",
        instruction: "read",
        schema: z.object({}),
        refId: "throttle",
        inlineBackoffMaxMs: 0,
      });
    // The throttled call ends at once (no inline sleep) as retryable.
    await expect(call()).rejects.toMatchObject({
      info: { category: "rate_limited", retryable: true, attempts: 1 },
    });
    expect(dispatched).toBe(1);
    // Another task right after: not dispatched (0 attempts, nothing to
    // charge), told to wait out the cooldown.
    await expect(call()).rejects.toMatchObject({
      info: { category: "rate_limited", attempts: 0 },
    });
    expect(dispatched).toBe(1);
    expect(ai.providerCooldownUntil()).toBeGreaterThan(Date.now() + 25_000);
    ai.__resetProviderStateForTests();
  });
});

describe("cancellation reaches in-flight reads through the job path", () => {
  it("a lost lease / cancelled job aborts the bound takeoff signal; explicit cancel too", () => {
    const step = new AbortController();
    const unbind = rt.bindTakeoffSignal(42, step.signal);
    const sig = rt.takeoffSignal(42);
    expect(sig?.aborted).toBe(false);
    step.abort();
    expect(sig?.aborted).toBe(true);
    unbind();
    const unbind2 = rt.bindTakeoffSignal(42);
    expect(rt.abortTakeoffReads(42)).toBe(true);
    expect(rt.takeoffSignal(42)?.aborted).toBe(true);
    unbind2();
    expect(rt.takeoffSignal(42)).toBeUndefined();
  });

  it("runOneStep hands the handler a signal that aborts when the heartbeat reports loss", async () => {
    const store = {
      claim: vi.fn(async () => ({
        id: 9,
        kind: "lighting" as const,
        targetId: 1,
        projectId: 1,
        status: "running" as const,
        leaseOwner: "w",
        stepsDone: 0,
        attempts: 0,
      })),
      heartbeat: vi.fn(async () => false),
      guard: vi.fn(),
      completeStep: vi.fn(async () => true),
      fail: vi.fn(async () => true),
    };
    let aborted = false;
    await core.runOneStep({
      store: store as unknown as import("../core").JobStore,
      owner: "w",
      handlers: {
        lighting: (async (_j: unknown, ctx: Ctx) => {
          await ctx.fence();
          aborted = ctx.signal?.aborted === true;
          return { outcome: "partial", message: "x", done: false };
        }) as never,
      } as unknown as Record<
        import("../core").JobKind,
        import("../core").StepHandler
      >,
    });
    expect(aborted).toBe(true);
  });
});
