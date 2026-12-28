import * as z from "zod";

// The wire spelling matters. A URL parser alone can normalize whitespace,
// backslashes, a missing authority delimiter or an explicit default port.
const https = /^https:\/\/[^\s\x00-\x1f\x7f\\/?#@{}]+(?:[/?#][^\s\x00-\x1f\x7f\\{}]*)?$/;
export const HttpsUrl = z.string().max(2048).regex(https, "must be https without credentials").url({ abort: true });
const endpoint = /^https:\/\/[^\s\x00-\x1f\x7f\\/?#@{}]+(?:[/?][^\s\x00-\x1f\x7f\\{}#]*)?$/;
export const HttpsEndpoint = z.string().max(2048).regex(endpoint, "must be https without credentials or fragments").url({ abort: true });

/** The slot belongs to the path, query or fragment. It cannot determine the origin. */
export function httpsTemplate(slot: "id" | "urn", limit: number) {
  // RFC 6570 simple expansion with one fixed variable. Emit the same
  // pattern for validators which treat format as an annotation.
  const pattern = new RegExp(String.raw`^https://[^\s\x00-\x1f\x7f\\/?#@{}]+[/?#][^\s\x00-\x1f\x7f\\{}]*\{${slot}\}[^\s\x00-\x1f\x7f\\{}]*$`);
  return z.string().max(limit).regex(pattern, `https template with exactly one {${slot}}`)
    .refine((value) => {
      try {
        const address = new URL(value.replace(`{${slot}}`, "record"));
        return address.protocol === "https:" && !address.username && !address.password;
      } catch {
        return false;
      }
    }, "invalid https template")
    .meta({ format: "uri-template" });
}

/**
 * RFC 8252 native redirects are registered without a port. A runtime
 * binding can use an ephemeral port on that exact loopback IP.
 */
export const LoopbackRedirectUri = z.string().max(2048)
  .regex(/^http:\/\/(?:127\.0\.0\.1|\[::1\])(?:[/?][^\s\x00-\x1f\x7f\\{}#]*)?$/,
    "must be http://127.0.0.1/<path> or http://[::1]/<path>, without a port")
  .url({ abort: true });
