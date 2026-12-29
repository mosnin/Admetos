// Run from platform with an already bundled Worker. Every binding here is local.
// Use the Miniflare 4 harness with the repository's workerd binary, see docs/signup-pilot.md.
const { Miniflare } = require(process.env.PILOT_MINIFLARE || "miniflare");
const fs = require("node:fs");
const assert = require("node:assert/strict");
const { createHmac, randomBytes } = require("node:crypto");
const { execFileSync } = require("node:child_process");
const issuer = "https://admetos.si";
const email = "trial@example.com";

function totp(key, at = Date.now()) {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  let bits = "";
  for (const ch of key.replace(/=+$/, "").toUpperCase()) bits += alphabet.indexOf(ch).toString(2).padStart(5, "0");
  const secret = Buffer.from((bits.match(/.{8}/g) ?? []).map((b) => parseInt(b, 2)));
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(at / 1000 / 30)));
  const mac = createHmac("sha1", secret).update(counter).digest();
  const offset = mac[mac.length - 1] & 0xf;
  return String((mac.readUInt32BE(offset) & 0x7fffffff) % 1_000_000).padStart(6, "0");
}

function migrations() {
  // Preserve complete SQLite statements, including triggers with internal delimiters.
  return JSON.parse(execFileSync("python3", ["-c", `
import json, sqlite3, pathlib
statements = []
statement = ""
for file in sorted(pathlib.Path("apps/accounts/migrations").glob("*.sql")):
    for char in file.read_text() + "\\n":
        statement += char
        if char == ";" and sqlite3.complete_statement(statement):
            statements.append(statement.strip())
            statement = ""
assert statements
print(json.dumps(statements))
`], { encoding: "utf8" }));
}

async function main() {
  assert(process.argv[2], "Pass the bundled Accounts module");
  const poggle = process.env.POGGLE_MANIFEST_JSON
    ? require("./verify-poggle.cjs")(process.env.POGGLE_MANIFEST_JSON, process.env.POGGLE_MANIFEST_PIN)
    : null;
  const pilot = process.env.POGGLE_STACK_BROWSER === "1" ? require("./verify-poggle-stack.cjs") : null;
  const health = !pilot && process.env.POGGLE_HEALTH_BROWSER === "1" ? require("./verify-poggle-health.cjs") : null;
  const messages = [];
  let grant = "";
  const options = {
    modules: [
      { type: "ESModule", path: "main.mjs", contents: `
        import accounts from "./accounts.mjs";
        export default {
          async fetch(request, env, ctx) {
            // Miniflare dispatch uses fetch mode even for simulated document navigations.
            if (request.headers.get("accept") === "text/html") {
              request = new Request(request);
              request.headers.set("sec-fetch-mode", "navigate");
              request.headers.set("sec-fetch-dest", "document");
            }
            const owner = await (await env.TEST_ROLE.fetch("https://example.invalid/")).text();
            const EMAIL = { async send(message) {
              const result = await env.CAPTURE.fetch("https://example.invalid/", {
                method: "POST", body: JSON.stringify(message)
              });
              return result.json();
            }};
            const POGGLE_METERS = env.POGGLE_METERS || env.TEST_HEALTH && { async overview(...args) {
              return (await env.TEST_HEALTH.fetch("https://example.invalid/", {method:"POST", body:JSON.stringify(args)})).json();
            }};
            return accounts.fetch(request, { ...env, EMAIL, POGGLE_METERS, COMPANY_HOME:request.headers.get("x-test-home"), PLATFORM_OWNER_IDS: owner, OPERATOR_USER_IDS: owner }, ctx);
          }
        };` },
      { type: "ESModule", path: "accounts.mjs", contents: fs.readFileSync(process.argv[2], "utf8") },
    ],
    compatibilityDate: "2026-12-01",
    compatibilityFlags: ["fetch_redirect_error"],
    d1Databases: ["DB","POGGLE_CONTEXT"],
    outboundService: poggle?.outboundService ?? (() => new Response("External traffic disabled", { status: 503 })),
    serviceBindings: {
      TEST_ROLE: async () => new Response(grant),
      ...(health ? { TEST_HEALTH: async(request) => Response.json(health.report(...await request.json())) } : {}),
      CAPTURE: async (request) => {
        messages.push(await request.json());
        return Response.json({ messageId: "local" });
      },
    },
    bindings: {
      ISSUER: issuer,
      BETTER_AUTH_SECRET: randomBytes(32).toString("base64"),
      OPERATOR_USER_IDS: "",
      MAIL_FROM: "accounts@notify.admetos.si",
    },
  };
  const mf = new Miniflare(pilot ? pilot.stack(options) : options);
  const accounts = pilot ? "accounts" : undefined;
  try {
    const db = await mf.getD1Database("DB", accounts);
    for (const statement of migrations()) await db.prepare(statement).run();
    const jar = new Map();
    async function request(path, form, document) {
      const headers = { cookie: [...jar].map(([k, v]) => k + "=" + v).join("; ") };
      const options = { redirect: "manual", headers };
      if (form) {
        // A native form POST under no-referrer serializes its Origin as null.
        // Follow the policy of the page that supplied each form, including POST responses.
        assert(document?.body.includes('action="' + path + '"'), "Missing form for " + path);
        headers.origin = document.policy === "no-referrer" ? "null" : issuer;
        headers["content-type"] = "application/x-www-form-urlencoded";
        options.method = "POST";
        options.body = new URLSearchParams(form).toString();
      }
      const res = await mf.dispatchFetch(issuer + path, options);
      for (const line of res.headers.getSetCookie()) {
        const entry = line.split(";")[0], sep = entry.indexOf("=");
        jar.set(entry.slice(0, sep), entry.slice(sep + 1));
      }
      const body = await res.text();
      assert(res.status < 500, "Unexpected server error on " + path);
      return { status: res.status, loc: res.headers.get("location"), body, policy: res.headers.get("referrer-policy") };
    }
    // A cold request that never awaits auth initialization must not break subsequent calls.
    assert.equal((await request("/healthz")).status, 200);
    assert.equal((await request("/dashboard")).loc, "/login?next=%2Fdashboard");
    assert((await request("/login")).body.includes('value="/dashboard"'));
    const login = await request("/login?next=%2Faccount");
    assert.equal(login.status, 200);
    assert.equal((await request("/")).loc, "/login");
    const metadata = JSON.parse((await request("/.well-known/openid-configuration")).body);
    assert.equal(metadata.issuer, issuer);
    assert(JSON.parse((await request("/.well-known/jwks.json")).body).keys.length);
    const start = await request("/login", { email, next: "/account" }, login);
    assert.equal(start.status, 200);
    assert.equal(messages.length, 1);
    assert.equal(messages[0].to, email);
    const code = messages[0].text.match(/^\d{6}/)[0];
    const first = await request("/login/code", { email, code, next: "/account" }, start);
    assert.equal(first.loc, "/welcome?next=%2Faccount");
    const welcome = await request(first.loc);
    assert.equal(welcome.status, 200);
    const finish = await request("/welcome", { name: "Example Pilot", next: "/account" }, welcome);
    assert.equal(finish.loc, "/account");
    const account = await request("/");
    assert.equal(account.status, 200);
    assert(account.body.includes("Example Pilot"));
    assert(account.body.includes('href="/dashboard"'));
    const dashboard = await request("/dashboard");
    assert.equal(dashboard.status, 200);
    assert(dashboard.body.includes("Create a shared workspace"));
    assert(!dashboard.body.includes('href="/admin"'));
    assert.equal((await request("/admin")).status, 404);
    assert.equal((await request("/assets/platform.css")).status, 200);
    assert.equal((await request("/login")).loc, "/dashboard");
    const org = await request("/orgs", { name: "Pilot Workspace", slug: "pilot-workspace" }, account);
    assert.equal(org.loc, "/orgs/pilot-workspace");
    assert.equal((await request(org.loc)).status, 200);
    assert((await request("/dashboard")).body.includes("Pilot Workspace"));
    assert([403, 404].includes((await request("/operator/apps")).status));
    if (poggle) await poggle.unauthorized(request);
    assert.equal((await db.prepare("SELECT COUNT(*) AS n FROM user").first()).n, 1);
    console.log("PASS local signup, dashboard, organization creation and operator separation");
    // Only this isolated database and fake binding participate in enrollment.
    grant = (await db.prepare("SELECT id FROM user WHERE email=?").bind(email).first()).id;
    // The same verified session on the opt-in company build. No external traffic.
    const library = await mf.getD1Database("POGGLE_CONTEXT", accounts);
    const personal = await db.prepare("SELECT id,slug FROM organization WHERE metadata LIKE '%personal%'").first();
    assert(personal);
    for (const sql of [
      "CREATE TABLE poggle_library(organization TEXT,subject TEXT,revision TEXT)",
      "CREATE TABLE poggle_pages(organization TEXT,subject TEXT,revision TEXT,id TEXT,title TEXT,space TEXT,parent TEXT,version INTEGER,updated TEXT,url TEXT,body TEXT)",
      "CREATE TABLE poggle_checkpoints(organization TEXT,subject TEXT,id TEXT,page TEXT,title TEXT,body TEXT,updated TEXT,PRIMARY KEY(organization,subject,id))"
    ]) await library.prepare(sql).run();
    if (pilot) await pilot.verify({mf,issuer,jar,personal,db});
    if (health) await health.verify({mf,issuer,jar,personal,db});
    await library.prepare("INSERT INTO poggle_library VALUES(?,?,'test')").bind(personal.id,grant).run();
    await library.prepare("INSERT INTO poggle_pages VALUES(?,?,'test','brief','Example plan','Studio',null,3,?,'','private body')")
      .bind(personal.id,grant,new Date().toISOString()).run();
    async function company(path, body) {
      const headers = {cookie:[...jar].map(([k,v])=>k+"="+v).join("; "), "x-test-home":"true", origin:issuer, "content-type":"application/json"};
      return mf.dispatchFetch(issuer+path, {headers,redirect:"manual",...(body ? {method:"POST",body:JSON.stringify(body)}:{})});
    }
    assert((await (await company("/dashboard")).text()).includes("/assets/company/company.js"));
    const pathState="/company/state?org="+personal.slug;
    const snapshot=await (await company(pathState)).json();
    assert(!("products" in snapshot));
    assert(!JSON.stringify(snapshot).includes("Example plan"));
    assert(!JSON.stringify(snapshot).includes("private body"));
    assert.equal(snapshot.sources.runtime,false);
    assert.equal(snapshot.hasPoggle,true);
    assert(Array.isArray(snapshot.signIns));
    assert.equal((await company("/assets/company/example.js")).status,404);
    assert.equal((await company("/assets/company/account.js")).status,404);
    assert.equal((await company("/company/"+personal.slug+"/agents",{op:"list"})).status,404);
    assert.equal((await company("/company/"+personal.slug+"/note",{})).status,404);
    console.log("PASS cloud excludes private notes and product directory, no runtime without grant");
    if(process.env.COMPANY_BROWSER==="1")await require("./verify-company.cjs")({mf,issuer,jar,personal,library});
    const gate = await request("/admin");
    assert(gate.body.includes("Google Authenticator"));
    assert.equal((await request("/operator/apps")).loc, "/admin");
    const enroll = await request("/two-step/setup", {}, gate);
    const key = /id="totp-key">([^<]+)/.exec(enroll.body)?.[1];
    assert(key);
    const saved = await request("/two-step/confirm", { code: totp(key) }, enroll);
    assert.equal(saved.status, 200);
    assert(saved.body.includes("Continue to administration"));
    const prompt = await request("/admin");
    assert.equal((await request("/admin/verify", { code: totp(key) }, prompt)).loc, "/admin");
    assert.equal((await request("/operator/apps")).status, 200);
    if (poggle) await poggle.verify(request, db, process.env.POGGLE_BROWSER === "1" ? {mf,issuer,jar} : null);
    const now = new Date().toISOString();
    await db.prepare("INSERT INTO user(id,name,email,emailVerified,createdAt,updatedAt) VALUES(?,?,?,1,?,?)")
      .bind("usr_fixture","Local Fixture","fixture@example.com",now,now).run();
    const admin = await request("/admin");
    assert(admin.body.includes("fixture@example.com"));
    const path = "/admin/users/usr_fixture";
    const detail = await request(path);
    const change = { action: "suspend", confirm: "fixture@example.com", revision: "initial", reason: "request" };
    assert.equal((await request(path, change, detail)).status, 303);
    assert.equal((await request(path, change, detail)).status, 409);
    const suspended = await request(path);
    const revision = /name="revision" value="([^"]+)"/.exec(suspended.body)?.[1];
    assert(revision && suspended.body.includes("Restore access"));
    assert.equal((await request(path, { ...change, action: "restore", revision }, suspended)).status, 303);
    assert.equal((await db.prepare("SELECT count(*) as n FROM auditLog WHERE userId='usr_fixture'").first()).n, 2);
    assert((await request("/dashboard")).body.includes('href="/admin"'));
    let dashboardClient;
    if (process.argv[3]) {
      const manifest = fs.readFileSync("apps/web/admetos-app.json", "utf8");
      const review = await request("/operator/apps/review", { manifest }, await request("/operator/apps"));
      const registered = await request("/operator/apps", { manifest }, review);
      const clientId = /id="client-id">([^<]+)/.exec(registered.body)?.[1];
      const clientSecret = /id="client-secret">([^<]+)/.exec(registered.body)?.[1];
      assert(clientId && clientSecret, "Local registration failed");
      dashboardClient = { clientId, clientSecret };
    }
    grant = "";
    assert.equal((await request("/admin")).status, 404);
    console.log("PASS local owner enrollment, app access, suspension, duplicate refusal, restoration, audit and removal");
    if (dashboardClient) {
      await require("../../web/scripts/verify-dashboard.cjs")({
        accounts: mf, db, jar: new Map(jar), issuer, ...dashboardClient, Miniflare
      });
    }
  } finally {
    await mf.dispose();
  }
}
main().catch((error) => { console.error(error); process.exitCode = 1; });
