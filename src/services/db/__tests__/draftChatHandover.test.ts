/**
 * src/services/db/__tests__/draftChatHandover.test.ts
 *
 * The form's chat has to survive the draft becoming a project.
 *
 * ## Why this test exists
 *
 * A conversation on an unsaved form is keyed to the draft, because there is
 * nothing else to key it to. Pressing "Create Project" deletes that draft. So
 * without a deliberate hand-over, the estimator watches the chat they were
 * just having — the one that got the exit signs onto the sheet — empty itself
 * at the exact moment their work becomes real.
 *
 * `adoptDraftChat` was written to do that hand-over and then went uncalled: it
 * existed, it was correct, and nothing invoked it, which is indistinguishable
 * from it not existing. This is a source-reading guard rather than a
 * behavioural test because the failure mode is a missing call, and a missing
 * call is exactly what a mocked unit test cannot see.
 */

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const read = (...parts: string[]) =>
  readFileSync(join(process.cwd(), "src", ...parts), "utf8");

const INTAKE = read("services", "db", "projectIntakeService.ts");
const CHAT = read("services", "db", "lumenChatService.ts");
const FORM = read("routes", "_protected", "new-quote.tsx");

describe("a draft's chat follows it to the project", () => {
  it("still has something to do the hand-over", () => {
    expect(CHAT).toContain("export async function adoptDraftChat");
  });

  it("re-keys only that draft's own sheet conversation", () => {
    // Keying by draft alone would drag another surface's messages across;
    // omitting the null check would leave a re-keyed row matching both the
    // draft and the project, so it would appear in two conversations.
    const body = CHAT.slice(
      CHAT.indexOf("export async function adoptDraftChat"),
    );
    expect(body).toContain('eq(lumenMessages.surface, "sheet")');
    expect(body).toContain("eq(lumenMessages.draftId, input.draftId)");
    expect(body).toContain("isNull(lumenMessages.projectId)");
  });

  it("is actually called when a draft becomes a project", () => {
    expect(INTAKE).toContain("adoptDraftChat");
    expect(INTAKE).toMatch(/adoptDraftChat\(\s*\{[^}]*draftId/);
  });

  it("is given the draft id by the form", () => {
    // The service can only carry the chat over if the form tells it which
    // draft this was. `draftId` on the payload is that, and nothing else.
    expect(INTAKE).toMatch(/draftId\?:\s*number \| null;/);
    expect(FORM).toMatch(/^\s*draftId,$/m);
  });

  it("never loses the project because the chat could not follow", () => {
    // Losing a conversation is a pity. Losing the project the estimator
    // just spent an hour on, because of a conversation, is not survivable.
    const body = CHAT.slice(
      CHAT.indexOf("export async function adoptDraftChat"),
    );
    expect(body).toContain("try {");
    expect(body).toContain("catch");
  });
});
