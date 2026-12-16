import { describe, it, expect, beforeEach, afterEach } from "vitest";
import {
  StorageUnavailableError,
  storageConfigured,
  storeUploadedFile,
} from "@/server/storageHealth";

const S3_VARS = [
  "S3_REGION",
  "S3_ENDPOINT",
  "S3_BUCKET",
  "S3_ACCESS_KEY",
  "S3_SECRET_KEY",
  "S3_PREFIX",
] as const;

let saved: Record<string, string | undefined>;

beforeEach(() => {
  saved = Object.fromEntries(S3_VARS.map((k) => [k, process.env[k]]));
});

afterEach(() => {
  for (const k of S3_VARS) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
});

function clearStorageEnv() {
  for (const k of S3_VARS) delete process.env[k];
}

describe("storageConfigured", () => {
  it("is false when the environment is missing", () => {
    clearStorageEnv();
    expect(storageConfigured()).toBe(false);
  });

  it("needs every part, not just some", () => {
    clearStorageEnv();
    process.env.S3_REGION = "us-east-1";
    process.env.S3_BUCKET = "b";
    expect(storageConfigured()).toBe(false);
    process.env.S3_ACCESS_KEY = "a";
    process.env.S3_SECRET_KEY = "s";
    expect(storageConfigured()).toBe(false);
    process.env.S3_PREFIX = "p";
    expect(storageConfigured()).toBe(true);
  });
});

describe("storeUploadedFile", () => {
  it("refuses rather than pretending, when storage isn't set up", async () => {
    clearStorageEnv();
    // This is the whole point: the old code swallowed this and inserted a row
    // with no content, which is how a document becomes permanently
    // un-openable with no explanation.
    await expect(
      storeUploadedFile("uploads/1/x.csv", Buffer.from("a,b"), "text/csv", "t"),
    ).rejects.toBeInstanceOf(StorageUnavailableError);
  });

  it("says storage isn't set up, in words worth showing a user", async () => {
    clearStorageEnv();
    try {
      await storeUploadedFile(
        "uploads/1/x.csv",
        Buffer.from("a"),
        "text/csv",
        "t",
      );
      throw new Error("should have thrown");
    } catch (err) {
      expect(err).toBeInstanceOf(StorageUnavailableError);
      const e = err as StorageUnavailableError;
      expect(e.notConfigured).toBe(true);
      expect(e.message).toMatch(/storage isn't set up/i);
      // No stack traces or SDK jargon in something the estimator reads.
      expect(e.message).not.toMatch(/undefined|null|Error:/);
    }
  });

  it("distinguishes 'not set up' from 'set up but failing'", async () => {
    clearStorageEnv();
    // Configured, but pointing nowhere usable — the write must fail as a
    // *failure*, not as "not configured", because the fix is different.
    process.env.S3_REGION = "us-east-1";
    process.env.S3_BUCKET = "definitely-not-a-real-bucket-xyz";
    process.env.S3_ACCESS_KEY = "AKIAINVALID";
    process.env.S3_SECRET_KEY = "invalid";
    process.env.S3_PREFIX = "test";
    process.env.S3_ENDPOINT = "http://127.0.0.1:1"; // nothing listening

    try {
      await storeUploadedFile(
        "uploads/1/x.csv",
        Buffer.from("a"),
        "text/csv",
        "t",
      );
      throw new Error("should have thrown");
    } catch (err) {
      expect(err).toBeInstanceOf(StorageUnavailableError);
      expect((err as StorageUnavailableError).notConfigured).toBe(false);
    }
  }, 30000);
});
