import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const src = readFileSync(
  join(process.cwd(), "src/services/db/quickQuoteService.ts"),
  "utf8",
);
const fns = src.split(/export const /).slice(1);

describe("Quick Quote drafts are private to their owner", () => {
  it("has the five server functions", () => {
    expect(fns.map((f) => f.split(" ")[0])).toEqual([
      "saveQuickQuoteDraft",
      "listQuickQuoteDrafts",
      "getQuickQuoteDraft",
      "deleteQuickQuoteDraft",
      "startQuickQuoteFromLumen",
    ]);
  });
  it.each(
    fns.map((f) => [f.split(" ")[0], f]),
  )("%s resolves the owner and filters by it", (_n, body) => {
    expect(body).toContain("requireResearchOwner(");
    expect(body).toMatch(/ownerKey/);
  });
  it("deduplicates repeated saves on (owner, clientRequestId)", () => {
    const helper = readFileSync(
      join(process.cwd(), "src/server/quickQuoteDrafts.ts"),
      "utf8",
    );
    expect(helper).toContain("onConflictDoUpdate");
    expect(helper).toMatch(/eq\(quickQuoteDrafts\.ownerKey, owner\.ownerKey\)/);
    const schema = readFileSync(
      join(process.cwd(), "src/server/db/schema.ts"),
      "utf8",
    );
    expect(schema).toMatch(
      /uniqueIndex\("quick_quote_drafts_owner_client_idx"\)/,
    );
  });
  it("never touches New Project drafts", () => {
    expect(src).not.toContain("projectDrafts");
  });
});
