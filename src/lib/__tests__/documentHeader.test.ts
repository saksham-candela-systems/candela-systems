import { describe, expect, it } from "vitest";
import {
  DEFAULT_HEADER_FIELDS,
  DEFAULT_HEADER_LAYOUT,
  HEADER_FIELD_IDS,
  HEADER_LOGO_ROLE,
  HEADER_SLOTS,
  MAX_BLOCKS_PER_SLOT,
  MAX_HEADER_FIELDS,
  defaultHeaderFields,
  defaultHeaderLayout,
  describeHeaderFields,
  effectiveHeaderDocument,
  effectiveHeaderFields,
  hasHeaderOverride,
  headerAssetSlot,
  isDefaultHeaderFields,
  isDefaultHeaderLayout,
  moveHeaderField,
  newHeaderFieldId,
  parseHeaderDocument,
  parseHeaderFields,
  parseHeaderLayout,
  resolveHeaderFields,
  resolveHeaderLayout,
  serializeHeaderFields,
  setHeaderAssetSlot,
  type HeaderField,
  type HeaderLayout,
} from "@/lib/documentHeader";

/** The estimator on Estimate 8703 — a person, not a shared mailbox. */
const CONTEXT = {
  estimatorEmail: "florita@candelasystems.com",
  estimatorName: "Florita Ramirez",
  quoteNumber: "8703",
  customer: "Sanyam Nahta",
};

describe("the default header", () => {
  it("prints exactly the six lines the real estimate uses, in order", () => {
    const lines = resolveHeaderFields(defaultHeaderFields(), CONTEXT);
    expect(lines.map((l) => l.text)).toEqual([
      "Candela Systems",
      "4555 N. Elston Avenue",
      "Chicago, IL 60630",
      "(773) 794-1150",
      "florita@candelasystems.com",
      "www.candelasystems.com",
    ]);
  });

  it("has no line for the dead estimating@ mailbox, and no fallback to it", () => {
    // The whole point: `company_email` is the From address for sent mail and
    // is not part of the document, so nobody has to delete it.
    const serialized = serializeHeaderFields(defaultHeaderFields());
    expect(serialized).not.toContain("estimating@");
    expect(serialized).not.toContain("companyEmail");

    // With no estimator email there is simply no email line — the old
    // behaviour substituted the shared mailbox here.
    const lines = resolveHeaderFields(defaultHeaderFields(), {});
    expect(lines.map((l) => l.text)).toEqual([
      "Candela Systems",
      "4555 N. Elston Avenue",
      "Chicago, IL 60630",
      "(773) 794-1150",
      "www.candelasystems.com",
    ]);
  });

  it("reads the email from the quote through a token, not a fixed column", () => {
    const email = DEFAULT_HEADER_FIELDS.find(
      (f) => f.id === HEADER_FIELD_IDS.estimatorEmail,
    );
    expect(email?.kind).toBe("token");
    expect(email?.value).toBe("{{estimator.email}}");
  });
});

describe("resolving lines", () => {
  const field = (patch: Partial<HeaderField>): HeaderField => ({
    id: "f1",
    label: "Line",
    value: "",
    visible: true,
    kind: "text",
    ...patch,
  });

  it("drops a token line when the quote has no value for it", () => {
    const fields = [
      field({ id: "a", value: "Candela Systems" }),
      field({ id: "b", kind: "token", value: "{{estimator.email}}" }),
      field({ id: "c", value: "www.candelasystems.com" }),
    ];
    // A quote created before the estimator email was captured: the line is
    // not printed at all, so there is no empty row and no gap.
    expect(resolveHeaderFields(fields, {}).map((l) => l.id)).toEqual([
      "a",
      "c",
    ]);
    expect(
      resolveHeaderFields(fields, { estimatorEmail: "a@b.com" }).map(
        (l) => l.id,
      ),
    ).toEqual(["a", "b", "c"]);
  });

  it("treats a blank value, a hidden row and a deleted row identically", () => {
    const blank = resolveHeaderFields([
      field({ id: "a", value: "Candela Systems" }),
      field({ id: "b", value: "   " }),
    ]);
    const hidden = resolveHeaderFields([
      field({ id: "a", value: "Candela Systems" }),
      field({ id: "b", value: "(773) 794-1150", visible: false }),
    ]);
    const deleted = resolveHeaderFields([
      field({ id: "a", value: "Candela Systems" }),
    ]);
    expect(blank).toEqual(deleted);
    expect(hidden).toEqual(deleted);
  });

  it("resolves every shipped token", () => {
    const fields = [
      field({ id: "a", kind: "token", value: "{{estimator.name}}" }),
      field({ id: "b", kind: "token", value: "{{estimator.email}}" }),
      field({ id: "c", kind: "token", value: "{{quote.number}}" }),
      field({ id: "d", kind: "token", value: "{{project.customer}}" }),
    ];
    expect(resolveHeaderFields(fields, CONTEXT).map((l) => l.text)).toEqual([
      "Florita Ramirez",
      "florita@candelasystems.com",
      "8703",
      "Sanyam Nahta",
    ]);
  });

  it("resolves a token inside a longer template", () => {
    const lines = resolveHeaderFields(
      [field({ kind: "token", value: "Estimate {{quote.number}}" })],
      CONTEXT,
    );
    expect(lines[0].text).toBe("Estimate 8703");
  });

  it("never prints an unknown token raw", () => {
    const lines = resolveHeaderFields(
      [
        field({ id: "a", kind: "token", value: "{{estimator.fax}}" }),
        field({ id: "b", value: "Candela Systems" }),
      ],
      CONTEXT,
    );
    // Resolves to empty, so the line is dropped — a customer never sees
    // `{{estimator.fax}}` on a quote.
    expect(lines.map((l) => l.id)).toEqual(["b"]);
  });

  it("ignores tokens in a literal text line", () => {
    const lines = resolveHeaderFields(
      [field({ kind: "text", value: "{{estimator.email}}" })],
      CONTEXT,
    );
    expect(lines[0].text).toBe("{{estimator.email}}");
  });

  it("handles no fields at all", () => {
    expect(resolveHeaderFields(null)).toEqual([]);
    expect(resolveHeaderFields(undefined, CONTEXT)).toEqual([]);
    expect(resolveHeaderFields([])).toEqual([]);
  });
});

describe("parse and serialize", () => {
  it("round-trips a reordered list", () => {
    const reordered = moveHeaderField(defaultHeaderFields(), 4, -1);
    expect(reordered.map((f) => f.id)).toEqual([
      HEADER_FIELD_IDS.name,
      HEADER_FIELD_IDS.addressLine1,
      HEADER_FIELD_IDS.addressLine2,
      HEADER_FIELD_IDS.estimatorEmail,
      HEADER_FIELD_IDS.phone,
      HEADER_FIELD_IDS.website,
    ]);

    const parsed = parseHeaderFields(serializeHeaderFields(reordered));
    expect(parsed).toEqual(reordered);
    // And the order is what actually prints.
    expect(resolveHeaderFields(parsed, CONTEXT).map((l) => l.text)).toEqual([
      "Candela Systems",
      "4555 N. Elston Avenue",
      "Chicago, IL 60630",
      "florita@candelasystems.com",
      "(773) 794-1150",
      "www.candelasystems.com",
    ]);
  });

  it("round-trips a renamed row without losing its identity", () => {
    const renamed = defaultHeaderFields().map((f) =>
      f.id === HEADER_FIELD_IDS.phone ? { ...f, label: "Office line" } : f,
    );
    const parsed = parseHeaderFields(serializeHeaderFields(renamed));
    // The id is stable, so a per-quote override keyed to it still matches.
    expect(parsed[3]).toEqual({
      id: HEADER_FIELD_IDS.phone,
      label: "Office line",
      value: "(773) 794-1150",
      visible: true,
      kind: "text",
    });
  });

  it("round-trips an added row", () => {
    const withCell: HeaderField[] = [
      ...defaultHeaderFields(),
      {
        id: newHeaderFieldId(),
        label: "Cell",
        value: "Cell · 847-452-4563",
        visible: true,
        kind: "text",
      },
    ];
    const parsed = parseHeaderFields(serializeHeaderFields(withCell));
    expect(parsed).toHaveLength(7);
    expect(resolveHeaderFields(parsed, CONTEXT).at(-1)?.text).toBe(
      "Cell · 847-452-4563",
    );
  });

  it("falls back to the default for malformed JSON", () => {
    for (const raw of [
      "not json at all",
      "{",
      '{"fields": "nope"}',
      '{"fields": [1, 2, 3]}',
      "[]x",
      "42",
      '"a string"',
      "null",
    ]) {
      expect(parseHeaderFields(raw)).toEqual(DEFAULT_HEADER_FIELDS);
    }
  });

  it("falls back to the default when absent", () => {
    expect(parseHeaderFields(null)).toEqual(DEFAULT_HEADER_FIELDS);
    expect(parseHeaderFields(undefined)).toEqual(DEFAULT_HEADER_FIELDS);
    expect(parseHeaderFields("")).toEqual(DEFAULT_HEADER_FIELDS);
    expect(parseHeaderFields("   ")).toEqual(DEFAULT_HEADER_FIELDS);
  });

  it("reads a bare array as well as the versioned envelope", () => {
    const raw = JSON.stringify([
      { id: "a", label: "Name", value: "Candela Systems", kind: "text" },
    ]);
    expect(parseHeaderFields(raw)).toEqual([
      {
        id: "a",
        label: "Name",
        value: "Candela Systems",
        visible: true,
        kind: "text",
      },
    ]);
  });

  it("repairs partial rows rather than dropping the whole header", () => {
    const raw = JSON.stringify({
      version: 1,
      fields: [
        { label: "Name", value: "Candela Systems" }, // no id, no kind
        { id: "b", value: "Chicago, IL 60630", visible: "yes" }, // bad visible
        { id: "c", kind: "token" }, // no value and no label at all
        "not a row",
      ],
    });
    const parsed = parseHeaderFields(raw);
    expect(parsed).toHaveLength(2);
    expect(parsed[0].id).toBeTruthy();
    expect(parsed[0].kind).toBe("text");
    // Anything other than an explicit `false` shows: for a customer-facing
    // document, visible is the safe direction.
    expect(parsed[1].visible).toBe(true);
  });

  it("keeps an explicitly empty list — every row deleted is a real choice", () => {
    const raw = serializeHeaderFields([]);
    expect(parseHeaderFields(raw)).toEqual([]);
  });

  it("caps the list", () => {
    const many: HeaderField[] = Array.from({ length: 20 }, (_, i) => ({
      id: `f${i}`,
      label: `Line ${i}`,
      value: `Value ${i}`,
      visible: true,
      kind: "text",
    }));
    expect(parseHeaderFields(serializeHeaderFields(many))).toHaveLength(
      MAX_HEADER_FIELDS,
    );
  });

  it("collapses a pasted line break so one row stays one line", () => {
    const raw = JSON.stringify([
      { id: "a", label: "Address", value: "4555 N. Elston\nChicago, IL" },
    ]);
    expect(parseHeaderFields(raw)[0].value).toBe("4555 N. Elston Chicago, IL");
  });

  it("gives duplicated ids fresh ones so the editor can't edit two rows at once", () => {
    const raw = JSON.stringify([
      { id: "same", label: "A", value: "One" },
      { id: "same", label: "B", value: "Two" },
    ]);
    const parsed = parseHeaderFields(raw);
    expect(parsed[0].id).not.toBe(parsed[1].id);
  });
});

describe("workspace default vs per-quote override", () => {
  const workspace = serializeHeaderFields([
    {
      id: "w1",
      label: "Company name",
      value: "Candela Systems",
      visible: true,
      kind: "text",
    },
    {
      id: "w2",
      label: "Phone",
      value: "(773) 794-1150",
      visible: true,
      kind: "text",
    },
  ]);

  it("uses the workspace default when the quote has no override", () => {
    expect(
      resolveHeaderFields(effectiveHeaderFields(workspace, null)).map(
        (l) => l.text,
      ),
    ).toEqual(["Candela Systems", "(773) 794-1150"]);
    expect(hasHeaderOverride(null)).toBe(false);
  });

  it("lets one quote's override win over the workspace default", () => {
    const override = serializeHeaderFields([
      {
        id: "w1",
        label: "Company name",
        value: "Candela Systems",
        visible: true,
        kind: "text",
      },
      {
        id: "q1",
        label: "Estimator email",
        value: "{{estimator.email}}",
        visible: true,
        kind: "token",
      },
    ]);

    expect(
      resolveHeaderFields(
        effectiveHeaderFields(workspace, override),
        CONTEXT,
      ).map((l) => l.text),
    ).toEqual(["Candela Systems", "florita@candelasystems.com"]);
    expect(hasHeaderOverride(override)).toBe(true);

    // Every other quote is untouched.
    expect(
      resolveHeaderFields(effectiveHeaderFields(workspace, null), CONTEXT).map(
        (l) => l.text,
      ),
    ).toEqual(["Candela Systems", "(773) 794-1150"]);
  });

  it("falls back to the workspace header when a quote's override is unreadable", () => {
    expect(
      resolveHeaderFields(effectiveHeaderFields(workspace, "{broken")).map(
        (l) => l.text,
      ),
    ).toEqual(["Candela Systems", "(773) 794-1150"]);
  });

  it("falls back to the standard block when neither is readable", () => {
    expect(effectiveHeaderFields(null, null)).toEqual(DEFAULT_HEADER_FIELDS);
    expect(effectiveHeaderFields("nonsense", "also nonsense")).toEqual(
      DEFAULT_HEADER_FIELDS,
    );
  });
});

describe("helpers the editors use", () => {
  it("moves a row up and down, and refuses to move off either end", () => {
    const fields = defaultHeaderFields();
    expect(moveHeaderField(fields, 0, -1)).toBe(fields);
    expect(moveHeaderField(fields, fields.length - 1, 1)).toBe(fields);
    const moved = moveHeaderField(fields, 0, 1);
    expect(moved.map((f) => f.id).slice(0, 2)).toEqual([
      HEADER_FIELD_IDS.addressLine1,
      HEADER_FIELD_IDS.name,
    ]);
    // Non-destructive: the original list is untouched.
    expect(fields[0].id).toBe(HEADER_FIELD_IDS.name);
  });

  it("knows whether a list is still the standard block", () => {
    expect(isDefaultHeaderFields(defaultHeaderFields())).toBe(true);
    expect(
      isDefaultHeaderFields(moveHeaderField(defaultHeaderFields(), 0, 1)),
    ).toBe(false);
  });

  it("describes a list in plain language", () => {
    const fields = defaultHeaderFields();
    expect(describeHeaderFields(fields)).toBe("6 lines");
    fields[3].visible = false;
    expect(describeHeaderFields(fields)).toBe("5 lines · 1 hidden");
  });

  it("generates unique ids", () => {
    const ids = new Set(Array.from({ length: 50 }, () => newHeaderFieldId()));
    expect(ids.size).toBe(50);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// Slots and blocks
// ─────────────────────────────────────────────────────────────────────────────

describe("the default slot binding", () => {
  it("is today's header: every line on the left, meta on the right", () => {
    const resolved = resolveHeaderLayout(
      defaultHeaderLayout(),
      defaultHeaderFields(),
      CONTEXT,
    );
    expect(resolved.left.map((b) => b.kind)).toEqual(["lines"]);
    expect(resolved.center).toEqual([]);
    expect(resolved.right.map((b) => b.kind)).toEqual(["meta"]);
    const left = resolved.left[0];
    expect(left.kind === "lines" && left.lines.map((l) => l.text)).toEqual([
      "Candela Systems",
      "4555 N. Elston Avenue",
      "Chicago, IL 60630",
      "(773) 794-1150",
      "florita@candelasystems.com",
      "www.candelasystems.com",
    ]);
  });

  it("is what a header stored before slots existed reads as", () => {
    // Version 1: `{version:1, fields:[...]}` with no layout at all.
    const v1 = JSON.stringify({
      version: 1,
      fields: defaultHeaderFields(),
    });
    expect(parseHeaderLayout(v1)).toEqual(DEFAULT_HEADER_LAYOUT);
    expect(parseHeaderDocument(v1).layout).toEqual(DEFAULT_HEADER_LAYOUT);
    expect(isDefaultHeaderLayout(parseHeaderLayout(v1))).toBe(true);
  });

  it("survives a round-trip", () => {
    const raw = serializeHeaderFields(
      defaultHeaderFields(),
      defaultHeaderLayout(),
    );
    expect(parseHeaderLayout(raw)).toEqual(DEFAULT_HEADER_LAYOUT);
    expect(parseHeaderFields(raw)).toEqual(DEFAULT_HEADER_FIELDS);
  });
});

describe("their real letterhead — a logo with a caption under it", () => {
  /** The arrangement on Estimate 8703, as configuration only. */
  const withCaption = () => {
    const fields: HeaderField[] = [
      ...defaultHeaderFields(),
      {
        id: "hf_caption",
        label: "Caption",
        value: "This is not an invoice",
        visible: true,
        kind: "text",
      },
    ];
    const layout: HeaderLayout = {
      left: [{ kind: "fields", fields: null }],
      center: [
        { kind: "asset", role: HEADER_LOGO_ROLE },
        { kind: "fields", fields: ["hf_caption"] },
      ],
      right: [{ kind: "meta" }],
    };
    return { fields, layout };
  };

  it("puts the mark and its caption in the centre, in that order", () => {
    const { fields, layout } = withCaption();
    const resolved = resolveHeaderLayout(layout, fields, CONTEXT, {
      hasAsset: () => true,
    });
    expect(resolved.center.map((b) => b.kind)).toEqual(["asset", "lines"]);
    const caption = resolved.center[1];
    expect(caption.kind === "lines" && caption.lines[0].text).toBe(
      "This is not an invoice",
    );
  });

  it("keeps the caption out of the left block — a line belongs to one place", () => {
    const { fields, layout } = withCaption();
    const resolved = resolveHeaderLayout(layout, fields, CONTEXT, {
      hasAsset: () => true,
    });
    const left = resolved.left[0];
    const text =
      left.kind === "lines" ? left.lines.map((l) => l.text).join(" ") : "";
    expect(text).not.toContain("This is not an invoice");
    // Everything else still falls into the catch-all, untouched.
    expect(text).toContain("Candela Systems");
    expect(text).toContain("www.candelasystems.com");
  });

  it("drops the whole centre when the image isn't uploaded but keeps the caption", () => {
    const { fields, layout } = withCaption();
    const resolved = resolveHeaderLayout(layout, fields, CONTEXT, {
      hasAsset: () => false,
    });
    // No asset block, and no gap where it was.
    expect(resolved.center.map((b) => b.kind)).toEqual(["lines"]);
  });

  it("gives a new line added in the editor a place with no extra binding", () => {
    const { fields, layout } = withCaption();
    const extended = [
      ...fields,
      {
        id: "hf_cell",
        label: "Cell",
        value: "Cell · 847-452-4563",
        visible: true,
        kind: "text" as const,
      },
    ];
    const resolved = resolveHeaderLayout(layout, extended, CONTEXT, {
      hasAsset: () => true,
    });
    const left = resolved.left[0];
    expect(left.kind === "lines" && left.lines.map((l) => l.text).at(-1)).toBe(
      "Cell · 847-452-4563",
    );
  });
});

describe("resolving a layout", () => {
  const fields = defaultHeaderFields();

  it("drops a block whose lines all resolve to nothing", () => {
    const layout: HeaderLayout = {
      left: [{ kind: "fields", fields: ["nope"] }],
      center: [],
      right: [{ kind: "meta" }],
    };
    expect(resolveHeaderLayout(layout, fields).left).toEqual([]);
  });

  it("prints the meta column once, however many times it is stored", () => {
    const layout: HeaderLayout = {
      left: [{ kind: "meta" }],
      center: [],
      right: [{ kind: "meta" }],
    };
    const resolved = resolveHeaderLayout(layout, fields);
    expect(resolved.left.map((b) => b.kind)).toEqual(["meta"]);
    expect(resolved.right).toEqual([]);
  });

  it("uses the order the block lists, not the editor's order", () => {
    const layout: HeaderLayout = {
      left: [
        {
          kind: "fields",
          fields: [HEADER_FIELD_IDS.website, HEADER_FIELD_IDS.name],
        },
      ],
      center: [],
      right: [],
    };
    const block = resolveHeaderLayout(layout, fields, CONTEXT).left[0];
    expect(block.kind === "lines" && block.lines.map((l) => l.text)).toEqual([
      "www.candelasystems.com",
      "Candela Systems",
    ]);
  });
});

describe("binding an asset to a slot", () => {
  it("starts unbound", () => {
    expect(headerAssetSlot(defaultHeaderLayout(), HEADER_LOGO_ROLE)).toBeNull();
  });

  it("goes to the top of the slot it is sent to", () => {
    const centered = setHeaderAssetSlot(
      defaultHeaderLayout(),
      HEADER_LOGO_ROLE,
      "center",
    );
    expect(centered.center).toEqual([
      { kind: "asset", role: HEADER_LOGO_ROLE },
    ]);
    expect(headerAssetSlot(centered, HEADER_LOGO_ROLE)).toBe("center");

    // Sent to the right, it sits above the meta column rather than beside it.
    const right = setHeaderAssetSlot(centered, HEADER_LOGO_ROLE, "right");
    expect(right.center).toEqual([]);
    expect(right.right.map((b) => b.kind)).toEqual(["asset", "meta"]);
    expect(headerAssetSlot(right, HEADER_LOGO_ROLE)).toBe("right");
  });

  it("removes it cleanly, back to today's binding", () => {
    const centered = setHeaderAssetSlot(
      defaultHeaderLayout(),
      HEADER_LOGO_ROLE,
      "center",
    );
    const removed = setHeaderAssetSlot(centered, HEADER_LOGO_ROLE, null);
    expect(removed).toEqual(DEFAULT_HEADER_LAYOUT);
    expect(isDefaultHeaderLayout(removed)).toBe(true);
  });

  it("never leaves two copies of the same role", () => {
    let layout = setHeaderAssetSlot(
      defaultHeaderLayout(),
      HEADER_LOGO_ROLE,
      "center",
    );
    layout = setHeaderAssetSlot(layout, HEADER_LOGO_ROLE, "left");
    const count = HEADER_SLOTS.flatMap((s) => layout[s]).filter(
      (b) => b.kind === "asset",
    ).length;
    expect(count).toBe(1);
  });
});

describe("reading a stored layout", () => {
  const centred = serializeHeaderFields(
    defaultHeaderFields(),
    setHeaderAssetSlot(defaultHeaderLayout(), HEADER_LOGO_ROLE, "center"),
  );

  it("round-trips a bound asset", () => {
    expect(parseHeaderLayout(centred).center).toEqual([
      { kind: "asset", role: HEADER_LOGO_ROLE },
    ]);
  });

  it("falls back to today's binding for anything unreadable", () => {
    for (const raw of [
      "not json",
      "{}",
      '{"layout": "left"}',
      '{"layout": []}',
      '{"layout": {"left": "fields"}}',
      null,
      undefined,
    ]) {
      expect(parseHeaderLayout(raw)).toEqual(DEFAULT_HEADER_LAYOUT);
    }
  });

  it("drops a block kind it doesn't recognise rather than guessing", () => {
    const raw = JSON.stringify({
      version: 2,
      fields: defaultHeaderFields(),
      layout: {
        left: [{ kind: "fields" }, { kind: "hologram" }, { kind: "asset" }],
        center: [],
        right: [{ kind: "meta" }],
      },
    });
    expect(parseHeaderLayout(raw).left).toEqual([
      { kind: "fields", fields: null },
    ]);
  });

  it("caps the blocks in a slot", () => {
    const raw = JSON.stringify({
      version: 2,
      fields: defaultHeaderFields(),
      layout: {
        left: Array.from({ length: 20 }, () => ({ kind: "meta" })),
        center: [],
        right: [],
      },
    });
    expect(parseHeaderLayout(raw).left).toHaveLength(MAX_BLOCKS_PER_SLOT);
  });

  it("lets a quote override the whole header — fields and slots together", () => {
    const workspace = serializeHeaderFields(defaultHeaderFields(), {
      left: [{ kind: "fields", fields: null }],
      center: [],
      right: [{ kind: "meta" }],
    });
    const override = serializeHeaderFields(
      [
        {
          id: "q1",
          label: "Company name",
          value: "Candela Systems",
          visible: true,
          kind: "text",
        },
      ],
      setHeaderAssetSlot(defaultHeaderLayout(), HEADER_LOGO_ROLE, "left"),
    );

    const effective = effectiveHeaderDocument(workspace, override);
    expect(effective.fields).toHaveLength(1);
    expect(headerAssetSlot(effective.layout, HEADER_LOGO_ROLE)).toBe("left");

    // And the workspace itself is untouched by that quote.
    const other = effectiveHeaderDocument(workspace, null);
    expect(headerAssetSlot(other.layout, HEADER_LOGO_ROLE)).toBeNull();
  });

  it("falls back to the workspace header when a quote's override is unreadable", () => {
    expect(
      headerAssetSlot(
        effectiveHeaderDocument(centred, "{broken").layout,
        HEADER_LOGO_ROLE,
      ),
    ).toBe("center");
  });
});
