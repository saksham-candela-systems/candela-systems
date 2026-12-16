/**
 * src/server/msgText.ts
 *
 * Pulls the readable email out of an Outlook `.msg` file.
 *
 * Why this exists: a lot of jobs arrive as a forwarded Outlook email — "can you
 * please provide a quote for 10 6-inch downlights, same fixture as the first
 * floor" — with the photos and the earlier thread attached. Those files could
 * be uploaded and downloaded but nothing in the app could read them, so the
 * scope had to be retyped by hand and the AI never saw it.
 *
 * A `.msg` is an OLE2 / Compound File Binary container: a little filesystem of
 * named streams. `xlsx` (already a dependency, for spreadsheets) ships a CFB
 * reader, so this needs no new package — the same reasoning as `docxText.ts`
 * walking a ZIP with Node's own zlib.
 *
 * Inside, each MAPI property is a stream named `__substg1.0_<tag><type>`:
 *   tag  0037 subject · 1000 plain body · 1013 HTML body · 0C1A sender name
 *        0C1F/5D01 sender address · 0E04 to · 0E03 cc · 007D raw headers
 *   type 001F UTF-16LE · 001E single-byte · 0102 raw bytes
 * Attachments and recipients are sub-storages holding their own properties.
 *
 * Deliberately best-effort: it returns null rather than throwing on anything it
 * doesn't understand (a renamed file, an encrypted message, a shape change), so
 * the caller can fall back to offering a download.
 */

export type MsgEmail = {
  subject: string | null;
  from: string | null;
  to: string | null;
  cc: string | null;
  body: string;
  attachments: string[];
  /** The whole email as plain text — what preview shows and the AI reads. */
  text: string;
};

/** Bodies are capped so one enormous thread can't blow up a preview or a prompt. */
const MAX_BODY_CHARS = 200_000;

type CfbEntry = { path: string; content: Uint8Array | null };

/** Decodes a MAPI property stream according to the type suffix in its name. */
function decodeStream(bytes: Uint8Array, typeCode: string): string {
  const buf = Buffer.from(bytes);
  if (typeCode === "001F") return buf.toString("utf16le");
  // 001E is single-byte and codepage-dependent. UTF-8 covers the common
  // modern case; anything it can't decode falls back to latin1, which maps
  // every byte to a character rather than producing replacement marks.
  const asUtf8 = buf.toString("utf8");
  return asUtf8.includes("\uFFFD") ? buf.toString("latin1") : asUtf8;
}

/** Very small HTML-to-text pass, used only when there is no plain-text body. */
function htmlToText(html: string): string {
  return html
    .replace(/<(script|style)[\s\S]*?<\/\1>/gi, " ")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|tr|li|h[1-6])>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function tidy(v: string | null): string | null {
  const t = v?.replace(/\0+$/, "").trim();
  return t ? t : null;
}

/**
 * Reads one MAPI string property.
 *
 * `prefix` scopes the lookup to the message root (`""`) or to a sub-storage
 * such as an attachment, so an attachment's filename can't be mistaken for the
 * message's own subject.
 */
function readStringProp(
  entries: CfbEntry[],
  prefix: string,
  tag: string,
): string | null {
  for (const type of ["001F", "001E"]) {
    const name = `__substg1.0_${tag}${type}`;
    const hit = entries.find(
      (e) =>
        e.content &&
        e.path.startsWith(prefix) &&
        // Must be directly inside `prefix`, not nested deeper.
        !e.path.slice(prefix.length).includes("/") &&
        e.path.slice(prefix.length).toUpperCase() === name.toUpperCase(),
    );
    if (hit?.content) {
      const value = tidy(decodeStream(hit.content, type));
      if (value) return value;
    }
  }
  return null;
}

export async function extractMsgText(buf: Buffer): Promise<MsgEmail | null> {
  let entries: CfbEntry[];
  try {
    // Imported lazily, matching how the rest of the app loads `xlsx`: it is a
    // large dependency and shouldn't be pulled in until a .msg actually
    // arrives.
    const mod = (await import("xlsx")) as unknown as {
      CFB?: typeof import("xlsx").CFB;
      default?: { CFB?: typeof import("xlsx").CFB };
    };
    /**
     * Depending on the bundler's CJS interop, `xlsx` arrives either as the
     * namespace itself or wrapped in `.default`. Under Vite's SSR transform it
     * is the latter, and reading `CFB` off the wrong one throws — which the
     * catch below would report as "this isn't an email", the exact silent
     * failure this whole file exists to avoid.
     */
    const CFB = mod.CFB ?? mod.default?.CFB;
    if (!CFB) return null;
    const cfb = CFB.read(buf, { type: "buffer" });
    // FullPaths and FileIndex are parallel arrays: "Root Entry/<path>".
    entries = cfb.FileIndex.map((file: { content?: unknown }, i: number) => {
      const full = cfb.FullPaths[i] ?? "";
      const path = full.slice(full.indexOf("/") + 1);
      const content = file.content as unknown;
      return {
        path,
        content:
          content instanceof Uint8Array
            ? content
            : Array.isArray(content)
              ? Uint8Array.from(content as number[])
              : null,
      };
    });
  } catch {
    return null;
  }

  const subject = readStringProp(entries, "", "0037");
  const senderName = readStringProp(entries, "", "0C1A");
  const senderEmail =
    readStringProp(entries, "", "5D01") ?? readStringProp(entries, "", "0C1F");
  const to = readStringProp(entries, "", "0E04");
  const cc = readStringProp(entries, "", "0E03");

  const plainBody = readStringProp(entries, "", "1000");
  const htmlBody = plainBody ? null : readStringProp(entries, "", "1013");
  const body = (plainBody ?? (htmlBody ? htmlToText(htmlBody) : "")).slice(
    0,
    MAX_BODY_CHARS,
  );

  // Attachment names live one level down, in `__attach_version1.0_#0000000N/`.
  const attachments: string[] = [];
  const attachPrefixes = new Set(
    entries
      .map((e) => e.path.split("/")[0])
      .filter((seg) => seg.toLowerCase().startsWith("__attach_version1.0")),
  );
  for (const prefix of attachPrefixes) {
    const name =
      readStringProp(entries, `${prefix}/`, "3707") ??
      readStringProp(entries, `${prefix}/`, "3704");
    if (name) attachments.push(name);
  }

  // If none of it came back, this isn't a message we understand — say so
  // rather than handing the caller an empty shell that looks like success.
  if (!subject && !body && !senderName && !senderEmail && !to) return null;

  const from = [senderName, senderEmail && `<${senderEmail}>`]
    .filter(Boolean)
    .join(" ");

  const header: string[] = [];
  if (subject) header.push(`Subject: ${subject}`);
  if (from) header.push(`From: ${from}`);
  if (to) header.push(`To: ${to}`);
  if (cc) header.push(`Cc: ${cc}`);
  if (attachments.length) header.push(`Attachments: ${attachments.join(", ")}`);

  return {
    subject,
    from: from || null,
    to,
    cc,
    body,
    attachments,
    text: [header.join("\n"), body].filter(Boolean).join("\n\n").trim(),
  };
}
