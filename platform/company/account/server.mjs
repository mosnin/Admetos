// The build embeds only the reviewed UI and fictional study assets.
// The account record is supplied at runtime, separate from every artifact.
const files = /* ASSETS */ {};
const secure = {
  "Cache-Control": "private, no-store",
  "Referrer-Policy": "no-referrer",
  "X-Content-Type-Options": "nosniff",
  "Cross-Origin-Resource-Policy": "same-origin",
};
function deny(status) {
  return new Response(null, { status, headers: secure });
}
export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    if (req.method !== "GET" && req.method !== "HEAD") return deny(405);
    if (url.pathname === "/api/account") {
      if (req.method !== "GET") return deny(405);
      if (url.search) return deny(400);
      const id = req.headers.get("oai-authenticated-user-id")?.trim();
      const email = req.headers
        .get("oai-authenticated-user-email")
        ?.trim()
        .toLowerCase();
      if (!id || !email || req.headers.get("sec-fetch-site") === "cross-site")
        return deny(403);
      let record;
      try {
        record = JSON.parse(env.ADMETOS_REVIEW);
      } catch {
        return deny(503);
      }
      if (record?.owner !== email) return deny(403);
      if (!record?.view?.spaces?.length) return deny(503);
      return Response.json(record.view, {
        headers: { ...secure, Vary: "oai-authenticated-user-id" },
      });
    }
    if (url.pathname === "/sample")
      return Response.redirect(new URL("/sample/", url).href, 302);
    const sample = url.pathname.startsWith("/sample/");
    let key = sample ? url.pathname.slice(8) : url.pathname.slice(1);
    if (!key || key === "index.html")
      key = sample ? "index.html" : "account.html";
    if (!Object.hasOwn(files, key)) return deny(404);
    const [mime, value] = files[key];
    const headers = { ...secure, "Content-Type": mime };
    if (mime.startsWith("text/html"))
      headers["Content-Security-Policy"] =
        "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self'; object-src 'none'; base-uri 'none'; form-action 'none'";
    if (req.method === "HEAD") return new Response(null, { headers });
    const raw = atob(value),
      bytes = new Uint8Array(raw.length);
    for (let i = 0; i < bytes.length; i++) bytes[i] = raw.charCodeAt(i);
    return new Response(
      new Response(bytes).body.pipeThrough(new DecompressionStream("gzip")),
      { headers },
    );
  },
};
