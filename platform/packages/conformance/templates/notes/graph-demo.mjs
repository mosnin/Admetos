// Offline only. The source task and gateway are fixtures. The application,
// agent host, receipt, record view and outbox are the installed SDK.
import { strict as assert } from "node:assert";
import { mockIssuer, recordingBus, TEST_AGENT, TEST_ORG } from "@admetos/conformance";
import {
  MCP_AUDIENCE, RECORD_VIEW_PATH, UNTRUSTED_INPUT_META, UNTRUSTED_OUTPUT_META,
  federatedToolName, formatUrn, recordViewOf,
} from "@admetos/contracts";
import { appAudience } from "@admetos/sdk/auth";
import { connectGateway } from "@admetos/sdk/gateway";
import { workspaceGraph } from "@admetos/sdk/graph";
import { memoryStore } from "@admetos/sdk/storage";
import { linkedNotes, linkedAccess, linkedService, linkedPublisher, draftFromTask } from "./dist/graph.js";

const issuer = await mockIssuer();
const store = memoryStore();
const app = linkedNotes.manifest.id;
const orgId = TEST_ORG.id, agentId = TEST_AGENT.id;
const task = formatUrn(app === "operate" ? "schedule" : "operate", "task", "rehearsal");
const note = formatUrn(app, "note", "room");
const pair = Object.freeze({ orgId, agentId, task, note });
store.transaction(tx => {
  linkedAccess.install(tx, { orgId, accountsId: "ins_example01", scopes: linkedNotes.manifest.auth.scopes, expectedRevision: 0 });
  assert(linkedAccess.admitAgent(tx, orgId, agentId));
});
const service = linkedService(pair, { store, issuer: issuer.issuer, jwks: issuer.jwks });
const bus = recordingBus({ app, issuer: issuer.issuer });
const publisher = linkedPublisher({
  store, eventsUrl: bus.eventsUrl, fetch: bus.fetch, clientId: app, clientSecret: "offline-test-only", onRequest() {},
});
const scope = "events:read context:read context:write";
const gatewayToken = await issuer.agentToken({ audience: MCP_AUDIENCE, scope });
const productToken = await issuer.agentToken({ audience: appAudience(app), scope: "context:read context:write" });
let reviewed, submitted = 0;
const title = "Schedule a rehearsal";

// A tiny transport for this test. Never give it real tokens or client traffic.
async function fixture(_url, init) {
  assert(new Headers(init.headers).get("authorization") === "Bearer " + gatewayToken);
  const rpc = JSON.parse(init.body);
  const respond = result => Response.json({ jsonrpc: "2.0", id: rpc.id, result });
  if (rpc.method === "initialize") return respond({ protocolVersion: "2025-11-25", capabilities: { tools: {} } });
  if (rpc.method === "notifications/initialized") return new Response(null, { status: 202 });
  assert.equal(rpc.method, "tools/call");
  const { name, arguments: args, _meta } = rpc.params;
  if (name === "admetos_brief" || name === "admetos_object") {
    const label = { app: "admetos", tool: name, since: new Date().toISOString() };
    let result;
    if (name === "admetos_brief") {
      assert.equal(args.urn, task);
      result = {
        urn: task, id: task, url: issuer.issuer + "/l/" + task, card: { is: "work", title, state: "open" },
        alsoKnownAs: [], neighbours: [], links: [], recent: [], openClaims: [],
      };
    } else {
      assert.equal(args.urn, note);
      // Echo the real accepted view into the fixture's exact-object response.
      const event = bus.stored[0];
      const view = recordViewOf(event, app, orgId);
      assert(view && view.visibility === "workspace" && event.subject === note);
      result = { urn: note, app, kind: "note", url: issuer.issuer + "/l/" + note, card: view.object, updated: event.time };
    }
    return respond({ content: [{ type: "text", text: JSON.stringify(result) }], structuredContent: result,
      _meta: { [UNTRUSTED_OUTPUT_META]: label } });
  }
  assert.equal(name, federatedToolName(app, "save"));
  assert.equal(args.urn, note);
  assert.deepEqual(_meta[UNTRUSTED_INPUT_META], reviewed.brief.untrusted);
  submitted++;
  rpc.params.name = "save";
  return service.fetch(new Request(linkedNotes.manifest.mcp.url, {
    method: "POST", headers: { authorization: "Bearer " + productToken, "content-type": "application/json" },
    body: JSON.stringify(rpc),
  }));
}

const host = {
  slug: TEST_ORG.slug, issuer: issuer.issuer, jwks: issuer.jwks, token: () => gatewayToken,
  durationMs: 10_000, store: memoryStore(), fetch: fixture, onRequest() {},
};
const intent = { requestId: "reserve-room", version: 0 };
const turn = await draftFromTask(pair, host, intent, (text, request) => {
  if (text !== "Reserve Room 12") return false;
  reviewed = request;
  return true;
});

// The model sees the projected JSON as data, plus exactly one proposal tool.
function propose(context, tools) {
  assert.deepEqual(JSON.parse(context.content), {
    untrusted: true, truncated: false, hasAliases: false, data: { kind: "work", title },
  });
  const shown = JSON.stringify([tools, context]);
  for (const privateField of [task, note, orgId, agentId, intent.requestId]) assert(!shown.includes(privateField));
  assert.equal(tools.length, 1);
  const [tool] = tools;
  const step = tool.inputSchema.properties.step.enum[0];
  return [{ id: "proposal", name: tool.name, arguments: { step, value: { text: "Reserve Room 12" } } }];
}
const offer = turn.offer(["save"]);
const reply = await offer.respond(propose(turn.context, offer.tools));
assert.equal(reply.kind, "write");
assert.equal(reply.submission.kind, "attempted");
assert.equal(reply.submission.outcome.kind, "result");
assert.equal(reviewed.brief.urn, task);
assert.equal(reviewed.action.target, note);
assert.equal(submitted, 1);
assert.equal(bus.stored.length, 0);
assert.equal((await publisher.drain()).sent, 1);
assert.equal(bus.stored.length, 1);
assert(bus.requests.some(req => req.url === bus.eventsUrl + RECORD_VIEW_PATH));
assert.equal(bus.stored[0].id, reply.submission.outcome.value.eventId);
assert.deepEqual(bus.stored[0].data.links, [{ rel: "from", urn: task }]);
assert(!JSON.stringify(bus.stored).includes("Room 12"));

const client = await connectGateway({ slug: host.slug, fetch: fixture, token: host.token, mode: "all" });
const result = await workspaceGraph(client).object(note);
assert.deepEqual(result.value.card, { is: "document", title: "Task follow-up" });
assert.equal(result.untrusted.tool, "admetos_object");
console.log("The model fixture saw a task title. The host reviewed one edit. The event contained the card and link. The note body stayed private.");
