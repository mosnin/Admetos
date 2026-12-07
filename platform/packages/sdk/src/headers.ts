/**
 * The security headers every platform Worker answers with (Accounts, the bus,
 * billing, the MCP gateway), HTML and JSON alike. One set, so a new route or a
 * new Worker cannot quietly ship without them.
 *
 * A response that already names one of these keeps its own value: an Accounts
 * page sends a Content-Security-Policy that allows its same-origin styles and
 * script, and that is the one that applies. Everything else (JSON, redirects,
 * errors, Better Auth's endpoints) gets `DEFAULT_CSP`, which loads nothing.
 */

/** Loads nothing, may not be framed, and has no base URL or form target to hijack. */
export const DEFAULT_CSP = "default-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

/** Powerful browser features no platform page uses. */
export const PERMISSIONS_POLICY =
  "accelerometer=(), autoplay=(), camera=(), display-capture=(), geolocation=(), gyroscope=(), magnetometer=(), microphone=(), payment=(), usb=()";

/** The headers, lowercase. `content-security-policy` is `DEFAULT_CSP` unless the response sets its own. */
export const SECURITY_HEADERS: Readonly<Record<string, string>> = Object.freeze({
  "content-security-policy": DEFAULT_CSP,
  "strict-transport-security": "max-age=63072000; includeSubDomains",
  "x-content-type-options": "nosniff",
  "referrer-policy": "no-referrer",
  "x-frame-options": "DENY",
  "permissions-policy": PERMISSIONS_POLICY,
});

function fill(headers: Headers): void {
  for (const [name, value] of Object.entries(SECURITY_HEADERS)) {
    if (!headers.has(name)) headers.set(name, value);
  }
}

/**
 * Add the security headers a response does not already carry. Mutates it when
 * it can; a response with immutable headers (one fetched and passed through)
 * is copied once. A protocol switch (101) is returned untouched.
 */
export function withSecurityHeaders(res: Response): Response {
  if (res.status === 101) return res;
  try {
    fill(res.headers);
    return res;
  } catch {
    const copy = new Response(res.body, res);
    fill(copy.headers);
    return copy;
  }
}
