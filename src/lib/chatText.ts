/**
 * src/lib/chatText.ts
 *
 * Turning a model reply into something a person should read.
 *
 * Pure — no React, no DB, no server imports — because both the server (when
 * it answers) and the chat bubbles (when they replay saved history) need it.
 *
 * The model is instructed to reply with a single JSON object. When it runs
 * out of output tokens mid-object, nothing parses, and the half-written
 * envelope used to be shown to the estimator verbatim as
 * `{"type":"answer","text":"There a…`. Everything here exists to make sure
 * that envelope never reaches the screen — including for the transcripts
 * that were already saved with it.
 */

/** Collapses "AAA...AAA" (the whole text repeated twice) down to one copy. */
export function collapseIfDuplicated(text: string): string {
  const trimmed = text.trim();
  const len = trimmed.length;
  if (len < 20) return trimmed;
  const mid = Math.floor(len / 2);
  const a = trimmed.slice(0, mid).trim();
  const b = trimmed.slice(len % 2 === 0 ? mid : mid + 1).trim();
  if (a.length > 10 && a === b) return a;
  return trimmed;
}

/** The JSON string escapes worth honouring when rescuing a half-written value. */
const JSON_ESCAPES: Record<string, string> = {
  n: "\n",
  t: "\t",
  r: "\r",
  b: "\b",
  f: "\f",
  '"': '"',
  "\\": "\\",
  "/": "/",
};

/**
 * Unwrap a reply the model wrapped in a Markdown code fence.
 *
 * The prompt asks for a bare JSON object, but Claude quite often dresses it
 * up as ```json … ```. That leading backtick meant the envelope no longer
 * "started with {", so every rescue below waved it through as prose — and
 * the chat rendered the whole envelope as a syntax-highlighted JSON block.
 *
 * Only a fence whose body is itself JSON is stripped, so a genuine code
 * sample inside a real answer is left exactly as written.
 */
export function stripJsonCodeFence(raw: string): string {
  const text = raw.trim();
  if (!text.startsWith("```")) return raw;
  const closed =
    /^```[a-zA-Z0-9_-]*[ \t]*\r?\n?([\s\S]*?)\r?\n?[ \t]*```$/.exec(text);
  // An unclosed fence is the truncation case — drop the opening line only.
  const body = (
    closed ? closed[1] : text.replace(/^```[a-zA-Z0-9_-]*[ \t]*\r?\n?/, "")
  ).trim();
  if (!body.startsWith("{") && !body.startsWith("[")) return raw;
  return body;
}

/** Decode one JSON string body (already unquoted) into plain text. */
function decodeJsonStringBody(body: string): string {
  let out = "";
  let escaping = false;
  for (let i = 0; i < body.length; i++) {
    const ch = body[i];
    if (escaping) {
      if (ch === "u" && i + 4 < body.length) {
        const code = body.slice(i + 1, i + 5);
        if (/^[0-9a-fA-F]{4}$/.test(code)) {
          out += String.fromCharCode(Number.parseInt(code, 16));
          i += 4;
        }
      } else {
        out += JSON_ESCAPES[ch] ?? ch;
      }
      escaping = false;
      continue;
    }
    if (ch === "\\") {
      escaping = true;
      continue;
    }
    out += ch;
  }
  return out;
}

/**
 * Rescue readable prose from a reply whose JSON envelope never closed —
 * or never parsed.
 *
 * Prose stays prose. A well-formed envelope is simply parsed. Anything else
 * gives up its `text`/`summary` value by hand, in two passes:
 *
 *  1. read to the first unescaped quote — right for a value that ends where
 *     it should, and for one the model ran out of room to finish;
 *  2. if that quote is NOT followed by the rest of the envelope, it was a
 *     stray quote *inside* the prose (the model quoting a line description
 *     without escaping it), so take everything up to the last quote that
 *     does close the envelope. Stopping at the stray one truncated a
 *     perfectly good answer mid-sentence.
 *
 * Anything with no readable content left returns null, so the caller can say
 * plainly that the answer was cut off rather than show machinery.
 */
export function salvageAnswerText(raw: string): string | null {
  const text = stripJsonCodeFence(raw).trim();
  if (!text) return null;
  // Not an envelope at all — ordinary prose, nothing to rescue.
  if (!text.startsWith("{")) return text;

  // Well-formed after all (a fence was the only thing wrong with it).
  try {
    const parsed: unknown = JSON.parse(text);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      for (const field of ["text", "summary"] as const) {
        const value = (parsed as Record<string, unknown>)[field];
        if (typeof value === "string" && value.trim()) return value.trim();
      }
    }
  } catch {
    /* fall through to the hand rescue below */
  }

  for (const field of ["text", "summary"]) {
    const keyAt = text.indexOf(`"${field}"`);
    if (keyAt === -1) continue;
    const colon = text.indexOf(":", keyAt + field.length + 2);
    if (colon === -1) continue;

    let i = colon + 1;
    while (i < text.length && /\s/.test(text[i])) i++;
    if (text[i] !== '"') continue;
    i++;

    const valueStart = i;
    let end = -1;
    let escaping = false;
    for (; i < text.length; i++) {
      const ch = text[i];
      if (escaping) {
        escaping = false;
        continue;
      }
      if (ch === "\\") {
        escaping = true;
        continue;
      }
      if (ch === '"') {
        end = i;
        break;
      }
    }

    /**
     * Did that quote actually close the field? If what follows isn't the
     * next key or the end of the object, it was an unescaped quote in the
     * prose — so look for the last quote that IS followed by the envelope
     * closing, and keep everything up to it.
     */
    if (end !== -1 && !/^\s*[,}]/.test(text.slice(end + 1))) {
      for (let j = text.length - 1; j > valueStart; j--) {
        if (text[j] !== '"' || text[j - 1] === "\\") continue;
        if (/^\s*[,}]/.test(text.slice(j + 1))) {
          end = j;
          break;
        }
      }
    }

    const cleaned = decodeJsonStringBody(
      text.slice(valueStart, end === -1 ? text.length : end),
    ).trim();
    if (cleaned) return cleaned;
  }

  return null;
}

/** Shown when a reply was cut off with nothing readable to show for it. */
export const CUT_OFF_MESSAGE =
  "That answer got cut off before I could finish it. Ask me again — one change at a time works best.";

/** Appended to a partial answer so nobody treats half an answer as all of it. */
const CUT_OFF_SUFFIX = "\n\n_(cut off — ask me to continue)_";

/**
 * Turn a reply that produced no usable JSON into something worth reading.
 *
 * `truncated` is the model's own `stop_reason`, not a guess: a reply that ran
 * out of room is flagged as partial, while ordinary prose is left alone.
 */
export function answerFromUnparsedReply(
  blockText: string,
  truncated: boolean,
): string {
  const salvaged = salvageAnswerText(blockText);
  if (!salvaged) return CUT_OFF_MESSAGE;

  const prose = collapseIfDuplicated(
    salvaged.replace(/ - \*\*/g, "\n- **").replace(/ - ([A-Z])/g, "\n- $1"),
  );
  if (!prose) return CUT_OFF_MESSAGE;
  return truncated ? prose + CUT_OFF_SUFFIX : prose;
}

/**
 * What a chat bubble should actually print for an assistant message.
 *
 * Applied when replaying history as well as to live replies: transcripts
 * saved before the truncation bug was fixed still hold raw envelopes, and
 * reprinting those verbatim would keep the bug on screen forever. A message
 * that is ordinary prose passes straight through untouched.
 */
export function displayAssistantText(content: string): string {
  const trimmed = stripJsonCodeFence(content).trim();
  if (!trimmed.startsWith("{")) return content;
  return answerFromUnparsedReply(trimmed, false);
}
