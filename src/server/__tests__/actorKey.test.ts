// @vitest-environment node
import { describe, expect, it, vi } from "vitest";

vi.mock("@tanstack/react-start/server", () => ({ getCookie: () => null }));

const { actorKeyOf } = await import("@/server/viewer");

describe("actorKeyOf — stable attribution without inventing identities", () => {
  it("prefers the lower-cased email", () => {
    expect(actorKeyOf({ email: "A@Example.test", subjectId: "42" })).toBe(
      "a@example.test",
    );
  });
  it("falls back to the platform subject id when no email exists", () => {
    expect(actorKeyOf({ email: null, subjectId: "42" })).toBe("subject:42");
  });
  it("distinct subjects give distinct keys", () => {
    expect(actorKeyOf({ subjectId: "1" })).not.toBe(
      actorKeyOf({ subjectId: "2" }),
    );
  });
  it("reports unknown (null) rather than a guessed name", () => {
    expect(actorKeyOf({ email: null, subjectId: null })).toBeNull();
  });
});
