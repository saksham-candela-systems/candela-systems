import { describe, it, expect } from "vitest";
import {
  DEFAULT_DOCUMENT_SETTINGS,
  DOCUMENT_TOGGLES,
  childToggles,
  documentAiOffReason,
  isDocumentFeatureOn,
  resolveDocumentSettings,
  rootToggles,
  type DocumentSettings,
} from "@/lib/documentSettings";

const on: DocumentSettings = {
  documentAiEnabled: true,
  manualAnalysisEnabled: true,
  autoAnalyzeDocuments: true,
};

describe("DOCUMENT_TOGGLES", () => {
  it("declares every switch once, with wording for the settings card", () => {
    const keys = DOCUMENT_TOGGLES.map((t) => t.key);
    expect(new Set(keys).size).toBe(keys.length);
    for (const t of DOCUMENT_TOGGLES) {
      expect(t.label.length).toBeGreaterThan(0);
      expect(t.description.length).toBeGreaterThan(20);
    }
  });

  it("only depends on switches that exist", () => {
    const keys = new Set(DOCUMENT_TOGGLES.map((t) => t.key));
    for (const t of DOCUMENT_TOGGLES) {
      if (t.dependsOn) expect(keys.has(t.dependsOn)).toBe(true);
    }
  });

  it("has exactly one master, with the rest hanging off it", () => {
    expect(rootToggles().map((t) => t.key)).toEqual(["documentAiEnabled"]);
    expect(childToggles("documentAiEnabled").map((t) => t.key)).toEqual([
      "manualAnalysisEnabled",
      "autoAnalyzeDocuments",
    ]);
  });

  it("ships with reading available but nothing automatic", () => {
    expect(DEFAULT_DOCUMENT_SETTINGS).toEqual({
      documentAiEnabled: true,
      manualAnalysisEnabled: true,
      autoAnalyzeDocuments: false,
    });
  });
});

describe("isDocumentFeatureOn", () => {
  it("reads a switch that is on", () => {
    expect(isDocumentFeatureOn(on, "manualAnalysisEnabled")).toBe(true);
    expect(isDocumentFeatureOn(on, "autoAnalyzeDocuments")).toBe(true);
  });

  it("treats every sub-switch as off while the master is off", () => {
    const masterOff: DocumentSettings = { ...on, documentAiEnabled: false };
    expect(isDocumentFeatureOn(masterOff, "documentAiEnabled")).toBe(false);
    expect(isDocumentFeatureOn(masterOff, "manualAnalysisEnabled")).toBe(false);
    expect(isDocumentFeatureOn(masterOff, "autoAnalyzeDocuments")).toBe(false);
  });

  it("leaves the sub-switches' own values intact, so turning the master back on restores them", () => {
    const chosen: DocumentSettings = {
      documentAiEnabled: false,
      manualAnalysisEnabled: false,
      autoAnalyzeDocuments: true,
    };
    // Off while the master is off…
    expect(isDocumentFeatureOn(chosen, "autoAnalyzeDocuments")).toBe(false);
    // …and exactly as chosen once it's back on.
    const restored = { ...chosen, documentAiEnabled: true };
    expect(isDocumentFeatureOn(restored, "autoAnalyzeDocuments")).toBe(true);
    expect(isDocumentFeatureOn(restored, "manualAnalysisEnabled")).toBe(false);
  });

  it("falls back to the defaults when there are no settings at all", () => {
    expect(isDocumentFeatureOn(null, "documentAiEnabled")).toBe(true);
    expect(isDocumentFeatureOn(undefined, "autoAnalyzeDocuments")).toBe(false);
  });
});

describe("resolveDocumentSettings", () => {
  it("takes the defaults for a row saved before a switch existed", () => {
    // An older `pricing_settings` row has none of these columns.
    expect(resolveDocumentSettings({})).toEqual(DEFAULT_DOCUMENT_SETTINGS);
    expect(resolveDocumentSettings(null)).toEqual(DEFAULT_DOCUMENT_SETTINGS);
  });

  it("reads stored values and ignores nulls", () => {
    expect(
      resolveDocumentSettings({
        documentAiEnabled: false,
        autoAnalyzeDocuments: null,
      }),
    ).toEqual({
      documentAiEnabled: false,
      manualAnalysisEnabled: true,
      autoAnalyzeDocuments: false,
    });
  });
});

describe("documentAiOffReason", () => {
  it("says nothing when the requested mode is available", () => {
    expect(documentAiOffReason(on, "manual")).toBeNull();
    expect(documentAiOffReason(on, "auto")).toBeNull();
  });

  it("blames the master switch first", () => {
    const off: DocumentSettings = { ...on, documentAiEnabled: false };
    expect(documentAiOffReason(off, "manual")).toMatch(
      /AI document reading is switched off/,
    );
    expect(documentAiOffReason(off, "auto")).toMatch(
      /AI document reading is switched off/,
    );
  });

  it("names the specific switch when the master is on", () => {
    expect(
      documentAiOffReason({ ...on, manualAnalysisEnabled: false }, "manual"),
    ).toMatch(/on demand is switched off/);
    expect(
      documentAiOffReason({ ...on, autoAnalyzeDocuments: false }, "auto"),
    ).toMatch(/aren't read automatically/);
  });

  it("tells the reader where to change it", () => {
    const off: DocumentSettings = { ...on, documentAiEnabled: false };
    expect(documentAiOffReason(off, "manual")).toMatch(/Settings/);
  });
});
