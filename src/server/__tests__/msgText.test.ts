import { describe, it, expect } from "vitest";
import * as XLSX from "xlsx";
import { extractMsgText } from "@/server/msgText";

/**
 * Builds a real Outlook-shaped compound file rather than mocking the reader,
 * so these tests exercise the actual CFB parsing and MAPI property naming.
 */
function buildMsg(
  streams: Record<string, { text: string; wide?: boolean }>,
): Buffer {
  const cfb = XLSX.CFB.utils.cfb_new();
  for (const [path, { text, wide = true }] of Object.entries(streams)) {
    XLSX.CFB.utils.cfb_add(
      cfb,
      path,
      Buffer.from(text, wide ? "utf16le" : "latin1"),
    );
  }
  return XLSX.CFB.write(cfb, { type: "buffer" }) as Buffer;
}

const SUBJECT = "/__substg1.0_0037001F";
const BODY = "/__substg1.0_1000001F";
const SENDER_NAME = "/__substg1.0_0C1A001F";
const SENDER_SMTP = "/__substg1.0_5D01001F";
const DISPLAY_TO = "/__substg1.0_0E04001F";

describe("extractMsgText", () => {
  it("reads the email a job actually arrives as", async () => {
    const buf = buildMsg({
      [SUBJECT]: { text: "RE: 3rd Floor Lighting" },
      [SENDER_NAME]: { text: "Dana Reyes" },
      [SENDER_SMTP]: { text: "dana@elevatedlighting.com" },
      [DISPLAY_TO]: { text: "estimating@candelasystems.com" },
      [BODY]: {
        text: "Can you please provide a quote for 10 6-inch downlights, the same fixture we installed on the first floor?",
      },
      "/__attach_version1.0_#00000000/__substg1.0_3707001F": {
        text: "first-floor.jpg",
      },
    });

    const email = await extractMsgText(buf);
    expect(email).not.toBeNull();
    expect(email?.subject).toBe("RE: 3rd Floor Lighting");
    expect(email?.from).toBe("Dana Reyes <dana@elevatedlighting.com>");
    expect(email?.to).toBe("estimating@candelasystems.com");
    expect(email?.body).toContain("10 6-inch downlights");
    expect(email?.attachments).toEqual(["first-floor.jpg"]);
    // The flattened text is what preview shows and the AI reads.
    expect(email?.text).toContain("Subject: RE: 3rd Floor Lighting");
    expect(email?.text).toContain("Attachments: first-floor.jpg");
    expect(email?.text).toContain("10 6-inch downlights");
  });

  it("reads single-byte property streams as well as UTF-16 ones", async () => {
    const email = await extractMsgText(
      buildMsg({
        "/__substg1.0_0037001E": { text: "Plain subject", wide: false },
        "/__substg1.0_1000001E": { text: "Plain body", wide: false },
      }),
    );
    expect(email?.subject).toBe("Plain subject");
    expect(email?.body).toBe("Plain body");
  });

  it("falls back to the HTML body when there is no plain-text one", async () => {
    const email = await extractMsgText(
      buildMsg({
        [SUBJECT]: { text: "Quote request" },
        "/__substg1.0_1013001F": {
          text: "<html><body><p>Need <b>4</b> wall packs.</p><p>Thanks</p></body></html>",
        },
      }),
    );
    expect(email?.body).toBe("Need 4 wall packs.\nThanks");
  });

  it("lists every attachment, not just the first", async () => {
    const email = await extractMsgText(
      buildMsg({
        [SUBJECT]: { text: "Photos" },
        "/__attach_version1.0_#00000000/__substg1.0_3707001F": {
          text: "a.jpg",
        },
        "/__attach_version1.0_#00000001/__substg1.0_3704001F": {
          text: "b.pdf",
        },
      }),
    );
    expect(email?.attachments.sort()).toEqual(["a.jpg", "b.pdf"]);
  });

  it("doesn't mistake an attachment's name for the message's own subject", async () => {
    const email = await extractMsgText(
      buildMsg({
        [SUBJECT]: { text: "Real subject" },
        "/__attach_version1.0_#00000000/__substg1.0_0037001F": {
          text: "Attached message subject",
        },
      }),
    );
    expect(email?.subject).toBe("Real subject");
  });

  it("returns null rather than throwing on something that isn't a .msg", async () => {
    expect(await extractMsgText(Buffer.from("just some text"))).toBeNull();
    expect(await extractMsgText(Buffer.alloc(0))).toBeNull();
    expect(
      await extractMsgText(Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0x00, 0x01])),
    ).toBeNull();
  });

  it("returns null for a compound file that holds no email properties", async () => {
    // A .xls is also a compound file — it must not be mistaken for an email.
    const cfb = XLSX.CFB.utils.cfb_new();
    XLSX.CFB.utils.cfb_add(cfb, "/Workbook", Buffer.from("not an email"));
    expect(
      await extractMsgText(XLSX.CFB.write(cfb, { type: "buffer" }) as Buffer),
    ).toBeNull();
  });
});
