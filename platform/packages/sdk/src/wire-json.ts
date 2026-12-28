import { AdmetosError } from "./http-core.js";

const invalidUnicode = /[\uD800-\uDFFF]/u;

/** Bound recursive validators and reject values whose JSON representation changes their meaning. */
function inspectJson(parsed: unknown, outgoing: boolean): number {
  let nodes = 0, members = 0;
  function check(v: unknown, depth: number): void {
    const code = outgoing ? "invalid_argument" : "invalid_response";
    if (++nodes > 100_000 || depth > 48) throw new AdmetosError(code);
    if (typeof v === "string" && invalidUnicode.test(v)) throw new AdmetosError(code);
    if (v === null || typeof v === "string" || typeof v === "boolean" || (typeof v === "number" && Number.isFinite(v))) return;
    if (typeof v !== "object") throw new AdmetosError(code);
    if (outgoing) {
      const proto = Object.getPrototypeOf(v);
      if (Array.isArray(v) ? proto !== Array.prototype || Object.keys(v).length !== v.length :
          proto !== Object.prototype && proto !== null) throw new AdmetosError(code);
      for (const [name, desc] of Object.entries(Object.getOwnPropertyDescriptors(v))) {
        if (Array.isArray(v) && name === "length") continue;
        if (desc.get || desc.set || !desc.enumerable || (Array.isArray(v) && !/^(0|[1-9][0-9]*)$/.test(name))) {
          throw new AdmetosError(code);
        }
      }
    }
    const values = Object.values(v);
    if (!Array.isArray(v)) {
      if (Object.keys(v).some(k => invalidUnicode.test(k))) throw new AdmetosError(code);
      members += values.length;
    }
    for (const child of values) check(child, depth + 1);
  }
  check(parsed, 0);
  return members;
}

export function encodeJson(value: unknown, max = 256 * 1024): string {
  inspectJson(value, true);
  const body = JSON.stringify(value);
  if (new TextEncoder().encode(body).length > max) throw new AdmetosError("payload_too_large");
  return body;
}

export function parseJson(text: string): unknown {
  let parsed: unknown;
  try { parsed = JSON.parse(text); }
  catch { throw new AdmetosError("invalid_response"); }
  // Each member contributes one colon outside a string. Counting after
  // parsing catches repeated names even if the key was escaped differently.
  let remaining = inspectJson(parsed, false);
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted && c === "\\") i++;
    else if (c === '"') quoted = !quoted;
    else if (!quoted && c === ":") remaining--;
  }
  if (remaining) throw new AdmetosError("invalid_response");
  return parsed;
}
