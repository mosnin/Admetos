import { type ToolPolicyDeclaration } from "@admetos/contracts";

const size = (s: string) => new TextEncoder().encode(s).length;
const object = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === "object" && !Array.isArray(v);

/** Intern only exact policy declarations with the name removed. Rows
 * point directly at the first copy in this product. No cross-product,
 * chained, forward, secret or caller-controlled content references. */
export function packDeclarations(tools: readonly ToolPolicyDeclaration[]) {
  const first = new Map<string, number>();
  return tools.map(({ name, ...declaration }, i) => {
    const key = JSON.stringify(declaration);
    const at = first.get(key);
    if (at !== undefined) return [name, at];
    first.set(key, i);
    return [name, declaration];
  });
}

/** Charge the exact expanded UTF-8 length before passing repeated values
 * to a validator. With a nonempty declaration D, [N,D] expands to
 * {"name":N,...D}, five more ASCII bytes. A reference also replaces
 * the decimal index with the size of the original serialized D.
 * Each product gets a new dictionary. The whole reply shares one budget. */
export function unpackDeclarations(raw: unknown, budget: { remaining: number }, invalid: () => Error) {
  if (!Array.isArray(raw) || !raw.length || raw.length > 500) throw invalid();
  const dictionary = new Map<number, { value: Record<string, unknown>; bytes: number }>();
  return raw.map((row: unknown, index: number) => {
    if (!Array.isArray(row) || row.length !== 2 || typeof row[0] !== "string") throw invalid();
    const [name, shape] = row;
    budget.remaining -= 5;
    if (Number.isSafeInteger(shape)) {
      const ref = dictionary.get(shape);
      if (!ref) throw invalid();
      budget.remaining -= ref.bytes - String(shape).length;
      if (budget.remaining < 0) throw invalid();
      return { name, ...ref.value };
    }
    if (budget.remaining < 0 || !object(shape) || "name" in shape || !("effect" in shape)) throw invalid();
    dictionary.set(index, { value: shape, bytes: size(JSON.stringify(shape)) });
    return { name, ...shape };
  });
}
