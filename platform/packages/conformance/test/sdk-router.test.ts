import { beforeAll, expect, it } from "vitest";
import { IDEMPOTENCY_META, IF_MATCH_META, RECEIPT_ID_HEADER } from "@admetos/contracts";
import { defineApp, routeApp, serveApp, ToolRefusal, type Handlers, type ToolContext } from "@admetos/sdk/app";
import { appAudience } from "@admetos/sdk/auth";
import { admission, geometry, homeName, homeOf } from "@admetos/sdk/geometry";
import { mockIssuer, TEST_ORG, type MockIssuer } from "../src/issuer.js";
import { app, manifest, urn } from "./sdk-fixture.js";

let issuer: MockIssuer, token: string;
const grant = { installationId: "lifetime", revision: 1 };
const args = { urn, title: "Title", version: 0 };
const meta = { [IDEMPOTENCY_META]: "key", [IF_MATCH_META]: '"V1"', extra: "discard" };
const point = homeName(homeOf(TEST_ORG.id, urn));
const auth = () => ({ jwks: issuer.jwks, authorize: () => grant });
const tools = (write: Handlers<typeof app.tools>["write"]): Handlers<typeof app.tools> => ({
  write, change: write, remove: write, read: () => ({ title: "test" }), private: () => ({ title: "test" }),
});

beforeAll(async () => {
  issuer = await mockIssuer();
  token = await issuer.agentToken({ audience: appAudience("demo"), scope: "context:write" });
});

function request(method = "tools/call", name = "write") {
  return new Request(app.manifest.mcp.url, {
    method: "POST",
    headers: {
      authorization: "Bearer " + token, cookie: "private", "x-debug": "secret",
      "content-type": "application/json", [RECEIPT_ID_HEADER]: "ref1",
      "admetos-internal-route": "caller-provided",
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 17, method, params: { name, arguments: args, _meta: meta } }),
  });
}

it("does discovery locally and rebuilds a single minimal verified owner request", async () => {
  const received: ToolContext[] = [];
  const names: string[] = [];
  const seen: Request[] = [];
  const owner = serveApp(app, {
    ...auth(), owns: (name) => name === point,
    handlers: tools((ctx) => { received.push(ctx); return { version: 1 }; }),
  });
  const gate = admission({ total: 4, perCell: 4, perWorkspace: 4 }, geometry().split(""));
  const router = routeApp(app, {
    ...auth(), admission: gate,
    owner(name) {
      names.push(name);
      return { async fetch(req) {
        seen.push(req.clone());
        const reply = await owner.fetch(req);
        reply.headers.set("set-cookie", "private");
        return reply;
      } };
    },
  });
  expect((await router.fetch(request("tools/list"))).ok).toBe(true);
  expect((await router.fetch(request("tools/call", "remove"))).ok).toBe(true);
  expect((await owner.fetch(request())).status).toBe(403);
  expect(names).toHaveLength(0);
  const res = await router.fetch(request());
  expect(names).toEqual([point]);
  expect(seen).toHaveLength(1);
  const req = seen[0]!;
  expect(req.redirect).toBe("manual");
  expect(req.headers.has("cookie") || req.headers.has("x-debug")).toBe(false);
  expect(req.headers.get("admetos-internal-route")).not.toBe("caller-provided");
  expect(await req.text()).not.toContain("discard");
  expect(received).toHaveLength(1);
  expect(received[0]).toMatchObject({ idempotencyKey: "key", ifMatch: '"V1"', receiptId: "ref1", route: { cell: "" } });
  expect(received[0]!.traceparent.split("-")[1]).toBe(res.headers.get("traceparent")!.split("-")[1]);
  expect(JSON.stringify(received)).not.toContain(token);
  expect(res.headers.has("set-cookie")).toBe(false);
  expect(await res.json()).toMatchObject({ result: { structuredContent: { version: 1 } } });
  expect(gate.stats().active).toBe(0);
});

it("rejects incompatible rolling definitions and missing owner checks", async () => {
  const changed = defineApp({ manifest, tools: { ...app.tools, private: { ...app.tools.private, agents: true } } });
  let effects = 0;
  const handlers = tools(() => { effects++; return { version: 1 }; });
  const owners = [
    serveApp(changed, { ...auth(), handlers, owns: () => true }),
    serveApp(app, { ...auth(), handlers }),
    serveApp(app, { ...auth(), handlers, owns: () => false }),
    serveApp(app, { ...auth(), handlers, owns: () => true, authorize: () => ({ ...grant, revision: 2 }) }),
  ];
  for (const owner of owners) {
    const res = await routeApp(app, { ...auth(), owner: () => owner }).fetch(request());
    expect(res.status).toBe(403);
  }
  expect(effects).toBe(0);
  const untargeted = defineApp({ manifest, tools: { check: { ...app.tools.read, policy: { effect: "read" } } } });
  expect(() => routeApp(untargeted, { ...auth(), owner: () => owners[0]! })).toThrow(/target/);
});

it("treats an unusable reply as ambiguous, drops private details and never retries", async () => {
  const replies = [
    async () => Response.redirect("https://redirect.example"),
    async () => { throw new ToolRefusal("conflict"); },
    async () => Response.json({ jsonrpc: "2.0", id: 17, result: { content: [], structuredContent: { secret: 1 } } }),
    async () => new Response("secret", { status: 503, headers: { "x-debug": "secret" } }),
  ];
  for (const deliver of replies) {
    let sends = 0;
    const router = routeApp(app, {
      ...auth(), owner: () => ({ fetch: () => { sends++; return deliver(); } }),
    });
    const res = await router.fetch(request());
    expect(sends).toBe(1);
    expect(res.status).toBe(502);
    expect(res.headers.has("location") || res.headers.has("x-debug")).toBe(false);
    expect(await res.text()).toBe("");
  }
});
