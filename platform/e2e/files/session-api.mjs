// Always send requests from the signed-in browser. This exercises the real
// account cookie and Files context checks, including for disposable samples.
import assert from "node:assert/strict";

export async function api(page, path, opts = {}) {
  return page.evaluate(
    async ({ path, body, ctx, raw, range, binary }) => {
      const headers = new Headers();
      if (ctx) headers.set("x-files-context", ctx);
      if (body !== undefined) headers.set("content-type", binary ? "application/octet-stream" : "application/json");
      if (range) headers.set("range", range);
      const value =
        binary === "base64"
          ? Uint8Array.from(atob(body), (c) => c.charCodeAt(0))
          : binary
            ? new TextEncoder().encode(body)
            : JSON.stringify(body);
      const r = await fetch("/api/" + path, {
        headers,
        credentials: "same-origin",
        redirect: "manual",
        ...(body !== undefined ? { method: "POST", body: value } : {}),
      });
      const result = {
        status: r.status,
        context: r.headers.get("x-files-context"),
        cache: r.headers.get("cache-control"),
        range: r.headers.get("content-range"),
      };
      if (!r.ok) return result;
      return { ...result, body: raw ? await r.text() : await r.json() };
    },
    { path, ...opts },
  );
}
export async function data(page, path, opts) {
  const result = await api(page, path, opts);
  assert(result.status >= 200 && result.status < 300, "Unexpected HTTP " + result.status + " for " + path.split("/").slice(0, 2).join("/"));
  return result.body;
}
