import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import {
  DocumentHeader,
  type HeaderAsset,
} from "@/components/quote/document-header";
import {
  HEADER_LOGO_ROLE,
  type HeaderField,
  type HeaderLayout,
  defaultHeaderFields,
  defaultHeaderLayout,
  setHeaderAssetSlot,
} from "@/lib/documentHeader";

const CONTEXT = { estimatorEmail: "florita@candelasystems.com" };

const LOGO: HeaderAsset = {
  role: HEADER_LOGO_ROLE,
  // 1×1 transparent PNG — the bytes don't matter, the layout does.
  dataUrl:
    "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=",
  width: 268,
  height: 200,
  mimeType: "image/png",
  filename: "ilm.png",
};

const META = <div data-testid="meta">QUOTE</div>;

function slotText(slot: "left" | "center" | "right"): string {
  const node = document.querySelector(`[data-header-slot="${slot}"]`);
  return node?.textContent ?? "";
}

describe("DocumentHeader", () => {
  it("with the default binding, paints today's header exactly", () => {
    render(
      <DocumentHeader
        fields={defaultHeaderFields()}
        layout={defaultHeaderLayout()}
        context={CONTEXT}
        meta={META}
      />,
    );
    expect(slotText("left")).toContain("Candela Systems");
    expect(slotText("left")).toContain("www.candelasystems.com");
    expect(slotText("right")).toContain("QUOTE");
    // The centre isn't rendered at all, so it can't leave a gap.
    expect(document.querySelector('[data-header-slot="center"]')).toBeNull();
    expect(document.querySelector("[data-header-asset]")).toBeNull();
  });

  it("centres the logo when it is bound to the centre", () => {
    render(
      <DocumentHeader
        fields={defaultHeaderFields()}
        layout={setHeaderAssetSlot(
          defaultHeaderLayout(),
          HEADER_LOGO_ROLE,
          "center",
        )}
        context={CONTEXT}
        assets={{ [HEADER_LOGO_ROLE]: LOGO }}
        meta={META}
      />,
    );
    const img = document.querySelector<HTMLImageElement>(
      '[data-header-slot="center"] img[data-header-asset]',
    );
    expect(img).not.toBeNull();
    // The intrinsic size travels with it, so nothing has to guess the shape.
    expect(img?.getAttribute("width")).toBe("268");
    expect(img?.getAttribute("height")).toBe("200");
    // The lines and the meta column are where they were.
    expect(slotText("left")).toContain("Candela Systems");
    expect(slotText("right")).toContain("QUOTE");
  });

  it("swaps cleanly when the logo moves to the right slot", () => {
    render(
      <DocumentHeader
        fields={defaultHeaderFields()}
        layout={setHeaderAssetSlot(
          defaultHeaderLayout(),
          HEADER_LOGO_ROLE,
          "right",
        )}
        context={CONTEXT}
        assets={{ [HEADER_LOGO_ROLE]: LOGO }}
        meta={META}
      />,
    );
    const right = document.querySelector('[data-header-slot="right"]');
    // Logo above the meta column, one of each, nothing duplicated.
    expect(right?.querySelectorAll("img[data-header-asset]")).toHaveLength(1);
    expect(screen.getAllByTestId("meta")).toHaveLength(1);
    expect(document.querySelector('[data-header-slot="center"]')).toBeNull();
  });

  it("paints nothing for a bound logo that hasn't been uploaded", () => {
    render(
      <DocumentHeader
        fields={defaultHeaderFields()}
        layout={setHeaderAssetSlot(
          defaultHeaderLayout(),
          HEADER_LOGO_ROLE,
          "center",
        )}
        context={CONTEXT}
        assets={{ [HEADER_LOGO_ROLE]: null }}
        meta={META}
      />,
    );
    expect(document.querySelector("[data-header-asset]")).toBeNull();
    expect(document.querySelector('[data-header-slot="center"]')).toBeNull();
  });

  it("renders an SVG on screen — the PDF is where it is skipped", () => {
    render(
      <DocumentHeader
        fields={defaultHeaderFields()}
        layout={setHeaderAssetSlot(
          defaultHeaderLayout(),
          HEADER_LOGO_ROLE,
          "center",
        )}
        context={CONTEXT}
        assets={{
          [HEADER_LOGO_ROLE]: {
            ...LOGO,
            mimeType: "image/svg+xml",
            filename: "ilm.svg",
          },
        }}
        meta={META}
      />,
    );
    const img = document.querySelector("[data-header-asset]");
    expect(img).not.toBeNull();
    expect(img?.getAttribute("data-asset-svg")).toBe("true");
  });

  it("gives the caption under a centred logo plain styling, not the company-name treatment", () => {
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
    render(
      <DocumentHeader
        fields={fields}
        layout={layout}
        context={CONTEXT}
        assets={{ [HEADER_LOGO_ROLE]: LOGO }}
        meta={META}
      />,
    );
    // Exactly one large heading in the whole header, and it is the company
    // name on the left — not the caption.
    const headings = document.querySelectorAll("span.text-lg");
    expect(headings).toHaveLength(1);
    expect(headings[0]).toHaveTextContent("Candela Systems");
    expect(screen.getByText("This is not an invoice").tagName).toBe("P");
  });

  it("keeps the company name large when every line moves to the centre", () => {
    const layout: HeaderLayout = {
      left: [{ kind: "asset", role: HEADER_LOGO_ROLE }],
      center: [{ kind: "fields", fields: null }],
      right: [{ kind: "meta" }],
    };
    render(
      <DocumentHeader
        fields={defaultHeaderFields()}
        layout={layout}
        context={CONTEXT}
        assets={{ [HEADER_LOGO_ROLE]: LOGO }}
        meta={META}
      />,
    );
    const headings = document.querySelectorAll("span.text-lg");
    expect(headings).toHaveLength(1);
    expect(headings[0]).toHaveTextContent("Candela Systems");
  });
});
