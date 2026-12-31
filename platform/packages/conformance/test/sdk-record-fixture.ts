import { DatabaseSync } from "node:sqlite";
import { toolAction } from "@admetos/contracts";
import { z, type ToolContext } from "@admetos/sdk/app";
import { geometry, type Geometry } from "@admetos/sdk/geometry";
import { memoryStore, sqliteStore } from "@admetos/sdk/storage";
import { app, urn } from "./sdk-fixture.js";

const grant = { installationId: "install.demo.1", revision: 1 };
const org = "org_example1";
const schema = z.strictObject({ title: z.string() });
const note = { title: "Hello" };
const config = { app, kind: "profile", schema, schemaVersion: 1, current: () => grant };
const publish = { app, current: () => grant, clientId: "demo", clientSecret: "test-only", onRequest: () => {} };
const traceparent = "00-11111111111111111111111111111111-2222222222222222-01";

async function context(tool: "read" | "write" | "remove", key = "one", options: {
  orgId?: string; subject?: string; cut?: Geometry; id?: string; agent?: boolean; version?: number;
} = {}): Promise<ToolContext> {
  const { orgId = org, subject = urn, cut = geometry(), id = "usr_test0001", agent = false, version = 0 } = options;
  const args = tool === "read" ? { urn: subject } : { urn: subject, ...note, version };
  const declaration = app.manifest.mcp.tools.find((d) => d.name === tool);
  const action = await toolAction("demo", tool, declaration, args);
  return {
    action, appId: "demo", grant, traceparent, idempotencyKey: key, signal: new AbortController().signal,
    route: cut.route(orgId, subject),
    principal: {
      ...(agent ? { kind: "agent" as const, role: "agent" as const, id: "agt_test0001" } :
        { kind: "person" as const, role: "member" as const, id }),
      org: { id: orgId, slug: "example" }, delegation: [], scopes: ["context:read", "context:write"],
      issuedAt: Math.floor(Date.now() / 1000), expiresAt: Math.floor(Date.now() / 1000) + 300,
    },
  };
}

function sqlite() {
  const db = new DatabaseSync(":memory:");
  return { store: sqliteStore(db), close: () => db.close() };
}
function local() { return { store: memoryStore(), close: () => {} }; }

export { config, context, grant, local, note, org, publish, sqlite };
