// Adapted from Atrium (Apache-2.0), mosnin/agentic-dataroom@aec71af — modified for Candor
/**
 * The safe expression language. Tier rules, flow edges and a questionnaire
 * row's `when` are written by people and by agents, so they are never run
 * with eval or Function: an expression is a small JSON tree interpreted here
 * with a hard depth limit, and an unknown operator fails validation.
 *
 * Changes from Atrium: comments and the Candor use list; otherwise the
 * grammar and the evaluator are unchanged.
 */
import { z } from "zod";

export type Expr =
  | { op: "eq" | "neq" | "gt" | "gte" | "lt" | "lte"; path: string; value: Scalar }
  | { op: "in"; path: string; values: Scalar[] }
  | { op: "contains"; path: string; value: Scalar }
  | { op: "exists"; path: string }
  | { op: "and" | "or"; args: Expr[] }
  | { op: "not"; arg: Expr }
  | { op: "true" }
  | { op: "false" };

export type Scalar = string | number | boolean | null;

const scalar = z.union([z.string().max(1000), z.number(), z.boolean(), z.null()]);
const path = z
  .string()
  .min(1)
  .max(200)
  .regex(/^[A-Za-z_][A-Za-z0-9_]*(\.[A-Za-z0-9_]+)*$/, "invalid path");

export const MAX_EXPR_DEPTH = 12;

export const exprSchema: z.ZodType<Expr> = z.lazy(() =>
  z.union([
    z.object({ op: z.enum(["eq", "neq", "gt", "gte", "lt", "lte"]), path, value: scalar }).strict(),
    z.object({ op: z.literal("in"), path, values: z.array(scalar).max(200) }).strict(),
    z.object({ op: z.literal("contains"), path, value: scalar }).strict(),
    z.object({ op: z.literal("exists"), path }).strict(),
    z.object({ op: z.enum(["and", "or"]), args: z.array(exprSchema).min(1).max(50) }).strict(),
    z.object({ op: z.literal("not"), arg: exprSchema }).strict(),
    z.object({ op: z.literal("true") }).strict(),
    z.object({ op: z.literal("false") }).strict(),
  ]),
) as z.ZodType<Expr>;

export function exprDepth(e: Expr): number {
  switch (e.op) {
    case "and":
    case "or":
      return 1 + Math.max(0, ...e.args.map(exprDepth));
    case "not":
      return 1 + exprDepth(e.arg);
    default:
      return 1;
  }
}

/** Collect every path referenced by an expression (used for dependency checks). */
export function exprPaths(e: Expr, out: Set<string> = new Set()): Set<string> {
  switch (e.op) {
    case "and":
    case "or":
      e.args.forEach((a) => exprPaths(a, out));
      break;
    case "not":
      exprPaths(e.arg, out);
      break;
    case "true":
    case "false":
      break;
    default:
      out.add(e.path);
  }
  return out;
}

const FORBIDDEN_SEGMENTS = new Set(["__proto__", "prototype", "constructor"]);

export function getPath(ctx: unknown, p: string): unknown {
  let cur: unknown = ctx;
  for (const seg of p.split(".")) {
    if (FORBIDDEN_SEGMENTS.has(seg)) return undefined;
    if (cur === null || typeof cur !== "object") return undefined;
    if (!Object.prototype.hasOwnProperty.call(cur, seg)) return undefined;
    cur = (cur as Record<string, unknown>)[seg];
  }
  return cur;
}

function cmp(a: unknown, b: Scalar): number | null {
  if (typeof a === "number" && typeof b === "number") return a - b;
  if (typeof a === "string" && typeof b === "string") return a < b ? -1 : a > b ? 1 : 0;
  return null;
}

export function evaluate(e: Expr, ctx: unknown, depth = 0): boolean {
  if (depth > MAX_EXPR_DEPTH) throw new Error("expression too deep");
  switch (e.op) {
    case "true":
      return true;
    case "false":
      return false;
    case "and":
      return e.args.every((a) => evaluate(a, ctx, depth + 1));
    case "or":
      return e.args.some((a) => evaluate(a, ctx, depth + 1));
    case "not":
      return !evaluate(e.arg, ctx, depth + 1);
    case "exists": {
      const v = getPath(ctx, e.path);
      return v !== undefined && v !== null && v !== "" && !(Array.isArray(v) && v.length === 0);
    }
    case "eq":
      return getPath(ctx, e.path) === e.value;
    case "neq":
      return getPath(ctx, e.path) !== e.value;
    case "in": {
      const v = getPath(ctx, e.path);
      return e.values.some((x) => x === v);
    }
    case "contains": {
      const v = getPath(ctx, e.path);
      if (Array.isArray(v)) return v.includes(e.value);
      if (typeof v === "string" && typeof e.value === "string") return v.toLowerCase().includes(e.value.toLowerCase());
      return false;
    }
    case "gt":
    case "gte":
    case "lt":
    case "lte": {
      const c = cmp(getPath(ctx, e.path), e.value);
      if (c === null) return false;
      return e.op === "gt" ? c > 0 : e.op === "gte" ? c >= 0 : e.op === "lt" ? c < 0 : c <= 0;
    }
  }
}

export function parseExpr(input: unknown): Expr {
  const e = exprSchema.parse(input);
  if (exprDepth(e) > MAX_EXPR_DEPTH) throw new Error("expression too deep");
  return e;
}
