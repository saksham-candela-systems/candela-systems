import { beforeEach, expect, it, vi } from "vitest";
import * as schema from "@/server/db/schema";
import { FakeDb } from "./fakeDb";
import { getDb } from "@/lib/db";
const state = vi.hoisted(() => ({ db: null as unknown }));
vi.mock("@/lib/db", () => ({ getDb: async () => state.db }));
vi.mock("@/server/viewer", () => ({
  requireViewer: async () => ({ name: "Tester", email: null }),
}));
vi.mock("drizzle-orm", async (original) => ({
  ...(await original<typeof import("drizzle-orm")>()),
  ...(await import("./fakeSql")),
}));
const { loadPrompt } = await import("@/services/ai/promptLoader");
const { PROMPT_DEFAULTS, TAKEOFF_STAGE_MODEL } = await import(
  "@/services/db/promptConfigService"
);
const { updateRetiredTakeoffModels } = await import(
  "@/services/db/takeoffService"
);
let db: FakeDb;
beforeEach(async () => {
  db = new FakeDb({ promptConfigs: schema.promptConfigs });
  state.db = db;
  expect(await getDb()).toBe(db);
});
function seed(key: string, customized: boolean, model = "claude-sonnet-4-5") {
  db.seed(schema.promptConfigs, [
    {
      id: db.all(schema.promptConfigs).length + 1,
      key,
      model,
      isCustomized: customized,
      isActive: true,
      content: "MY PRIVATE CUSTOM PROMPT",
      maxTokens: 4321,
    },
  ]);
}
it("changes only the retired takeoff model, keeping customized text and tokens", async () => {
  seed("takeoff_index", true);
  seed("takeoff_legend", true);
  seed("takeoff_plan", true, "deliberate-other-choice");
  seed("lumen_chat", true);
  const result = await updateRetiredTakeoffModels();
  expect(result.changes).toHaveLength(2);
  const rows = db.all(schema.promptConfigs);
  expect(rows[0]).toMatchObject({
    model: TAKEOFF_STAGE_MODEL,
    content: "MY PRIVATE CUSTOM PROMPT",
    maxTokens: 4321,
    isCustomized: true,
  });
  expect(rows[2].model).toBe("deliberate-other-choice");
  expect(rows[3].model).toBe("claude-sonnet-4-5");
  expect((await loadPrompt("takeoff_index")).source).toBe("saved_override");
});
it("synchronizes uncustomized seeds with defaults", async () => {
  seed("takeoff_index", false);
  const prompt = await loadPrompt("takeoff_index");
  const { model, content, maxTokens } = PROMPT_DEFAULTS.takeoff_index;
  expect(prompt).toEqual({ model, content, maxTokens, source: "default" });
  expect(db.all(schema.promptConfigs)[0]).toMatchObject({
    model,
    content,
    maxTokens,
    isCustomized: false,
  });
});
