import { parseJson } from "@admetos/sdk/mcp-wire";

/**
 * For a valid, depth-bounded JSON document every member has exactly
 * one colon outside a string. Parsing a duplicate (including an escaped
 * alias) loses at least one member. Compare counts before trusting pins.
 */
export function distinctJson(bytes: Uint8Array) {
  const text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
  const parsed = parseJson(text);
  let quoted = false;
  let fields = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted && c === "\\") i++;
    else if (c === '"') quoted = !quoted;
    else if (!quoted && c === ":") fields++;
  }
  function count(value: unknown): void {
    if (value && typeof value === "object") {
      if (Array.isArray(value)) {
        for (const item of value) count(item);
      } else {
        for (const key in value) if (Object.hasOwn(value, key)) {
          fields--;
          count((value as Record<string, unknown>)[key]);
        }
      }
    }
  }
  count(parsed);
  if (fields !== 0) throw Error("Duplicate JSON member");
  return parsed;
}
