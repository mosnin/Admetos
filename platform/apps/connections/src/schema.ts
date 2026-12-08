/**
 * Checks a call's arguments against a direct tool's input schema before
 * anything reaches the platform (ADR 0045). The schemas are ours and use a
 * small subset of JSON Schema, so this checks exactly that subset: object
 * with required and closed properties; string with pattern, enum and
 * maxLength; integer with bounds; boolean; array of strings. Anything the
 * subset does not describe is refused, so an argument cannot carry a path
 * segment or a query string the schema did not allow.
 */
type Schema = Record<string, unknown>;

function checkValue(s: Schema, v: unknown): boolean {
  switch (s.type) {
    case "string": {
      if (typeof v !== "string" || v.length === 0) return false;
      if (typeof s.maxLength === "number" && v.length > s.maxLength) return false;
      if (Array.isArray(s.enum) && !s.enum.includes(v)) return false;
      if (typeof s.pattern === "string" && !new RegExp(s.pattern).test(v)) return false;
      return true;
    }
    case "integer":
      return Number.isSafeInteger(v) && (typeof s.minimum !== "number" || (v as number) >= s.minimum) && (typeof s.maximum !== "number" || (v as number) <= s.maximum);
    case "boolean":
      return typeof v === "boolean";
    case "array": {
      if (!Array.isArray(v)) return false;
      if (typeof s.maxItems === "number" && v.length > s.maxItems) return false;
      const items = (s.items ?? {}) as Schema;
      return v.every((x) => checkValue(items, x));
    }
    case "object":
      return checkObject(s, v);
    default:
      return false;
  }
}

function checkObject(s: Schema, v: unknown): boolean {
  if (!v || typeof v !== "object" || Array.isArray(v)) return false;
  const props = (s.properties ?? {}) as Record<string, Schema>;
  const required = (s.required ?? []) as string[];
  for (const r of required) if ((v as Record<string, unknown>)[r] === undefined) return false;
  for (const [k, x] of Object.entries(v as Record<string, unknown>)) {
    if (x === undefined) continue;
    const p = props[k];
    if (!p) return false;
    if (!checkValue(p, x)) return false;
  }
  return true;
}

export function argumentsMatch(schema: Schema, args: Record<string, unknown>): boolean {
  return checkObject(schema, args);
}
