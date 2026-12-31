// Test pipe only. Never expose this fixture as a service or use real credentials.
// Resolve exclusively from the generated project and its installed dependencies.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { createInterface } from "node:readline";
import { join, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";

const dir = resolve(process.argv[2]);
const require = createRequire(join(dir, "package.json"));
const local = (path) => {
  const resolved = require.resolve(path);
  assert(resolved.startsWith(dir + sep), "Expected generated consumer code");
  return import(pathToFileURL(resolved).href);
};
const { mockIssuer, TEST_ORG, TEST_AGENT, recordingBus } = await local("@admetos/conformance");
const { ACCOUNTS_EVENT_TYPES, accountsUrn } = await local("@admetos/contracts");
const { appAudience } = await local("@admetos/sdk/auth");
const { createEvent } = await local("@admetos/sdk/events");
const { memoryStore } = await local("@admetos/sdk/storage");
const { notes } = await local("./dist/contract.js");
const { createService, createPublisher, registry } = await local("./dist/server.js");
const { id: app, mcp, auth } = notes.manifest;
const org = TEST_ORG.id, user = "usr_test0001", agent = TEST_AGENT.id;
const issuer = await mockIssuer();
const store = memoryStore();
store.transaction((tx) => {
  registry.install(tx, { orgId: org, accountsId: "ins_python0001", scopes: auth.scopes, expectedRevision: 0 });
  assert(registry.enroll(tx, { orgId: org, userId: user, role: "admin" }));
  assert(registry.admitAgent(tx, org, agent));
});
const service = createService({
  issuer: issuer.issuer, jwks: issuer.jwks, store, lookup: () => null,
  permit: (_tx, { principal }) => principal.org.id === org &&
    (principal.kind === "agent" ? principal.id === agent : principal.id === user),
});
const audience = appAudience(app), scope = "context:read context:write";
const identities = {
  agent: await issuer.agentToken({ audience, scope }),
  person: await issuer.accessToken({ audience, scope }),
  reader: await issuer.accessToken({ audience, scope: "context:read" }),
};
const bus = recordingBus({ app });
const requests = [];
const drain = () => createPublisher({
  onRequest: ({ operation, status }) => requests.push({ operation, status }),
  store, eventsUrl: bus.eventsUrl, fetch: bus.fetch,
  clientId: app, clientSecret: "offline-test-only",
}).drain();
const emit = (value) => process.stdout.write(JSON.stringify(value) + "\n");
// A local credential never traverses a network. Keep it out of the reports and logs.
emit({ app, url: mcp.url, org, agent, identities });
for await (const line of createInterface({ input: process.stdin, crlfDelay: Infinity })) {
  const msg = JSON.parse(line);
  if (msg.op === "withdraw") {
    const event = createEvent({
      source: "adm://accounts", orgid: org, actortype: "system", actorid: "accounts",
      type: ACCOUNTS_EVENT_TYPES.agentRevoked, subject: accountsUrn("agent", agent),
      data: { org, agentId: agent, by: user },
    });
    store.transaction((tx) => registry.apply(tx, event));
    emit({ applied: true });
  } else if (msg.op === "drain") {
    const report = await drain();
    const events = bus.stored.map(({ id, type, orgid, subject, data }) => ({ id, type, orgid, subject, data }));
    emit({ events, report, requests });
  } else {
    assert.equal(msg.op, "http");
    assert.equal(msg.url, mcp.url);
    const request = new Request(msg.url, { method: msg.method, headers: msg.headers, body: msg.body ?? undefined });
    const response = await service.fetch(request);
    emit({ status: response.status, headers: Object.fromEntries(response.headers), body: await response.text() });
  }
}
