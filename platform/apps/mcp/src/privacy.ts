import { knownSecrets, SCRUBBED, scrubJson, scrubText, secretForms } from "@admetos/contracts";

/** Reject a credential accidentally pasted in the message, including keys
 * and nested admetos_call arguments. Operates only on a parsed, bounded
 * JSON tree. The same transport can also supply a long-lived access key. */
export function carriesBearer(input: unknown, values: readonly string[]): boolean {
  const forms = [...new Set(values.filter(v => v.length >= 12).flatMap(secretForms))];
  const has = (text: string) => forms.some(f => text.includes(f));
  function visit(value: unknown): boolean {
    if (typeof value === "string") return has(value);
    if (!value || typeof value !== "object") return false;
    if (Array.isArray(value)) return value.some(visit);
    return Object.entries(value).some(([key, child]) => has(key) || visit(child));
  }
  return forms.length > 0 && visit(input);
}

/**
 * The caller and the service each supply at most one bearer. Both are
 * bounded by their transport. Neither belongs in a product response, even
 * when the product legitimately issues a different credential. Receives
 * parsed, byte-, depth- and node-bounded JSON only.
 */
export function productReply<T>(input: T, values: readonly (string | undefined)[], issued = false) {
  const secrets = values.filter((v): v is string => !!v);
  const prepared = issued ? { value: input, count: 0 } : scrubJson(input, knownSecrets(secrets));
  // A known value outside the general scrubber's size budget must still
  // stop at this boundary. Remove the containing field as a unit. Short
  // test tokens match whole fields only, never a letter of every word.
  const forms = [...new Set(secrets.flatMap(secretForms))];
  const contains = (text: string) => forms.some(f => f.length < 12 ? text === f : text.includes(f));
  let count = prepared.count;
  function visit(value: unknown): unknown {
    if (typeof value === "string") {
      if (!contains(value)) return value;
      count++;
      return SCRUBBED;
    }
    if (!value || typeof value !== "object") return value;
    if (Array.isArray(value)) return value.map(visit);
    const safe: [string, unknown][] = [];
    for (const [name, field] of Object.entries(value)) {
      // Never rename a sensitive key into a collision with a real one.
      if (contains(name) || (name.length >= 12 && scrubText(name).count > 0)) { count++; continue; }
      safe.push([name, visit(field)]);
    }
    return Object.fromEntries(safe);
  }
  const filtered = visit(prepared.value);
  return { value: (count === prepared.count ? prepared.value : filtered) as T, count };
}
