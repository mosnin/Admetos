// Offline fixture. The Events transport, directory and key store are simulated.
// The app's SDK, signature verification and membership change are real.
import assert from "node:assert/strict";
import { mockIssuer, TEST_ORG } from "@admetos/conformance";
import { ACCOUNTS_EVENT_TYPES, WEBHOOK_LIMITS, accountsUrn } from "@admetos/contracts";
import { createEvent } from "@admetos/sdk/events";
import { memoryStore } from "@admetos/sdk/storage";
import { webhookLookup, webhookRegistry } from "@admetos/sdk/subscriptions";
import { signWebhook } from "@admetos/sdk/webhooks";
import { notes, webhook } from "./dist/contract.js";
import { createService, registry } from "./dist/server.js";

const issuer = await mockIssuer();
const { manifest } = notes;
const store = memoryStore();
const orgId = TEST_ORG.id, userId = "usr_webhook01";
const installation = { id: "inst_sample", generation: 2 };
const target = manifest.events.subscribes.find(t => t.filter === ACCOUNTS_EVENT_TYPES.memberRemoved);
assert(target);
const member = () => store.transaction(tx => registry.member(tx, orgId, userId));
store.transaction(tx => {
  registry.install(tx, {
    orgId, accountsId: installation.id, accountsGeneration: installation.generation,
    scopes: manifest.auth.scopes, expectedRevision: 0,
  });
  assert(registry.enroll(tx, { orgId, userId, role: "member", membershipVersion: 1 }));
});
assert(member());

// Production hosts provide a durable secret store shared by all receivers.
// Never copy this fixture's process-local map into a deployment.
const keys = new Map();
const key = ({ orgId, appId, id }) => JSON.stringify([orgId, appId, id]);
const vault = {
  save(row) {
    assert(!keys.has(key(row.binding)));
    keys.set(key(row.binding), row);
  },
  read(ref) { return keys.get(key(ref)) ?? null; },
};
const service = createService({
  issuer: issuer.issuer, jwks: issuer.jwks, store, permit: () => false,
  lookup: webhookLookup({ manifest, endpoint: webhook, vault }),
});

const origin = "https://offline.example.org/v1/webhooks/";
let remote;
const binding = {
  webhookVersion: 1, appId: manifest.id, orgId, ...target, installation,
  id: "sub_" + "1".repeat(32), createdAt: Date.now(),
};
const secret = "whsec_" + Array.from(crypto.getRandomValues(new Uint8Array(32)), x => x.toString(16).padStart(2, "0")).join("");
const event = createEvent({
  orgid: orgId, type: target.filter, source: "adm://accounts", actortype: "system", actorid: "accounts",
  subject: accountsUrn("person", userId),
  data: { org: orgId, userId, role: "member", memberId: "mem_sample1", reason: "removed", by: "usr_test0001", membershipVersion: 2 },
});
async function deliver() {
  const body = JSON.stringify(event);
  const headers = {
    "content-type": "application/cloudevents+json",
    "admetos-subscription": binding.id,
    "admetos-signature": await signWebhook(secret, body),
  };
  const reply = await service.fetch(new Request(webhook, { method: "POST", headers, body }));
  assert.equal(reply.status, 204);
}
async function offlineEvents(url, init) {
  assert(url.startsWith(origin));
  const path = url.slice(origin.length);
  if (path === "prepare") {
    assert.deepEqual(JSON.parse(init.body), { ...target, webhookVersion: 1, orgId, appId: manifest.id });
    remote = { binding, state: "prepared", expiresAt: binding.createdAt + WEBHOOK_LIMITS.preparationMs };
    return Response.json({ ...remote, secret }, { status: 201 });
  }
  if (path === binding.id && init.method === "GET") return Response.json(remote);
  assert.deepEqual(JSON.parse(init.body), binding);
  if (path === binding.id + "/activate") {
    assert(vault.read(binding));
    remote = { binding, state: "active" };
    // First contact can precede the activation reply.
    await deliver();
    throw new Error("Activation reply lost");
  }
  assert.equal(path, binding.id + "/retire");
  remote = undefined;
  return Response.json({ retired: binding });
}
const host = () => webhookRegistry({
  orgId, manifest, vault, store, current: registry.webhookAuthority, token: "offline-only",
  baseUrl: "https://offline.example.org", fetch: offlineEvents,
});
const prepared = await host().prepare(target);
assert(!("secret" in prepared) && vault.read(prepared.binding));
console.log("The key is saved. Delivery has not started.");
await assert.rejects(host().activate(prepared.binding), { code: "unavailable", sent: true });
assert.equal(member(), null);
assert.equal((await host().inspect(prepared.binding)).state, "active");
console.log("The first signed event arrived before the reply. Membership ended.");
await deliver();
await host().retire(prepared.binding);
keys.delete(key(prepared.binding));
console.log("The duplicate was acknowledged. The subscription is retired.");
