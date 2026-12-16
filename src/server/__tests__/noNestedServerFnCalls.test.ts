/**
 * Guards the "Server function info not found" regression: server code must
 * call the server-only extraction core, never import the createServerFn
 * wrapper (whose server-side copy is an unregistered RPC stub in builds).
 * vitest mocks createServerFn, so this is checked on the source text.
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const read = (p: string) =>
  readFileSync(resolve(__dirname, "../../..", p), "utf8");

describe("Quick Quote extraction is not a nested server-function call", () => {
  for (const file of [
    "src/server/lumenDraftCore.ts",
    "src/services/db/lumenDraftService.ts",
  ]) {
    it(`${file} uses extractQuickQuoteCore`, () => {
      const src = read(file);
      expect(src).not.toMatch(/services\/ai\/quickQuoteExtract["']/);
      expect(src).toMatch(/extractQuickQuoteCore\(/);
    });
  }

  it("the wrapper is thin and delegates to the core", () => {
    const src = read("src/services/ai/quickQuoteExtract.ts");
    expect(src).toMatch(/createServerFn\(\{ method: "POST" \}\)/);
    expect(src).toMatch(/\.inputValidator\(/);
    expect(src).toMatch(/extractQuickQuoteCore\(data\)/);
    expect(src).not.toMatch(/anthropic|getDb|AIS_ANTHROPIC_API_KEY/i);
  });
});
