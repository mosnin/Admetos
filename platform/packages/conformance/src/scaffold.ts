import { mkdir, readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { isReservedAppId, MCP_STATELESS_VERSION, McpDestination, Slug } from "@admetos/contracts";
import { MCP_POSTGRES_READ_REDEMPTIONS_SQL, MCP_READ_REDEMPTIONS_SQL } from "@admetos/sdk/mcp";
import { checkWebhookEndpoint } from "@admetos/sdk/ssrf";

/** A starter is a private project. No network calls, module execution,
 * installs, git writes or overwrites. Its only example tool is a read. */
export async function scaffoldMcp(id: string, origin: string, directory: string,
  local: boolean | { workerIssuer: string } | { postgresIssuer: string } = false) {
  if (!Slug.safeParse(id).success || isReservedAppId(id, false)) throw new Error("Choose a non-reserved app id");
  const base = new URL(origin);
  if (base.origin !== origin || !McpDestination.safeParse(origin + "/mcp").success ||
      !checkWebhookEndpoint(origin + "/mcp").ok) throw new Error("Use a canonical public HTTPS origin");
  const { version } = JSON.parse(await readFile(new URL("../package.json", import.meta.url), "utf8")) as { version: string };
  if (!directory.trim()) throw new Error("Choose an empty destination");
  const target = resolve(directory);
  const app = id.split("-").filter(Boolean).map(v => v[0]!.toUpperCase() + v.slice(1)).join(" ");
  if (local) {
    const files = new Map<string, string>();
    const hosted = typeof local === "object";
    const postgres = hosted && "postgresIssuer" in local;
    const worker = hosted && !postgres;
    const source = postgres ? "postgres_read" : worker ? "worker-read" : "local-read";
    const template = (folder: string, file: string) =>
      readFile(new URL("../templates/" + folder + "/" + file, import.meta.url), "utf8");
    for (const file of ["README.md", "product.mjs", "product.test.mjs"]) {
      files.set(file, await template(source, file === "product.test.mjs" ? "checks.mjs" : file));
    }
    files.set("export.mjs", await template(postgres ? source : "local-read", "export.mjs"));
    if (hosted) {
      const issuer = postgres ? local.postgresIssuer : local.workerIssuer;
      const url = new URL(issuer);
      if (url.origin !== issuer || issuer === origin || url.port || base.port ||
          !McpDestination.safeParse(issuer + "/mcp").success || !checkWebhookEndpoint(issuer + "/mcp").ok) {
        throw Error("Use a distinct canonical public HTTPS issuer");
      }
    }
    if (!postgres) files.set("records.mjs", await template("local-read", "records.mjs"));
    if (postgres) {
      files.set("service.json", JSON.stringify({ issuer: local.postgresIssuer, appId: id, url: origin + "/mcp" }, null, 2) + "\n");
      for (const name of ["store.mjs", "record_store.py", "product.py", "check.py", "__init__.py"]) {
        files.set(name, await template(source, name));
      }
      for (const name of ["01-links", "02-product", "03-api", "05-grants"]) {
        const sql = await template(source, name + ".sql");
        files.set("migrations/" + name + ".sql", sql.replaceAll("__APP__", id));
      }
      files.set("migrations/04-tickets.sql", MCP_POSTGRES_READ_REDEMPTIONS_SQL + "\n");
    } else if (worker) {
      const schema = await template("local-read", "schema.sql");
      const pin = JSON.stringify(local.workerIssuer);
      files.set("issuer.mjs", "export const issuer = " + pin + ";\n");
      files.set("worker.mjs", await template(source, "worker.mjs"));
      files.set("wrangler.toml", `name = "admetos-${id}-mcp"
main = "worker.mjs"
compatibility_date = "2026-12-01"
compatibility_flags = ["nodejs_compat", "fetch_redirect_error"]
workers_dev = false
preview_urls = false
routes = []

[vars]
ISSUER = ${pin}
PUBLIC_URL = ${JSON.stringify(origin)}

[[d1_databases]]
binding = "DB"
database_name = "admetos-${id}-mcp"
database_id = "REPLACE_WITH_D1_ID"
migrations_dir = "migrations"
`);
      files.set("migrations/0001_records.sql", schema + "\n" + await template(source, "guard.sql"));
      files.set("migrations/0002_redemptions.sql", MCP_READ_REDEMPTIONS_SQL + "\n");
    } else {
      const schema = await template("local-read", "schema.sql");
      files.set("schema.sql", "PRAGMA foreign_keys = ON;\nPRAGMA recursive_triggers = ON;\n" + schema);
    }
    files.set("package.json", JSON.stringify({
      name: id + (postgres ? "-mcp-postgres" : worker ? "-mcp-worker" : "-mcp-local"), private: true, type: "module", engines: { node: ">=22.13" },
      scripts: { test: "node --test product.test.mjs", "mcp:export": "node export.mjs" },
      dependencies: { "@admetos/sdk": version, "@admetos/contracts": version, zod: "^4.6.7" },
      devDependencies: { "@admetos/conformance": version },
    }, null, 2) + "\n");
    files.set("admetos.app.json", JSON.stringify({
      manifestVersion: 1, id, name: app, homepage: origin, description: "Workspace records in " + app + ".",
      publisher: { name: app, url: origin },
      auth: {
        scopes: ["openid", "context:read"], ...(!hosted && { agents: { scopes: ["context:read"] } }),
        redirectUris: [origin + "/callback"], backchannelLogoutUri: origin + "/logout",
      },
      mcp: { url: origin + "/mcp", protocolVersion: MCP_STATELESS_VERSION, tools: [{
        name: "get_record", effect: "read", output: "untrusted",
        ...(hosted && { readTicket: "fixed-single-use" }),
        access: { scopes: ["context:read"], principals: hosted ? ["person"] : ["person", "agent"] },
      }] },
    }, null, 2) + "\n");
    await mkdir(target, { mode: 0o700 });
    if (hosted) await mkdir(resolve(target, "migrations"), { mode: 0o700 });
    for (const [name, text] of files) {
      await writeFile(resolve(target, name), text, { flag: "wx", mode: 0o600 });
    }
    return;
  }
  await mkdir(target, { mode: 0o700 });
  const files = {
    "package.json": JSON.stringify({
      name: id + "-mcp", private: true, type: "module", engines: { node: ">=20" },
      scripts: { test: "node --test product.test.mjs", "mcp:export": "node export.mjs" },
      dependencies: { "@admetos/contracts": version, "@admetos/sdk": version, zod: "^4.6.7" },
      devDependencies: { "@admetos/conformance": version },
    }, null, 2),
    "product.mjs": `import { z } from "zod";
import { defineMcpCatalog, defineMcpTool, createMcpProduct } from "@admetos/sdk/mcp";

const app = ${JSON.stringify(id)};
const name = ${JSON.stringify(app)};
const origin = ${JSON.stringify(origin)};

export function definitions(read) {
  const record = defineMcpTool({
    policy: {
      name: "get_record", effect: "read", output: "untrusted",
      access: { scopes: ["context:read"], principals: ["person"] },
    },
    description: "Read one visible record title by id in this workspace.",
    input: z.strictObject({ id: z.string().min(1).max(80) }),
    output: z.strictObject({ title: z.string().max(200) }),
    execute: (context, args) => read(context.principal, args.id, context.signal),
  });
  const catalog = defineMcpCatalog(app, origin + "/mcp", [record]);
  const manifest = {
    manifestVersion: 1, id: app, name, homepage: origin,
    description: "Workspace records in " + name + ".",
    publisher: { name, url: origin },
    auth: {
      ...catalog.auth, redirectUris: [origin + "/callback"],
      backchannelLogoutUri: origin + "/logout",
    },
    mcp: catalog.mcp,
  };
  return { catalog, manifest, listing: { tools: catalog.tools.map(t => t.wire) } };
}

// Supply your own identity and tenant-scoped database ports. Perform the
// object ACL check in read() using principal.org.id and principal.id.
export function service({ issuer, jwks, authorize, read, redemptions }) {
  if (!issuer || typeof read !== "function" || typeof authorize !== "function") throw Error("Supply issuer, authorize and read");
  return createMcpProduct({ catalog: definitions(read).catalog, issuer, jwks, version: "1", authorize, redemptions });
}`,
    "export.mjs": `import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { reviewMcpProduct } from "@admetos/conformance";
import { definitions } from "./product.mjs";

const out = process.argv[2];
if (!out || process.argv.length !== 3) throw Error("Supply a new output directory");
const { manifest, listing } = definitions(async () => { throw Error("No domain access in CI"); });
const review = await reviewMcpProduct(manifest, { listing });
if (!review.ok) throw Error(review.problems.join("\\n"));
await mkdir(out, { mode: 0o700 });
for (const [name, data] of Object.entries({ "admetos.app": manifest, "tools-list": listing, "review": review })) {
  await writeFile(join(out, name + ".json"), JSON.stringify(data, null, 2) + "\\n", { flag: "wx" });
}`,
    "product.test.mjs": `import test from "node:test";
import assert from "node:assert/strict";
import {
  reviewMcpProduct, TEST_MCP_OTHER_ORG_ID, TEST_ORG, verifyMcpDiscovery, verifyMcpPilotIsolation, verifyMcpPilotReads,
} from "@admetos/conformance";
import { definitions, service } from "./product.mjs";

test("the product and its manifest have the same tools", async () => {
  const { manifest, listing } = definitions(async () => { throw Error("No domain access in CI"); });
  const report = await reviewMcpProduct(manifest, { listing });
  assert.equal(report.ok, true, JSON.stringify(report));
});

test("local signed discovery lists the reviewed tools and reads no records", async () => {
  let reads = 0;
  const read = async () => { reads++; throw Error("No domain reads during discovery"); };
  const { manifest, listing } = definitions(read);
  const result = await verifyMcpDiscovery({
    manifest, listing,
    create: keys => service({ ...keys, authorize: async (_p, action) => action.purpose === "list", read }),
  });
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(reads, 0);
});

test("a signed read sees only the selected record and stops when access ends", async () => {
  const { manifest, listing } = definitions(async () => { throw Error("Definitions only"); });
  const result = await verifyMcpPilotReads({
    manifest, listing,
    cases: [{ principal: "person", role: "member", tool: "get_record",
      arguments: { id: "visible" }, expected: { title: "Example" }, deniedArguments: { id: "other" } }],
    create() {
      // Replace with your real access rules over isolated synthetic data.
      const membership = new Set(["usr_test0001"]);
      const canRead = (principal, id) => principal.org.id === TEST_ORG.id &&
        principal.kind === "person" && membership.has(principal.id) && id === "visible";
      const { catalog } = definitions(async (principal, id) => {
        if (!canRead(principal, id)) throw Error("Access denied");
        return { title: "Example" };
      });
      return {
        catalog, authorize: (p, action) => action.purpose === "call" && canRead(p, action.args?.id),
        revoke() { membership.clear(); },
      };
    },
  });
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(result.executions, 1);
  assert.equal(result.denials, 2);
});

test("the same record id stays separate when one of two workspaces revokes access", async () => {
  const { manifest, listing } = definitions(async () => { throw Error("Definitions only"); });
  const result = await verifyMcpPilotIsolation({
    manifest, listing,
    cases: ["member", "admin", "owner"].map(role => ({
      tool: "get_record", principal: "person", role,
      arguments: { id: "same" }, deniedArguments: { id: "private" },
      expected: { title: "First" }, other: { access: "allow", expected: { title: "Second" } },
    })),
    create() {
      const records = new Map([[TEST_ORG.id, "First"], [TEST_MCP_OTHER_ORG_ID, "Second"]]);
      const memberships = new Set(records.keys());
      const canRead = (who, id) => memberships.has(who.org.id) && who.kind === "person" &&
        who.id === "usr_test0001" && id === "same";
      const { catalog } = definitions(async (who, id) => {
        if (!canRead(who, id)) throw Error("Access denied");
        return { title: records.get(who.org.id) };
      });
      return {
        catalog, authorize: (who, action) => action.purpose === "call" && canRead(who, action.args?.id),
        revoke() { memberships.delete(TEST_ORG.id); },
      };
    },
  });
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(result.rolePairs, 3);
  assert.equal(result.executions, 15);
  assert.equal(result.denials, 6);
});

test("a request without a signed product permit cannot reach any handler", async () => {
  let calls = 0;
  const server = service({ issuer: "https://accounts.example.org",
    authorize: async () => { calls++; return false; },
    read: async () => { calls++; throw Error(); },
  });
  const res = await server.fetch(new Request(${JSON.stringify(origin + "/mcp")}, { method: "POST" }));
  assert.equal(res.status, 401);
  assert.equal(calls, 0);
});`,
    "README.md": `# ${app} MCP starter

This private module supplies a read-only declaration and a fetch handler. It has no database, issuer credential or allow-all implementation.

1. Install the matching Admetos packages from your trusted registry or locally packed artifacts. Run npm test. Discovery and read tests use temporary issuers and isolated data. The tests check a visible record, a refusal, a membership change and two workspaces with the same record id for every declared role. Keep fixtures isolated from real providers.
2. Replace the example domain and publisher details, scopes and OAuth routes. Implement service({ issuer, authorize, read }) using the current workspace, actor and record ACL. Mount the returned fetch on ${origin}/mcp with request limits. A read must perform no writes, implicit marking, spend or external side effects.
3. Run npm run mcp:export -- review-1. Compare the exported manifest and combined listing with the live fixture under test identities. Run admetos-conformance --mcp review-1/admetos.app.json --listing review-1/tools-list.json.
4. Pass the tenant, revocation, product ACL and transport tests. Review the Worker route and register the reviewed manifest through Accounts. Test an installation with a restricted connection.

Before allowing lifetime-limited read keys, supply redemptions to service. Generate a store with admetos-conformance --init-mcp-store d1 --out ./store-review (or postgres or convex) and run verifyMcpReadRedemptions with independent clients on one isolated primary.

For a write, add durable command storage, the product transaction or provider outbox, an explicit policy and reconciliation tests. Consult platform/docs/specs/mcp-product-guide.md in the Admetos repository before enabling writes or agents.`,
  };
  for (const [file, text] of Object.entries(files)) {
    await writeFile(resolve(target, file), text + "\n", { flag: "wx", mode: 0o600 });
  }
}
