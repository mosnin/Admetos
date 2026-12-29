/** Serve only the fingerprinted, bundled worker. Wasm is enabled just in
 * its isolated execution context. No page, API or file inherits this CSP.
 * Requests never forward session credentials to the asset fetch. */
export async function filesCalculation(req: Request, assets: { fetch: (request: Request) => Promise<Response> }) {
  const url = new URL(req.url);
  const name =
    /^\/(?:files-readers|api\/drive\/calculation)\/((?:calculate|unlock|age|message|epub|packed|text|static-page)\.worker-[A-Za-z0-9_-]{6,40}\.js)$/.exec(
      url.pathname,
    )?.[1];
  if (!name || req.method !== "GET" || url.search) return new Response(null, { status: 404 });
  const src = await assets.fetch(new Request(url.origin + "/assets/" + name));
  if (src.status !== 200 || !/(?:application|text)\/(?:java|ecma)script/i.test(src.headers.get("content-type") ?? ""))
    return new Response(null, { status: 404 });
  return new Response(src.body, {
    headers: {
      "content-type": "text/javascript; charset=utf-8",
      "cache-control": "public, max-age=31536000, immutable",
      "content-security-policy": name.startsWith("packed.")
        ? "default-src 'none'; script-src 'wasm-unsafe-eval'; connect-src 'none'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'"
        : !name.startsWith("calculate.")
          ? "default-src 'none'; script-src 'none'; connect-src 'none'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'"
          : "default-src 'none'; script-src 'wasm-unsafe-eval'; connect-src " +
            url.origin +
            "/assets/; object-src 'none'; base-uri 'none'; frame-ancestors 'none'",
      "x-content-type-options": "nosniff",
      "cross-origin-resource-policy": "same-origin",
      "referrer-policy": "no-referrer",
    },
  });
}
