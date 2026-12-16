/**
 * Test helper: unzips an .xlsx produced by `writeXlsx` and evaluates its
 * formulas independently of the cached values the writer stored, so a test
 * can prove the WORKBOOK's arithmetic (not our cached numbers) agrees with
 * the app. Supports exactly the formula vocabulary the export uses:
 * IF, COUNT, SUM, COUNTBLANK, OR, + * < =, "", refs, ranges, 'Sheet'!refs.
 */
import { strFromU8, unzipSync } from "fflate";

type V = number | string;
export type Book = Map<string, Map<string, { f?: string; v?: V }>>;

const unxml = (s: string) =>
  s
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, "&");

export function readBook(bytes: Uint8Array): {
  book: Book;
  names: string[];
  files: Record<string, string>;
} {
  const z = unzipSync(bytes);
  const files: Record<string, string> = {};
  for (const [k, v] of Object.entries(z)) files[k] = strFromU8(v);
  const names = [
    ...files["xl/workbook.xml"].matchAll(/<sheet name="([^"]+)"/g),
  ].map((m) => unxml(m[1]));
  const book: Book = new Map();
  names.forEach((name, i) => {
    const xml = files[`xl/worksheets/sheet${i + 1}.xml`];
    const cells = new Map<string, { f?: string; v?: V }>();
    for (const m of xml.matchAll(
      /<c r="([A-Z]+\d+)"([^>]*)>([\s\S]*?)<\/c>/g,
    )) {
      const body = m[3];
      const f = /<f>([\s\S]*?)<\/f>/.exec(body)?.[1];
      const t = /<t[^>]*>([\s\S]*?)<\/t>/.exec(body)?.[1];
      const v = /<v>([\s\S]*?)<\/v>/.exec(body)?.[1];
      cells.set(m[1], {
        f: f ? unxml(f) : undefined,
        v:
          t !== undefined
            ? unxml(t)
            : v !== undefined && !m[2].includes('t="str"')
              ? Number(v)
              : v,
      });
    }
    book.set(name, cells);
  });
  return { book, names, files };
}

function colNum(c: string) {
  let n = 0;
  for (const ch of c) n = n * 26 + ch.charCodeAt(0) - 64;
  return n;
}
function colStr(n: number) {
  let s = "";
  while (n > 0) {
    const r = (n - 1) % 26;
    s = String.fromCharCode(65 + r) + s;
    n = Math.floor((n - 1) / 26);
  }
  return s;
}

export function evaluate(
  book: Book,
  sheet: string,
  ref: string,
  seen = new Set<string>(),
): V | null {
  const key = `${sheet}!${ref}`;
  if (seen.has(key)) throw new Error(`cycle at ${key}`);
  const cell = book.get(sheet)?.get(ref);
  if (!cell) return null;
  if (!cell.f) return cell.v ?? null;
  seen.add(key);
  const r = new Parser(cell.f, book, sheet, seen).run();
  seen.delete(key);
  return r;
}

class Parser {
  i = 0;
  constructor(
    readonly s: string,
    readonly book: Book,
    readonly sheet: string,
    readonly seen: Set<string>,
  ) {}
  run(): V | null {
    const v = this.cmp();
    if (this.i !== this.s.length)
      throw new Error(`trailing input in ${this.s} at ${this.i}`);
    return v;
  }
  peek(t: string) {
    return this.s.startsWith(t, this.i);
  }
  eat(t: string) {
    if (!this.peek(t))
      throw new Error(`expected ${t} in ${this.s} at ${this.i}`);
    this.i += t.length;
  }
  cmp(): V | null {
    const a = this.add();
    if (this.peek("<")) {
      this.eat("<");
      return Number(a) < Number(this.add()) ? 1 : 0;
    }
    if (this.peek("=")) {
      this.eat("=");
      const b = this.add();
      return (a ?? "") === (b ?? "") || (a === null && b === "") ? 1 : 0;
    }
    return a;
  }
  add(): V | null {
    let a = this.mul();
    while (this.peek("+")) {
      this.eat("+");
      a = num(a) + num(this.mul());
    }
    return a;
  }
  mul(): V | null {
    let a = this.atom();
    while (this.peek("*")) {
      this.eat("*");
      a = num(a) * num(this.atom());
    }
    return a;
  }
  args(): (V | null | (V | null)[])[] {
    this.eat("(");
    const out: (V | null | (V | null)[])[] = [];
    while (!this.peek(")")) {
      const range = this.tryRange();
      if (range) out.push(range);
      else {
        // IF is lazy in Excel: an error in the branch not taken must not
        // surface, so it is carried as a marker and only thrown if used.
        try {
          out.push(this.cmp());
        } catch (err) {
          out.push(`__ERR__${(err as Error).message}`);
          this.skipArg();
        }
      }
      if (this.peek(",")) this.eat(",");
    }
    this.eat(")");
    return out;
  }
  skipArg() {
    let depth = 0;
    let inStr = false;
    while (this.i < this.s.length) {
      const ch = this.s[this.i];
      if (ch === '"') inStr = !inStr;
      else if (!inStr && ch === "(") depth++;
      else if (!inStr && ch === ")") {
        if (depth === 0) return;
        depth--;
      } else if (!inStr && ch === "," && depth === 0) return;
      this.i++;
    }
  }
  tryRange(): (V | null)[] | null {
    const m = /^([A-Z]+)(\d+):([A-Z]+)(\d+)/.exec(this.s.slice(this.i));
    if (!m) return null;
    this.i += m[0].length;
    const out: (V | null)[] = [];
    for (let r = Number(m[2]); r <= Number(m[4]); r++)
      for (let c = colNum(m[1]); c <= colNum(m[3]); c++)
        out.push(
          evaluate(this.book, this.sheet, `${colStr(c)}${r}`, this.seen),
        );
    return out;
  }
  atom(): V | null {
    if (this.peek('""')) {
      this.eat('""');
      return "";
    }
    if (this.peek("(")) {
      this.eat("(");
      const v = this.cmp();
      this.eat(")");
      return v;
    }
    const fn = /^(IF|COUNTBLANK|COUNT|SUM|OR)\(/.exec(this.s.slice(this.i));
    if (fn) {
      this.i += fn[1].length;
      if (fn[1] === "IF") {
        const [c, a, b] = this.args() as (V | null)[];
        const pick = num(c) ? a : b;
        if (typeof pick === "string" && pick.startsWith("__ERR__"))
          throw new Error(pick.slice(7));
        return pick;
      }
      const args = this.args().flat();
      if (fn[1] === "COUNT")
        return args.filter((x) => typeof x === "number").length;
      if (fn[1] === "SUM")
        return args.reduce<number>(
          (s, x) => s + (typeof x === "number" ? x : 0),
          0,
        );
      if (fn[1] === "COUNTBLANK")
        return args.filter((x) => x === null || x === "").length;
      if (fn[1] === "OR") return args.some((x) => num(x)) ? 1 : 0;
    }
    const sheetRef = /^'((?:[^']|'')+)'!([A-Z]+\d+)/.exec(this.s.slice(this.i));
    if (sheetRef) {
      this.i += sheetRef[0].length;
      return evaluate(
        this.book,
        sheetRef[1].replace(/''/g, "'"),
        sheetRef[2],
        this.seen,
      );
    }
    const ref = /^([A-Z]+\d+)/.exec(this.s.slice(this.i));
    if (ref) {
      this.i += ref[0].length;
      return evaluate(this.book, this.sheet, ref[1], this.seen);
    }
    const n = /^\d+(\.\d+)?/.exec(this.s.slice(this.i));
    if (n) {
      this.i += n[0].length;
      return Number(n[0]);
    }
    throw new Error(`unexpected ${this.s.slice(this.i)} in ${this.s}`);
  }
}

function num(v: unknown): number {
  if (typeof v === "number") return v;
  if (v === "" || v === null || v === undefined) return 0;
  throw new Error(`#VALUE! (${String(v)})`);
}
