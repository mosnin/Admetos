import { issuerKeys } from "@admetos/sdk/auth";
import { readJson } from "@admetos/sdk/mcp-wire";
import { service } from "./product.mjs";
import { issuer } from "./issuer.mjs";
import manifest from "./admetos.app.json" with { type: "json" };

// Pin an independent public issuer in the reviewed build. Only fetch its
// public keys. Never forward caller headers, follow redirects or use a
// gateway exchange binding. Network policy should allow only this origin.
const url = issuer + "/.well-known/jwks.json";
const jwks = issuerKeys(issuer, {
  async fetch(input, init) {
    if (String(input) !== url || (init?.method ?? "GET") !== "GET") throw Error("Unexpected issuer request");
    const timeout = AbortSignal.timeout(3000);
    const response = await fetch(url, {
      redirect: "error", headers: { accept: "application/jwk-set+json, application/json" }, signal: timeout,
    });
    if (response.status !== 200) {
      await response.body?.cancel();
      throw Error("Keys unavailable");
    }
    return Response.json(await readJson(response, 64 * 1024, timeout));
  },
});

const services = new WeakMap();
const unavailable = () => new Response(null, { status: 503, headers: { "cache-control": "no-store" } });

export default {
  async fetch(request, env) {
    try {
      if (env.ISSUER !== issuer || env.PUBLIC_URL !== manifest.homepage || manifest.mcp.url !== env.PUBLIC_URL + "/mcp" ||
          !env.DB || typeof env.DB.prepare !== "function" || typeof env.DB.withSession !== "function") return unavailable();
      let app = services.get(env.DB);
      if (!app) {
        app = service({ db: env.DB, issuer, jwks });
        services.set(env.DB, app);
      }
      const reply = await app.fetch(request);
      const headers = new Headers(reply.headers);
      headers.set("cache-control", "no-store");
      headers.set("x-content-type-options", "nosniff");
      return new Response(reply.body, { status: reply.status, headers });
    } catch {
      // No exception text, request body, token or membership data in logs.
      return unavailable();
    }
  },
};
