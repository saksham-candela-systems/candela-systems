/**
 * Independent recalculation of the bid workbook's formulas, used by the
 * pre-delivery checks. Supports exactly the vocabulary the export writes:
 * IF, TRIM, COUNTA, SUM, N, ROUND, MAX, + - * /, &, comparisons, parentheses, strings,
 * cell refs, ranges and 'Sheet'!refs. Anything else is reported as an error.
 */
import type { Cell, Sheet } from "../xlsxWriter";

type V = number | string;

function colIndex(col: string): number {
  let n = 0;
  for (const ch of col) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n - 1;
}

export class Recalc {
  private sheets = new Map<string, Sheet>();
  private cache = new Map<string, V>();
  private stack = new Set<string>();

  constructor(sheets: Sheet[]) {
    for (const s of sheets) this.sheets.set(s.name, s);
  }

  cell(sheet: string, col: number, row1: number): Cell {
    return this.sheets.get(sheet)?.rows[row1 - 1]?.[col] ?? null;
  }

  value(sheet: string, col: number, row1: number): V | null {
    const c = this.cell(sheet, col, row1);
    if (!c || c.t === "b") return null;
    if (c.t === "s" || c.t === "n") return c.v;
    const key = `${sheet}!${col}:${row1}`;
    const hit = this.cache.get(key);
    if (hit !== undefined) return hit;
    if (this.stack.has(key)) throw new Error(`Circular reference at ${key}`);
    this.stack.add(key);
    const v = this.evaluate(c.f, sheet);
    this.stack.delete(key);
    this.cache.set(key, v);
    return v;
  }

  evaluate(formula: string, sheet: string): V {
    const p = new Parser(formula, sheet, this);
    const v = p.expr();
    if (!p.done()) throw new Error(`Unexpected text in ${formula}`);
    if (Array.isArray(v))
      throw new Error(`Range used as a value in ${formula}`);
    return v;
  }
}

type Val = V | null | (V | null)[];

const num = (v: Val): number => {
  if (Array.isArray(v)) throw new Error("Range used as a number");
  if (v === null || v === "") return 0;
  if (typeof v === "number") return v;
  const n = Number(v);
  if (Number.isNaN(n)) throw new Error(`#VALUE! (${v})`);
  return n;
};
const str = (v: Val): string => {
  if (Array.isArray(v)) throw new Error("Range used as text");
  return v === null ? "" : String(v);
};

class Parser {
  private i = 0;
  /** >0 while parsing an IF branch that is not taken: errors are ignored. */
  private dry = 0;
  private src: string;
  private sheet: string;
  private ctx: Recalc;
  constructor(src: string, sheet: string, ctx: Recalc) {
    this.src = src;
    this.sheet = sheet;
    this.ctx = ctx;
  }

  done() {
    this.ws();
    return this.i >= this.src.length;
  }
  private ws() {
    while (this.src[this.i] === " ") this.i++;
  }
  private peek(t: string) {
    this.ws();
    return this.src.startsWith(t, this.i);
  }
  private eat(t: string) {
    if (!this.peek(t)) throw new Error(`Expected ${t} in ${this.src}`);
    this.i += t.length;
  }

  expr(): V {
    const v = this.compare();
    if (Array.isArray(v)) throw new Error("Range used as a value");
    return v ?? 0;
  }
  private compare(): Val {
    let a = this.concat();
    for (const op of ["<>", "<=", ">=", "=", "<", ">"]) {
      if (this.peek(op)) {
        this.i += op.length;
        const b = this.concat();
        const x =
          typeof a === "number" || typeof b === "number" ? num(a) : str(a);
        const y =
          typeof a === "number" || typeof b === "number" ? num(b) : str(b);
        const r =
          op === "<>"
            ? x !== y
            : op === "="
              ? x === y
              : op === "<"
                ? x < y
                : op === ">"
                  ? x > y
                  : op === "<="
                    ? x <= y
                    : x >= y;
        a = r ? 1 : 0;
        break;
      }
    }
    return a;
  }
  private concat(): Val {
    let a = this.add();
    while (this.peek("&")) {
      this.i++;
      a = str(a) + str(this.add());
    }
    return a;
  }
  private add(): Val {
    let a = this.mul();
    for (;;) {
      if (this.peek("+")) {
        this.i++;
        a = num(a) + num(this.mul());
      } else if (this.peek("-")) {
        this.i++;
        a = num(a) - num(this.mul());
      } else return a;
    }
  }
  private mul(): Val {
    let a = this.unary();
    for (;;) {
      if (this.peek("*")) {
        this.i++;
        a = num(a) * num(this.unary());
      } else if (this.peek("/")) {
        this.i++;
        const d = num(this.unary());
        if (d === 0) {
          if (this.dry) return 0;
          throw new Error("#DIV/0!");
        }
        a = num(a) / d;
      } else return a;
    }
  }
  private unary(): Val {
    if (this.peek("-")) {
      this.i++;
      return -num(this.unary());
    }
    return this.atom();
  }
  private atom(): Val {
    this.ws();
    const rest = this.src.slice(this.i);
    if (this.peek("(")) {
      this.i++;
      const v = this.compare();
      this.eat(")");
      return v;
    }
    if (rest.startsWith('"')) {
      const end = this.src.indexOf('"', this.i + 1);
      const v = this.src.slice(this.i + 1, end);
      this.i = end + 1;
      return v;
    }
    const nm = /^\d+(?:\.\d+)?/.exec(rest);
    if (nm) {
      this.i += nm[0].length;
      return Number(nm[0]);
    }
    const fn = /^([A-Z]+)\(/.exec(rest);
    if (fn?.[1] === "IF") {
      // Excel evaluates only the branch that is taken.
      this.i += fn[0].length;
      const cond = num(this.compare()) !== 0;
      const branch = (taken: boolean): Val => {
        if (taken) return this.compare();
        this.dry++;
        try {
          this.compare();
        } finally {
          this.dry--;
        }
        return null;
      };
      this.eat(",");
      const a = branch(cond);
      let b: Val = null;
      if (this.peek(",")) {
        this.i++;
        b = branch(!cond);
      }
      this.eat(")");
      return cond ? (a ?? 0) : (b ?? 0);
    }
    if (fn) {
      this.i += fn[0].length;
      const args: Val[] = [];
      if (!this.peek(")"))
        for (;;) {
          args.push(this.compare());
          if (this.peek(",")) this.i++;
          else break;
        }
      this.eat(")");
      return this.call(fn[1], args);
    }
    const ref =
      /^(?:'([^']+)'!)?\$?([A-Z]{1,3})\$?(\d+)(?::\$?([A-Z]{1,3})\$?(\d+))?/.exec(
        rest,
      );
    if (ref) {
      this.i += ref[0].length;
      const sh = ref[1] ?? this.sheet;
      const c1 = colIndex(ref[2]);
      const r1 = Number(ref[3]);
      if (this.dry) {
        if (!ref[4]) return 0;
        return [];
      }
      if (!ref[4]) return this.ctx.value(sh, c1, r1);
      const c2 = colIndex(ref[4]);
      const r2 = Number(ref[5]);
      const out: (V | null)[] = [];
      for (let r = r1; r <= r2; r++)
        for (let c = c1; c <= c2; c++) out.push(this.ctx.value(sh, c, r));
      return out;
    }
    throw new Error(`Cannot read "${rest.slice(0, 20)}" in ${this.src}`);
  }
  private call(name: string, args: Val[]): Val {
    const flat = (a: Val[]) => a.flatMap((x) => (Array.isArray(x) ? x : [x]));
    switch (name) {
      case "IF":
        return num(args[0]) !== 0 ? (args[1] ?? 0) : (args[2] ?? 0);
      case "TRIM":
        return str(args[0]).trim().replace(/\s+/g, " ");
      case "COUNTA":
        return flat(args).filter((x) => x !== null && x !== "").length;
      case "SUM":
        return flat(args).reduce<number>(
          (a, x) => a + (typeof x === "number" ? x : 0),
          0,
        );
      case "N":
        return typeof args[0] === "number" ? args[0] : 0;
      case "ISNUMBER":
        return typeof args[0] === "number" ? 1 : 0;
      case "AND":
        return flat(args).every((x) => num(x) !== 0) ? 1 : 0;
      case "ROUND": {
        const x = num(args[0]);
        const d = 10 ** num(args[1] ?? 0);
        return (Math.sign(x) * Math.round(Math.abs(x) * d + 1e-9)) / d;
      }
      case "MAX":
        return Math.max(
          ...flat(args).filter((x): x is number => typeof x === "number"),
        );
      case "COUNT":
        return flat(args).filter((x) => typeof x === "number").length;
      default:
        throw new Error(`Unsupported function ${name}`);
    }
  }
}

/** Recalculates every formula; returns errors and cached-value mismatches. */
export function recalcCheck(sheets: Sheet[]): {
  formulas: number;
  problems: string[];
} {
  const rc = new Recalc(sheets);
  const problems: string[] = [];
  let formulas = 0;
  for (const sh of sheets)
    sh.rows.forEach((row, ri) => {
      row.forEach((c, ci) => {
        if (c?.t !== "f") return;
        formulas++;
        const at = `${sh.name}!${String.fromCharCode(65 + ci)}${ri + 1}`;
        try {
          const v = rc.value(sh.name, ci, ri + 1);
          const cached = c.cached;
          const same =
            typeof v === "number" && typeof cached === "number"
              ? Math.abs(v - cached) < 0.005 * Math.max(1, Math.abs(v))
              : String(v) === String(cached);
          if (!same)
            problems.push(`${at}: recalculates to ${v}, cached ${cached}`);
        } catch (e) {
          problems.push(`${at}: ${e instanceof Error ? e.message : String(e)}`);
        }
      });
    });
  return { formulas, problems };
}
