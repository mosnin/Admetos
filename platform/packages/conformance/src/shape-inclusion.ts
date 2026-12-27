import { canonicalJson, type AppContract } from "@admetos/contracts";

export type Inclusion = "contained" | "outside" | "unresolved";
type RecordSchema = AppContract["tools"][number]["inputSchema"];
type Scalar = string | number | boolean | null;
type Domain =
  | { type: "finite"; values: ReadonlySet<Scalar> }
  | { type: "integer"; min: number; max: number }
  | { type: "string" | "number" };
type Shape = { required: Set<string>; fields: Map<string, Domain> };

const keys = (obj: object, allowed: readonly string[]) => Object.keys(obj).every((k) => allowed.includes(k));
const dialect = "https://json-schema.org/draft/2020-12/schema";

/** Only nonempty scalar languages. No evaluation or resolution of references. */
function domain(raw: unknown): Domain | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return;
  const p = raw as Record<string, unknown>;
  if (!keys(p, ["type", "const", "enum", "minimum", "maximum"])) return;
  if (p.type !== "string" && p.type !== "number" && p.type !== "integer" && p.type !== "boolean" && p.type !== "null") return;
  if ("minimum" in p || "maximum" in p) {
    if (p.type !== "integer" || "enum" in p || "const" in p) return;
    if (("minimum" in p && !Number.isSafeInteger(p.minimum)) || ("maximum" in p && !Number.isSafeInteger(p.maximum))) return;
    const min = typeof p.minimum === "number" ? p.minimum : -Infinity;
    const max = typeof p.maximum === "number" ? p.maximum : Infinity;
    if (min <= max) return { type: "integer", min, max };
    return;
  }
  if ("enum" in p || "const" in p) {
    if ("enum" in p && "const" in p) return;
    const items = "enum" in p ? p.enum : [p.const];
    if (!Array.isArray(items) || !items.length || new Set(items).size !== items.length) return;
    for (const n of items) {
      const matches = p.type === "null" ? n === null : p.type === "integer" ? Number.isSafeInteger(n) : typeof n === p.type;
      if (!matches || (typeof n === "number" && !Number.isFinite(n))) return;
    }
    return { type: "finite", values: new Set<Scalar>(items) };
  }
  if (p.type === "null") return { type: "finite", values: new Set([null]) };
  if (p.type === "boolean") return { type: "finite", values: new Set([false, true]) };
  if (p.type === "integer") return { type: "integer", min: -Infinity, max: Infinity };
  return { type: p.type };
}

function shape(schema: RecordSchema): Shape | undefined {
  if (schema.type !== "object" || schema.additionalProperties !== false ||
      ("$schema" in schema && schema.$schema !== dialect) ||
      !keys(schema, ["$schema", "type", "properties", "required", "additionalProperties"])) return;
  const fields = new Map<string, Domain>();
  for (const [name, rule] of Object.entries(schema.properties)) {
    const d = domain(rule);
    if (!d) return;
    fields.set(name, d);
  }
  const required = new Set(schema.required);
  if ([...required].some((k) => !fields.has(k))) return;
  return { required, fields };
}

function contains(d: Domain, value: Scalar): boolean {
  if (d.type === "finite") return d.values.has(value);
  if (d.type === "integer") return typeof value === "number" && Number.isInteger(value) && value >= d.min && value <= d.max;
  return typeof value === d.type;
}

function subset(a: Domain, b: Domain): boolean {
  if (a.type === "finite") return [...a.values].every((item) => contains(b, item));
  if (a.type !== "integer") return a.type === b.type;
  if (b.type === "number") return true;
  if (b.type === "integer") return b.min <= a.min && b.max >= a.max;
  if (b.type !== "finite" || !Number.isFinite(a.min) || !Number.isFinite(a.max)) return false;
  // No expansion of a potentially enormous interval.
  const size = BigInt(a.max) - BigInt(a.min) + 1n;
  return size === BigInt([...b.values].filter((item) => contains(a, item)).length);
}

function fits(source: Shape, reader: Shape): Inclusion {
  for (const key of reader.required) if (!source.required.has(key)) return "outside";
  for (const [key, offered] of source.fields) {
    const accepted = reader.fields.get(key);
    if (!accepted || !subset(offered, accepted)) return "outside";
  }
  return "contained";
}

/** Service upgrades keep old callers. On replies the service is the producer. */
export function readerDirections(oldSchema: RecordSchema, newSchema: RecordSchema, reply: boolean):
    { upgrade: Inclusion; rollback: Inclusion } {
  if (canonicalJson(oldSchema) === canonicalJson(newSchema)) return { upgrade: "contained", rollback: "contained" };
  const a = shape(oldSchema), b = shape(newSchema);
  if (!a || !b) return { upgrade: "unresolved", rollback: "unresolved" };
  const oldToNew = fits(a, b), newToOld = fits(b, a);
  return reply ? { upgrade: newToOld, rollback: oldToNew } : { upgrade: oldToNew, rollback: newToOld };
}
