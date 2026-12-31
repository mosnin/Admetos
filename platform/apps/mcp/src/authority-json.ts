import { parseJson, utf8Chunks } from "@admetos/sdk/mcp-wire";

/**
 * Service replies use integer counters, timestamps in strings and unique
 * object members. Accept formatting and escaped strings from independent
 * implementations. Keep JSON.parse responsible for syntax and decoding.
 */
export async function readAuthorityJson(response: Response, limit: number, signal: AbortSignal) {
  let text = "";
  for await (const chunk of utf8Chunks(response, limit, signal)) text += chunk;
  signal.throwIfAborted();
  const value = parseJson(text);
  // On valid JSON each colon outside a string represents one member. Every
  // duplicate (including an escaped alias) strictly decreases the number
  // of members retained after parsing, even if a subtree is overwritten.
  let count = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (c === '"') {
      while (++i < text.length && text[i] !== '"') {
        if (text[i] === "\\") i++;
      }
    } else if (c === ":") count++;
    else if (c >= "0" && c <= "9") {
      while (i + 1 < text.length && text[i + 1]! >= "0" && text[i + 1]! <= "9") i++;
      const next = text[i + 1];
      if (next === "." || next === "e" || next === "E") throw Error("Expected service integer");
    }
  }
  function visit(item: unknown) {
    if (Array.isArray(item)) {
      for (const child of item) visit(child);
    } else if (item && typeof item === "object") {
      for (const k in item) if (Object.hasOwn(item, k)) {
        count--;
        visit((item as Record<string, unknown>)[k]);
      }
    } else if (typeof item === "number" && !Number.isSafeInteger(item)) {
      throw Error("Invalid service integer");
    }
  }
  visit(value);
  if (count) throw Error("Duplicate service member");
  return value;
}
