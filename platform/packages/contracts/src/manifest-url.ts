import * as z from "zod";

// The wire spelling matters. A URL parser alone can normalize whitespace,
// backslashes, a missing authority delimiter or an explicit default port.
const https = /^https:\/\/[^\s\x00-\x1f\x7f\\/?#@{}]+(?:[/?#][^\s\x00-\x1f\x7f\\{}]*)?$/;
export const HttpsUrl = z.string().max(2048).regex(https, "must be https without credentials").url({ abort: true });
const endpoint = /^https:\/\/[^\s\x00-\x1f\x7f\\/?#@{}]+(?:[/?][^\s\x00-\x1f\x7f\\{}#]*)?$/;
export const HttpsEndpoint = z.string().max(2048).regex(endpoint, "must be https without credentials or fragments").url({ abort: true });

/**
 * Find the slot after the platform URL parser has normalized the fixed
 * components. An opaque identifier can be legal as a record name and
 * still disappear as an entire path segment. Preserve its exact spelling.
 */
function expandsExactly(value: string, slot: "id" | "urn", encoded: string): boolean {
  try {
    const token = `{${slot}}`;
    const a = new URL(value.replace(token, "a"));
    const b = new URL(value.replace(token, "b"));
    if (a.protocol !== "https:" || a.username || a.password || a.origin !== b.origin || a.href === b.href) return false;
    const left = a.href, right = b.href;
    let i = 0;
    while (i < left.length && left[i] === right[i]) i++;
    if (left[i] !== "a" || right[i] !== "b" || left.slice(i + 1) !== right.slice(i + 1)) return false;
    const result = new URL(value.replace(token, encoded));
    return a.origin === result.origin && result.href === left.slice(0, i) + encoded + left.slice(i + 1);
  } catch {
    return false;
  }
}

/** The slot belongs to the path, query or fragment. It cannot determine the origin. */
export function httpsTemplate(slot: "id" | "urn", limit: number) {
  // RFC 6570 simple expansion with one fixed variable. Emit the same
  // pattern for validators which treat format as an annotation.
  const pattern = new RegExp(String.raw`^https://[^\s\x00-\x1f\x7f\\/?#@{}]+[/?#][^\s\x00-\x1f\x7f\\{}]*\{${slot}\}[^\s\x00-\x1f\x7f\\{}]*$`);
  return z.string().max(limit).regex(pattern, `https template with exactly one {${slot}}`)
    .refine((value) => value.length <= limit && expandsExactly(value, slot, "record"), "invalid https template")
    .meta({ format: "uri-template" });
}

export const ObjectTemplate = httpsTemplate("id", 300);
export const OpenerTemplate = httpsTemplate("urn", 2048);

export function expandObjectTemplate(template: string, id: string): string | null {
  if (!ObjectTemplate.safeParse(template).success) return null;
  const encoded = encodeURIComponent(id);
  return expandsExactly(template, "id", encoded) ? template.replace("{id}", encoded) : null;
}

/**
 * RFC 8252 native redirects are registered without a port. A runtime
 * binding can use an ephemeral port on that exact loopback IP.
 */
export const LoopbackRedirectUri = z.string().max(2048)
  .regex(/^http:\/\/(?:127\.0\.0\.1|\[::1\])(?:[/?][^\s\x00-\x1f\x7f\\{}#]*)?$/,
    "must be http://127.0.0.1/<path> or http://[::1]/<path>, without a port")
  .url({ abort: true });
