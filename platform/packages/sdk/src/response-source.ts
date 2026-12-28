/**
 * A Worker declares two response types. Browsers may expose opaque responses
 * or opaque redirects. Keep the same checks when compiling for either host.
 * An injected in-process transport can have an empty final URL.
 */
export function directResponse(res: Response, expected: string): boolean {
  const type: string = res.type;
  return !res.redirected && type !== "opaqueredirect" && type !== "opaque" && type !== "error" &&
    res.status >= 200 && (!res.url || res.url === expected);
}
