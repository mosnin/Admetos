// Run from the signup pilot after local registration. The two Workers, D1,
// issuer, test mail and vault are in memory. No deployed account is used.
const fs = require("node:fs");
const assert = require("node:assert/strict");
const { randomBytes } = require("node:crypto");

module.exports = async function verify({ accounts, db, jar, issuer, clientId, clientSecret, Miniflare }) {
  const common = {
    compatibilityDate: "2026-12-01",
    compatibilityFlags: ["fetch_redirect_error"],
    outboundService: () => new Response("External traffic disabled", { status: 503 }),
  };
  const account = async (r) => accounts.dispatchFetch(r.url, {
    method: r.method, headers: [...r.headers], redirect: "manual",
    ...(r.body ? { body: await r.arrayBuffer() } : {}),
  });
  const assets = () => new Response("local assets");
  const edge = new Miniflare({ workers: [
    {
      ...common, name: "edge", modules: true, scriptPath: process.argv[4],
      bindings: { DASHBOARD_READY: "true" },
      serviceBindings: { WEB: "web", ACCOUNTS: account, ASSETS: assets },
    },
    {
      ...common, name: "web", modules: true, scriptPath: process.argv[3],
      durableObjects: { VAULT: { className: "SessionVault", useSQLite: true } },
      serviceBindings: { ACCOUNTS: account, ASSETS: assets, EVENTS: () => Response.json({ activity: [] }) },
      bindings: {
        APP_ORIGIN: issuer, ISSUER: issuer, DASHBOARD_BASE: "/dashboard", SESSION_KEY: randomBytes(32).toString("base64"),
        CLIENT_ID: clientId, CLIENT_SECRET: clientSecret, EVENTS_URL: "https://events.invalid",
      },
    }
  ] });

  async function visit(path, form, context) {
    const url = new URL(path, issuer);
    assert.equal(url.origin, issuer);
    const headers = { accept: "text/html", "sec-fetch-mode":"navigate", "sec-fetch-dest":"document", cookie: [...jar].map(([k,v]) => k + "=" + v).join("; ") };
    if (context) headers["x-admetos-context"] = context;
    if (form) Object.assign(headers, { origin: issuer, "content-type": "application/x-www-form-urlencoded" });
    const res = await edge.dispatchFetch(url.href, {
      method: form ? "POST" : "GET", redirect: "manual", headers,
      ...(form ? {body: new URLSearchParams(form).toString()} : {}),
    });
    for (const line of res.headers.getSetCookie()) {
      const part = line.split(";")[0], i = part.indexOf("=");
      jar.set(part.slice(0, i), part.slice(i+1));
    }
    const body = await res.text();
    assert(res.status < 500, "Server error on " + url.pathname);
    return { context: res.headers.get("x-admetos-context"), status: res.status, next: res.headers.get("location"), body };
  }
  async function authorize(path, team) {
    let r = await visit(path);
    let picked = false;
    for (let i = 0; i < 16 && r.next; i++) {
      const url = new URL(r.next, issuer);
      if (url.pathname.startsWith("/dashboard")) {
        if (team) assert(picked, "Switch skipped the workspace picker");
        return url.pathname + url.search;
      }
      r = await visit(r.next);
      if (!r.next && ["/select-org", "/consent"].includes(url.pathname)) {
        const oauth_query = url.search.slice(1);
        if (url.pathname === "/select-org") {
          const orgId = team ? team.id : personal.id;
          assert(r.body.includes('value="' + orgId + '"'));
          picked = true;
          r = await visit("/select-org", {oauth_query, organizationId: orgId});
        } else {
          r = await visit("/consent", {oauth_query, accept: "true"});
        }
      }
      assert(r.next, "Authorization stopped on " + url.pathname + " (" + r.status + ")");
    }
    assert.fail("Authorization did not complete");
  }
  const personal = await db.prepare("SELECT id,slug FROM organization WHERE slug != 'pilot-workspace'").first();
  const team = await db.prepare("SELECT id,slug FROM organization WHERE slug = 'pilot-workspace'").first();
  try {
    assert.equal((await visit("/api/session")).status, 401);
    assert.equal((await visit("/auth/callback")).status, 400);
    assert.equal(await authorize("/auth/login?org=" + personal.slug + "&return_to=%2Fwork%3Fq%3Dtest"), "/dashboard/work?q=test");
    let previous;
    for (const [index, org] of [personal, team, personal].entries()) {
      if (index > 0) {
        assert.equal(await authorize("/auth/login?switch=1&return_to=/work&org=ignored", org), "/dashboard/");
      }
      const session = await visit("/api/session");
      const me = JSON.parse(session.body);
      assert(session.context);
      if (previous) {
        assert.equal((await visit("/api/setup", undefined, previous)).status, 409);
        assert.equal((await visit("/api/setup", {}, previous)).status, 409);
      }
      previous = session.context;
      assert.equal(me.workspace.id, org.id);
      assert.equal(me.workspace.personal, org === personal);
      assert.equal((await visit("/api/setup")).status, 200);
      assert.equal((await visit("/api/work")).status, 200);
      assert.equal((await visit("/dashboard/products?org="+org.slug)).status, 200);
      if (org === team) {
        assert.equal((await visit("/api/members")).status, 200);
      }
    }
    assert(!(await visit("/dashboard/overview")).body.includes('href="/admin"'));
    assert((await visit("/dashboard/workspaces")).body.includes("Pilot Workspace"));
    assert.equal((await visit("/dashboard/products?org=unrelated")).status, 403);
    const logout = await visit("/auth/logout", {});
    assert.equal(logout.status, 303);
    assert.equal(logout.next, "/login");
    assert.equal((await visit("/account")).next, "/login");
    assert.equal((await visit("/api/session")).status, 401);
    console.log("PASS isolated dashboard registration, OAuth callback, deep link, two workspace changes, scope, account routes and web logout");
  } finally {
    await edge.dispose();
  }
};
