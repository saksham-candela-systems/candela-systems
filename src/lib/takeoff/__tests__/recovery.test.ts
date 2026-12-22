import { beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { classifyProviderError, RETRY_POLICY, retryDelayMs } from "../aiErrors";
import { decideRunOutcome, stageCounts } from "../runOutcome";

const prompt = vi.hoisted(() => ({
  model: "test-model",
  content: "Read the sheet",
  maxTokens: 1000,
  source: "default" as const,
}));
vi.mock("@/services/ai/promptLoader", () => ({
  loadPrompt: vi.fn(async () => prompt),
}));
const ai = await import("@/server/takeoff/ai");
const loader = await import("@/services/ai/promptLoader");
const create = vi.fn();
const retrieve = vi.fn();
const sleep = vi.fn(async () => {});
const reply = (text = '{"sheet":"E-001"}', stop_reason = "end_turn") => ({
  content: [{ type: "text", text }],
  stop_reason,
  _request_id: "req_test",
});
const call = () =>
  ai.callStage({
    promptKey: "takeoff_index",
    pdfBase64: "TEST",
    instruction: "read",
    schema: z.object({ sheet: z.string() }),
    refId: "test",
  });

beforeEach(() => {
  vi.stubEnv("AIS_ANTHROPIC_API_KEY", "test-only-placeholder");
  create.mockReset().mockResolvedValue(reply());
  retrieve.mockReset().mockResolvedValue({ id: "test-model" });
  sleep.mockClear();
  // Provider throttle cooldown is process state; each test starts clean.
  ai.__resetProviderStateForTests();
  vi.mocked(loader.loadPrompt)
    .mockReset()
    .mockImplementation(async () => prompt);
  prompt.model = "test-model";
  ai.invalidateAiCheck();
  ai.__setClientFactoryForTests(async () => ({
    messages: { create },
    models: { retrieve },
  }));
  ai.__setSleepForTests(sleep);
});

describe("provider failures and bounded retries", () => {
  it.each([
    [404, "model_unavailable", false],
    [401, "auth_rejected", false],
    [403, "permission_denied", false],
    [402, "billing", false],
    [429, "rate_limited", true],
    [500, "provider_error", true],
    [529, "overloaded", true],
    [408, "timeout", true],
    [400, "document_rejected", false],
  ])("classifies HTTP %s", (status, category, retryable) => {
    expect(classifyProviderError({ status, requestID: "req_x" })).toMatchObject(
      { category, retryable, requestId: "req_x" },
    );
  });
  it("does not mislabel a credit restriction as a bad key", () => {
    expect(
      classifyProviderError({
        status: 400,
        message: "credit balance is too low",
      }).category,
    ).toBe("billing");
    expect(
      classifyProviderError({ name: "APIConnectionTimeoutError" }).category,
    ).toBe("timeout");
  });
  it("retired model stops after exactly one call", async () => {
    create.mockRejectedValue({
      status: 404,
      message: "model: test-model was not found. It was retired on 2026-11-30",
    });
    await expect(call()).rejects.toMatchObject({
      info: { scope: "configuration", retryable: false, attempts: 1 },
    });
    expect(create).toHaveBeenCalledTimes(1);
    expect(sleep).not.toHaveBeenCalled();
  });
  it("transport attempts and backoff have one ceiling", async () => {
    create.mockRejectedValue({ status: 429, headers: { "retry-after": "3" } });
    await expect(call()).rejects.toMatchObject({
      info: { attempts: RETRY_POLICY.maxCallsPerStageCall },
    });
    expect(create).toHaveBeenCalledTimes(RETRY_POLICY.maxCallsPerStageCall);
    expect(sleep).toHaveBeenCalledTimes(RETRY_POLICY.maxCallsPerStageCall - 1);
    expect(sleep).toHaveBeenCalledWith(3000);
  });
  it("corrective retries are distinct and bounded", async () => {
    create.mockResolvedValue(reply("not JSON"));
    await expect(call()).rejects.toMatchObject({
      info: { category: "malformed_output", attempts: 3 },
    });
    expect(create).toHaveBeenCalledTimes(3);
    expect(sleep).not.toHaveBeenCalled();
  });
  it("truncation retries increase output budget", async () => {
    create
      .mockResolvedValueOnce(reply("", "max_tokens"))
      .mockResolvedValue(reply());
    await expect(call()).resolves.toMatchObject({ attempts: 2 });
    expect(create.mock.calls[1][0].max_tokens).toBe(1500);
  });
  it("uses the remaining pipeline budget", async () => {
    create.mockRejectedValue({ status: 503 });
    await expect(
      ai.callStage({
        promptKey: "takeoff_plan",
        pdfBase64: "test",
        instruction: "read",
        schema: z.object({}),
        refId: "test",
        budget: 2,
      }),
    ).rejects.toMatchObject({ info: { attempts: 2 } });
    expect(create).toHaveBeenCalledTimes(2);
  });
  it("backs off exponentially with jitter", () => {
    expect(retryDelayMs(1, null, () => 0)).toBe(1000);
    expect(retryDelayMs(2, null, () => 1)).toBe(4000);
  });
  it("does not blindly retry before a long Retry-After expires", async () => {
    create.mockRejectedValue({
      status: 429,
      headers: { "retry-after": "120" },
    });
    await expect(call()).rejects.toMatchObject({
      info: { category: "rate_limited", attempts: 1, retryAfterSec: 120 },
    });
    expect(create).toHaveBeenCalledTimes(1);
    expect(sleep).not.toHaveBeenCalled();
  });
});

describe("configuration validation", () => {
  it("validates a separate override on each stage, including the last stage", async () => {
    vi.mocked(loader.loadPrompt).mockImplementation(async (key) => ({
      ...prompt,
      model: `model-${key}`,
    }));
    retrieve.mockImplementation(async (model) => {
      if (model === "model-takeoff_plan") throw { status: 404 };
      return { id: model };
    });
    const result = await ai.checkTakeoffAi({ force: true });
    expect(retrieve.mock.calls.map(([model]) => model)).toEqual([
      "model-takeoff_index",
      "model-takeoff_legend",
      "model-takeoff_plan",
      "model-takeoff_devices",
    ]);
    expect(result.ok).toBe(false);
    expect(result.stages[2].error).toMatchObject({
      category: "model_unavailable",
      stage: "takeoff_plan",
    });
    // Smoke call per stage whose model is available (index, legend, devices).
    expect(create).toHaveBeenCalledTimes(3);
  });
  it("checks all three stages and a real PDF-shaped Messages call", async () => {
    const r = await ai.checkTakeoffAi({ force: true });
    expect(r.ok).toBe(true);
    expect(r.stages.map((s) => s.key)).toEqual([
      "takeoff_index",
      "takeoff_legend",
      "takeoff_plan",
      "takeoff_devices",
    ]);
    expect(
      create.mock.calls[0][0].messages[0].content[0].source.media_type,
    ).toBe("application/pdf");
    expect(retrieve).toHaveBeenCalledWith("test-model");
  });
  it("listing alone never proves PDF usability", async () => {
    create.mockRejectedValue({ status: 403 });
    expect((await ai.checkTakeoffAi()).ok).toBe(false);
  });
  it("a wrong PDF answer fails the smoke check", async () => {
    create.mockResolvedValue(reply('{"sheet":"wrong"}'));
    expect((await ai.checkTakeoffAi()).ok).toBe(false);
  });
  it("missing key sends nothing", async () => {
    vi.stubEnv("AIS_ANTHROPIC_API_KEY", "");
    expect((await ai.checkTakeoffAi()).error?.category).toBe("key_missing");
    expect(create).not.toHaveBeenCalled();
  });
  it("changed model invalidates validation and extraction fingerprints", async () => {
    const before = await ai.promptFingerprint("takeoff_plan");
    await ai.checkTakeoffAi();
    prompt.model = "replacement-model";
    const after = await ai.promptFingerprint("takeoff_plan");
    await ai.checkTakeoffAi();
    expect(before.hash).not.toBe(after.hash);
    expect(retrieve).toHaveBeenCalledWith("replacement-model");
  });
});

describe("honest run outcomes", () => {
  const failed = {
    indexStatus: "failed",
    legendStatus: "blocked",
    planStatus: "blocked",
  };
  const done = {
    indexStatus: "done",
    legendStatus: "skipped",
    planStatus: "done",
  };
  it("all 16 sheets failed is not partial or completed", () => {
    const sheets = Array.from({ length: 16 }, () => failed);
    expect(decideRunOutcome(sheets)).toMatchObject({
      status: "failed",
      build: false,
    });
    expect(stageCounts(sheets)).toMatchObject({
      done: 0,
      failed: 16,
      blocked: 32,
      pct: 0,
    });
  });
  it("some successful analysis with failures is partial", () => {
    expect(decideRunOutcome([done, failed]).status).toBe("partial");
  });
  it("successfully analysed with no applicable items is not a failure", () => {
    expect(decideRunOutcome([{ ...done, planStatus: "skipped" }]).status).toBe(
      "ready",
    );
  });
});
