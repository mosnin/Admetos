/** Internal object branch of canonicalJson. Share the omission and
 * ordering rules when a known subtree already has a canonical encoding. */
export function canonicalRecord(value: object, encode: (value: unknown, key: string) => string) {
  const entries = Object.entries(value as Record<string, unknown>);
  entries.sort((a, b) => a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0);
  let out = "{";
  for (const [key, v] of entries) {
    if (v === undefined || typeof v === "function" || typeof v === "symbol") continue;
    if (out.length > 1) out += ",";
    out += JSON.stringify(key) + ":" + encode(v, key);
  }
  return out + "}";
}
