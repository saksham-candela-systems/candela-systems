/**
 * src/services/db/__tests__/projectDeletion.test.ts
 *
 * Deleting a project that has been talked to, and deleting a draft that has.
 *
 * ## The defect
 *
 * The form's chat writes `lumen_messages` with a `project_id` set and a
 * `quote_id` of NULL. `deleteProject` removed those rows BY QUOTE ID only, so
 * it never touched them — and since migration 0031 made `project_id` a real
 * foreign key with ON DELETE NO ACTION, the final `DELETE FROM projects` then
 * failed. Neon's HTTP driver has no interactive transactions, so nothing rolls
 * back: the quotes, line items, approvals and snapshots were already gone. The
 * result was a project row with no quote, which will not open and cannot be
 * deleted from the projects list either.
 *
 * ## Why it is tested two ways
 *
 * The in-memory store below has no foreign keys, so it cannot reproduce the
 * constraint violation — what it CAN prove is that every dependent row is gone
 * afterwards, and that a delete run twice is safe (which is what the error
 * message promises). The ordering and the FK itself are checked by reading the
 * source and the migration, because "the project row goes last" and "the
 * constraint cascades" are both statements about text, not behaviour.
 */

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";

const holder = vi.hoisted(() => ({ db: null as unknown }));

vi.mock("@/lib/db", () => ({ getDb: async () => holder.db }));
vi.mock("@/server/viewer", () => ({
  requireViewer: async () => ({
    authenticated: true,
    name: "Dana Reyes",
    email: "d@example.com",
  }),
}));
vi.mock("@/server/currentUser", () => ({
  getCurrentUser: async () => ({
    ownerKey: "d@example.com",
    name: "Dana Reyes",
  }),
}));
vi.mock("drizzle-orm", async (importOriginal) => {
  const actual = await importOriginal<typeof import("drizzle-orm")>();
  const stubs = await import("./fakeSql");
  return { ...actual, ...stubs };
});

await import("@/lib/db");

const { FakeDb } = await import("./fakeDb");
const schema = await import("@/server/db/schema");
const { deleteProject } = await import("@/services/db/projectService");
const { deleteDraft } = await import("@/services/db/draftService");

const read = (...parts: string[]) =>
  readFileSync(join(process.cwd(), "src", ...parts), "utf8");

let db: InstanceType<typeof FakeDb>;

function seed(): void {
  db = new FakeDb({
    projects: schema.projects,
    quotes: schema.quotes,
    lineItems: schema.lineItems,
    approvals: schema.approvals,
    quoteSnapshots: schema.quoteSnapshots,
    lumenMessages: schema.lumenMessages,
    files: schema.files,
    analysisJobs: schema.analysisJobs,
    takeoffRuns: schema.takeoffRuns,
    aiSuggestions: schema.aiSuggestions,
    projectDrafts: schema.projectDrafts,
  });
  holder.db = db;

  db.seed(schema.projects, [
    {
      id: 1,
      referenceCode: "IL-0001",
      name: "Wacker Dr Retrofit",
      customer: "Acme",
      address: "100 N Wacker",
      city: "Chicago",
      state: "IL",
      model: "turnkey",
      status: "new",
      additionalItems: "[]",
      sheetRevision: 1,
      projectedRevision: 1,
    },
  ]);
  db.seed(schema.quotes, [
    { id: 1, projectId: 1, quoteNumber: "Q-00001", customColumns: "[]" },
  ]);
  db.seed(schema.lineItems, [
    {
      id: 10,
      quoteId: 1,
      kind: "fixture",
      description: "2x4 Troffer",
      qty: 10,
      customFields: "{}",
    },
  ]);
  db.seed(schema.approvals, [{ id: 1, quoteId: 1, status: "pending" }]);
  db.seed(schema.quoteSnapshots, [
    { id: 1, quoteId: 1, version: 1, lineItemsJson: "[]" },
  ]);
  db.seed(schema.files, [
    { id: 1, projectId: 1, filename: "audit.csv", type: "audit", size: 10 },
  ]);
  db.seed(schema.analysisJobs, [{ id: 1, projectId: 1, fileId: 1 }]);
  db.seed(schema.aiSuggestions, [{ id: 1, projectId: 1 }]);
  db.seed(schema.lumenMessages, [
    // The proposal chat, on the quote — always had a quote id.
    {
      id: 1,
      surface: "proposal",
      quoteId: 1,
      projectId: null,
      draftId: null,
      role: "user",
      content: "why is the total so high?",
    },
    // The FORM chat, on the project. `quote_id` is null, which is exactly
    // why deleting by quote id missed it.
    {
      id: 2,
      surface: "sheet",
      quoteId: null,
      projectId: 1,
      draftId: 7,
      role: "user",
      content: "add 12 exit signs",
    },
    {
      id: 3,
      surface: "sheet",
      quoteId: null,
      projectId: 1,
      draftId: 7,
      role: "assistant",
      content: "added",
    },
    // Another project's conversation, which must survive.
    {
      id: 4,
      surface: "sheet",
      quoteId: null,
      projectId: 2,
      draftId: null,
      role: "user",
      content: "different project",
    },
  ]);
}

describe("deleting a project whose form chat has been used", () => {
  beforeEach(() => {
    seed();
  });

  it("succeeds and leaves no rows behind", async () => {
    await deleteProject({ data: 1 });

    expect(db.all(schema.projects)).toEqual([]);
    expect(db.all(schema.quotes)).toEqual([]);
    expect(db.all(schema.lineItems)).toEqual([]);
    expect(db.all(schema.approvals)).toEqual([]);
    expect(db.all(schema.quoteSnapshots)).toEqual([]);
    expect(db.all(schema.files)).toEqual([]);
    expect(db.all(schema.analysisJobs)).toEqual([]);

    // The form chat — the rows that used to be left behind and abort the
    // whole delete on their foreign key.
    const chat = db.all(schema.lumenMessages);
    expect(chat.map((row) => Number(row.id))).toEqual([4]);
  });

  it("keeps the AI suggestion, unlinked", async () => {
    await deleteProject({ data: 1 });

    // Training data stands on its own: what the AI proposed and what a human
    // submitted are stored inline, so deleting a project must not erase it.
    const suggestions = db.all(schema.aiSuggestions);
    expect(suggestions).toHaveLength(1);
    expect(suggestions[0].projectId).toBeNull();
  });

  it("can be run again safely", async () => {
    await deleteProject({ data: 1 });
    // What the failure message promises: "deleting it again is safe and will
    // finish the job". A project left half-deleted is the state this whole
    // change exists to stop, and retrying has to be the way out of it.
    await expect(deleteProject({ data: 1 })).resolves.toBeUndefined();
  });

  it("says what state the project was left in when a step fails", async () => {
    // Fail on the `files` delete, i.e. after several destructive statements.
    const real = db.delete.bind(db);
    db.delete = ((table: Parameters<typeof real>[0]) => {
      if (table === schema.files) throw new Error("connection reset");
      return real(table);
    }) as typeof db.delete;

    await expect(deleteProject({ data: 1 })).rejects.toThrow(
      /still exists.*already been removed.*Deleting it again is safe/s,
    );
    // And it really did stop before the project row, rather than reporting a
    // half-finished delete it had in fact completed.
    expect(db.all(schema.projects)).toHaveLength(1);
  });
});

describe("the delete order, read off the source", () => {
  const SOURCE = read("services", "db", "projectService.ts");
  const body = SOURCE.slice(SOURCE.indexOf("export const deleteProject"));

  it("removes the form chat by project id, before anything else", () => {
    const byProject = body.indexOf("eq(lumenMessages.projectId, id)");
    expect(byProject).toBeGreaterThan(-1);

    // Every other destructive statement comes after it.
    for (const later of [
      "delete(approvals)",
      "delete(quoteSnapshots)",
      "delete(lineItems)",
      "delete(quotes)",
      "delete(files)",
      "delete(projects)",
    ]) {
      expect(body.indexOf(later), later).toBeGreaterThan(byProject);
    }
  });

  it("removes the project row last", () => {
    const project = body.indexOf("delete(projects)");
    for (const earlier of [
      "delete(lumenMessages)",
      "delete(approvals)",
      "delete(quoteSnapshots)",
      "delete(lineItems)",
      "delete(quotes)",
      "delete(analysisJobs)",
      "delete(files)",
    ]) {
      expect(body.indexOf(earlier), earlier).toBeLessThan(project);
    }
  });

  it("does not report a failure as something to simply retry", () => {
    // "Please try again" with the cause discarded is how the original
    // half-finished delete looked like a transient glitch for weeks.
    expect(body).not.toContain("Please try again.");
    expect(body).toContain("It still exists");
  });
});

describe("the foreign key itself", () => {
  const migration = readFileSync(
    join(
      process.cwd(),
      "src",
      "server",
      "db",
      "migrations",
      "0032_yummy_zodiak.sql",
    ),
    "utf8",
  );

  it("cascades, so no other path can hit the same wall", () => {
    expect(migration).toContain("lumen_messages_project_id_projects_id_fk");
    expect(migration).toMatch(/ON DELETE cascade/i);
  });

  it("is what the schema declares too", () => {
    const schemaSource = read("server", "db", "schema.ts");
    const table = schemaSource.slice(
      schemaSource.indexOf('pgTable("lumen_messages"'),
    );
    expect(table.slice(0, table.indexOf("});"))).toMatch(
      /projectId:[\s\S]*onDelete: "cascade"/,
    );
  });
});

describe("deleting a draft that had a conversation", () => {
  beforeEach(() => {
    seed();
    db.seed(schema.projectDrafts, [
      {
        id: 7,
        ownerKey: "d@example.com",
        ownerName: "Dana Reyes",
        title: "Unfinished",
        payload: JSON.stringify({ attachedFiles: [] }),
        payloadVersion: 3,
      },
    ]);
    db.seed(schema.lumenMessages, [
      // This draft's own conversation: keyed to the draft, no project yet.
      {
        id: 5,
        surface: "sheet",
        quoteId: null,
        projectId: null,
        draftId: 7,
        role: "user",
        content: "price a relamp",
      },
      // A different draft's, which must survive.
      {
        id: 6,
        surface: "sheet",
        quoteId: null,
        projectId: null,
        draftId: 8,
        role: "user",
        content: "someone else's",
      },
    ]);
  });

  it("takes its messages with it", async () => {
    const result = await deleteDraft({ data: { id: 7 } });
    expect(result.deleted).toBe(true);

    const chat = db.all(schema.lumenMessages).map((row) => Number(row.id));
    expect(chat).not.toContain(5);
    expect(chat).toContain(6);
  });

  it("leaves a conversation already adopted by a project alone", async () => {
    // Rows 2 and 3 carry the same `draft_id` because `adoptDraftChat` re-keys
    // in place. They belong to the project now, and deleting the draft they
    // came from must not take the project's chat history with it.
    await deleteDraft({ data: { id: 7 } });

    const chat = db.all(schema.lumenMessages).map((row) => Number(row.id));
    expect(chat).toContain(2);
    expect(chat).toContain(3);
  });
});
