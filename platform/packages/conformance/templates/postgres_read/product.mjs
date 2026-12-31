import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { z } from "zod";
import { MCP_STATELESS_VERSION, mcpDigest } from "@admetos/contracts";
import { bindMcpReadCatalog, postgresMcpReadRedemptions } from "@admetos/sdk/mcp";
import { createMcpReadAdapter, defineMcpLocalRead } from "@admetos/sdk/mcp-local";
import { recordStore } from "./store.mjs";

const file = name => readFileSync(new URL(name, import.meta.url));
const settings = JSON.parse(file("service.json"));
const manifest = JSON.parse(file("admetos.app.json"));
const { appId, issuer, url } = settings;
const tool = "get_record";
const files = [
  "product.mjs", "store.mjs", "__init__.py", "product.py", "record_store.py",
  "migrations/01-links.sql", "migrations/02-product.sql", "migrations/03-api.sql",
  "migrations/04-tickets.sql", "migrations/05-grants.sql",
];
const hashes = files.map(path => [path, createHash("sha256").update(file(path)).digest("hex")]);

function adapter(store) {
  const read = defineMcpLocalRead({
    name: tool, description: "Read the title of one assigned workspace record.",
    recordIdField: "id",
    input: z.strictObject({
      id: z.string().regex(/^[A-Za-z0-9_-]{1,80}$/u).meta({ title: "Id" }),
    }).meta({ title: "Lookup" }),
    output: z.strictObject({
      // JSON Schema, Python and PostgreSQL count Unicode code points.
      title: z.string().min(1).refine(value => value.length <= 320 && [...value].length <= 160)
        .meta({ title: "Title", maxLength: 160 }),
    }).meta({ title: "Title" }),
    // The joined grant proves the assignment. Add remaining domain rules here.
    authorize: (c, input) => c.kind === "person" && c.tool === tool && !!input.id,
    query: (c, input) => store.project(c, input.id),
  });
  return createMcpReadAdapter({ appId, url, reads: [read] });
}

export function definitions() {
  const catalog = bindMcpReadCatalog(manifest, adapter(null).bindings);
  if (catalog.appId !== appId || catalog.mcp.url !== url || catalog.mcp.protocolVersion !== MCP_STATELESS_VERSION ||
      manifest.mcp.tools.length !== 1 || manifest.mcp.tools[0].readTicket !== "fixed-single-use" ||
      new URL(issuer).origin !== issuer || !issuer.startsWith("https://") || new URL(url).origin === issuer) {
    throw Error("Check the product identity, ticket minimum and issuer");
  }
  return structuredClone({ manifest, listing: catalog.tools.map(t => t.wire) });
}

// Compare an independently retained digest. This covers the two adapter
// sources and their declarations. Verify installed binaries separately.
export async function review() {
  const { listing } = definitions();
  const pin = await mcpDigest(["admetos.postgres-read/v1", settings, manifest, listing, hashes]);
  return { pin, approved: false, hashes };
}

export async function service({ expected, reader, tickets, jwks }) {
  if ((await review()).pin !== expected || typeof jwks !== "function" || reader === tickets ||
      typeof reader?.query !== "function" || typeof tickets?.query !== "function") {
    throw Error("Supply a reviewed release, keys and two separate primary pools");
  }
  const store = recordStore(async (text, values) => (await reader.query(text, values)).rows, { issuer, appId, tool });
  return adapter(store).open({
    manifest, issuer, version: "1.0.0", jwks, lookup: store.lookup, lookupRecord: store.lookupRecord,
    redemptions: postgresMcpReadRedemptions(async (text, values) => (await tickets.query(text, values)).rows),
  });
}
