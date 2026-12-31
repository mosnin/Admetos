// Test-only identity and storage. Never import this module into the deployed server.
import { orgClaim, TEST_AGENT, TEST_ORG, type McpEndpoint, runConformance, recordingBus, checkDelivery, type FakePlatform } from "@admetos/conformance";
import { ACCOUNTS_EVENT_TYPES, RecordReceipt, accountsUrn, formatUrn, parseUrn } from "@admetos/contracts";
import { createEvent } from "@admetos/sdk/events";
import { appAudience } from "@admetos/sdk/auth";
import { memoryStore } from "@admetos/sdk/storage";
import { notes, webhook } from "./contract.js";
import { createPublisher, createService, enrollMember, registry } from "./server.js";
import { localWebsite } from "./local-web.js";

import { assessConformance } from "@admetos/conformance/assurance";

/**
 * Start each run with a fresh test owner. Supply the in-process test
 * gateway, configured with a read on this installation, to include client
 * discovery and sign-in. Never supply a live endpoint or user secrets.
 */
export async function exerciseNotes(gateway?: McpEndpoint) {
  const store = memoryStore();
  const browser = await localWebsite(store);
  const issuer = browser.fixture.authority;
  const sessions = new Map<string, string>();
  const secret = (org: string, type: string) => "offline-only." + org + "." + type;
  const accountsId = "ins_conformance_" + notes.manifest.id.replace(/[^A-Za-z0-9]/g, "_");
  function install(orgId: string) {
    store.transaction((tx) => {
      if (registry.state(tx, orgId)) return;
      registry.install(tx, { orgId, accountsId, scopes: notes.manifest.auth.scopes, expectedRevision: 0 });
    });
  }
  install(TEST_ORG.id);
  store.transaction((tx) => {
    registry.enroll(tx, { orgId: TEST_ORG.id, userId: "usr_test0001", role: "admin" });
    registry.admitAgent(tx, TEST_ORG.id, TEST_AGENT.id);
  });
  const service = createService({
    issuer: issuer.issuer, jwks: issuer.jwks, store,
    permit: () => true, // Test fixtures only. Real apps check record access here.
    lookup: ({ orgId, type }) => store.transaction((tx) => {
      const grant = registry.grant(tx, orgId);
      return grant ? { orgId, filter: type, secret: secret(orgId, type), installationId: grant.installationId } : null;
    }),
  });
  const urn = formatUrn(notes.manifest.id, "note", "welcome");
  const audience = appAudience(notes.manifest.id);
  const scope = "context:read context:write";
  const human = await issuer.accessToken({ audience, scope });
  const agent = await issuer.agentToken({ audience, scope });

  async function request(token: string, method: string, params: object, endpoint = service) {
    const response = await endpoint.fetch(new Request(notes.manifest.mcp.url, {
      method: "POST", headers: { authorization: "Bearer " + token, "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    }));
    if (!response.ok) return;
    const rpc = await response.json() as { result?: { structuredContent?: unknown; isError?: boolean; tools?: unknown[] } };
    return rpc.result?.isError ? undefined : rpc.result;
  }

  async function accepts(token: string, kind: "agent" | "person") {
    try {
      if ((await service.verify(token)).kind !== kind) return false;
      return !!(await request(token, "tools/call", { name: "get", arguments: { urn } }));
    } catch { return false; }
  }

  const args = { urn, version: 0, requestId: "welcome-1", value: { text: "Hello from a verified agent." } };
  const save = async () => RecordReceipt.parse((await request(agent, "tools/call", { name: "save", arguments: args }))?.structuredContent);
  const first = await save();
  if (first.version !== 1 || first.principal.kind !== "agent" || first.id !== (await save()).id) throw new Error("Duplicate change");
  const read = await request(human, "tools/call", { name: "get", arguments: { urn } });
  if (notes.tools.get.output.parse(read?.structuredContent).value?.text !== args.value.text) throw new Error("Missing note");

  const bus = recordingBus({ app: notes.manifest.id });
  const publisher = createPublisher({
    store, eventsUrl: bus.eventsUrl, fetch: bus.fetch,
    clientId: notes.manifest.id, clientSecret: "offline-test-only",
  });
  await publisher.drain();
  if (bus.stored.length !== 1 || bus.stored[0]?.id !== first.eventId) throw new Error("Missing notification");

  // Only the offline store exposes a snapshot. Count real rows, including tombstones and delivery bookkeeping.
  const part = (key: string) => key.startsWith("[") ? JSON.parse(key) as string[] : [];
  const lookup = (org: string, user: string) => store.transaction((tx) => registry.member(tx, org, user));
  // Each recovery starts with a new publisher. Only the owner's committed storage survives.
  const start = Date.now();
  function fresh() {
    const store = memoryStore();
    const orgId = TEST_ORG.id;
    store.transaction((tx) => {
      registry.install(tx, { orgId, accountsId, scopes: notes.manifest.auth.scopes, expectedRevision: 0 });
      registry.admitAgent(tx, orgId, TEST_AGENT.id);
    });
    const endpoint = createService({
      issuer: issuer.issuer, jwks: issuer.jwks, store, now: () => start,
      permit: () => true, lookup: () => null,
    });
    const credentials = { clientId: notes.manifest.id, clientSecret: "offline-test-only" };
    const admin = (now: number) => createPublisher({ store, ...credentials, now: () => now });
    return {
      async change() {
        const result = await request(agent, "tools/call", { name: "save", arguments: args }, endpoint);
        RecordReceipt.parse(result?.structuredContent);
      },
      async recover(platform: FakePlatform, now: number) {
        await createPublisher({ store, ...credentials, ...platform, now: () => now }).drain();
      },
      async deadLetters() { return admin(start).deadLetters(orgId).letters; },
      async redrive(id: string, now: number) { admin(now).redrive(orgId, id); },
    };
  }

  const exceptions: Record<string, string> = {
    REACTION_RULES: "Access events update local permissions only. This app emits events only for saved notes.",
  };
  if (!gateway) {
    exceptions.CLIENT_PROFILE_RULES = "Client sign-in runs on the workspace gateway. Exercise that endpoint separately.";
  }
  const suite = await runConformance({
    manifest: notes.manifest, spendingTools: [],
    mcpEndpoint: gateway, notApplicable: exceptions,
    publish: async (platform) => {
      const host = fresh();
      await host.change();
      await host.recover(platform, start);
    },
    ordering: {
      async events(key) {
        const org = TEST_ORG.id, userId = "usr_" + key.replaceAll("-", "");
        store.transaction((tx) => enrollMember(tx, { orgId: org, userId, role: "member", membershipVersion: 1 }));
        return ["admin", "member", "admin"].map((role, n) => createEvent({
          source: "adm://accounts", type: ACCOUNTS_EVENT_TYPES.memberRoleChanged, subject: accountsUrn("person", userId),
          orgid: org, actortype: "system", actorid: "accounts",
          data: { org, memberId: "mem_" + userId, userId, role, previousRole: n === 1 ? "admin" : "member",
            by: "usr_test0001", membershipVersion: n + 2 },
        }));
      },
      async state(subject) { return lookup(TEST_ORG.id, parseUrn(subject)!.id); },
    },
    webhookSecret: (e) => secret(e.orgid, e.type),
    receiveWebhook: async (body, headers) => (await service.fetch(new Request(webhook, { method: "POST", body, headers }))).status,
    members: {
      async seed({ org, userId, role, name }) {
        install(org);
        store.transaction((tx) => {
          if (!enrollMember(tx, { orgId: org, userId, role }, name)) throw new Error("Enrollment failed");
        });
        const cookie = await browser.signIn({ subject: userId, sessionId: crypto.randomUUID(), org: orgClaim(org, role) });
        sessions.set(JSON.stringify([org, userId]), cookie);
        const bearer = await issuer.accessToken({ audience, scope, sub: userId, org: orgClaim(org, role) });
        const work = { ...args, requestId: crypto.randomUUID(), urn: formatUrn(notes.manifest.id, "note", crypto.randomUUID()) };
        RecordReceipt.parse((await request(bearer, "tools/call", { name: "save", arguments: work }))?.structuredContent);
      },
      role: async (org, user) => lookup(org, user)?.role ?? null,
      workRecords: async (org) => store.snapshotForTests().filter(({ key }) => {
        const parts = part(key);
        return parts[2] === "record" && parts[3] === org;
      }).length,
    },
    teams: async (org, user) => lookup(org, user)?.teams ?? null,
    async sessionLive(org, user) {
      const cookie = sessions.get(JSON.stringify([org, user]));
      return !!cookie && (await (await browser.page(cookie)).text()).includes('action="/sign-out"');
    },
    async receiveLogout(logout_token) {
      const response = await browser.site.fetch(new Request(notes.manifest.auth.backchannelLogoutUri!, {
        method: "POST", body: new URLSearchParams({ logout_token }),
      }));
      return response.status;
    },
    seedAgent: async (org, a) => { store.transaction((tx) => registry.admitAgent(tx, org, a.id)); },
    snapshot: async () => {
      const entries = store.snapshotForTests();
      return {
        inbox: entries.filter((row) => part(row.key)[2] === "inbox"),
        domain: entries.filter((row) => part(row.key)[2] !== "inbox"),
      };
    },
    bookkeeping: ["inbox"],
    objectEvents: async () => bus.stored,
    inboundEvent: async () => {
      const org = TEST_ORG.id, userId = "usr_delivery_case";
      store.transaction((tx) => enrollMember(tx, { orgId: org, userId, role: "member", membershipVersion: 1 }));
      return createEvent({
        source: "adm://accounts", type: ACCOUNTS_EVENT_TYPES.memberRemoved, subject: accountsUrn("person", userId),
        orgid: org, actortype: "system", actorid: "accounts",
        data: { org, memberId: "mem_delivery_case", userId, role: "member", reason: "removed", by: "usr_test0001", membershipVersion: 2 },
      });
    },
    undoInbound: async () => {
      store.transaction((tx) => {
        if (!enrollMember(tx, { orgId: TEST_ORG.id, userId: "usr_delivery_case", role: "member", membershipVersion: 3 })) {
          throw new Error("Cannot restore membership");
        }
      });
    },
    mcpTools: async () => (await request(human, "tools/list", {}))?.tools,
    acceptsToken: (token) => accepts(token, "person"),
    acceptsAgentToken: (token) => accepts(token, "agent"),
    acceptsPersonToken: (token) => accepts(token, "person"),
    requiredScopes: ["context:read"], requiredAgentScopes: ["context:read"],
  }, { issuer });
  const review = assessConformance(notes.manifest, suite.results);
  const delivery = await checkDelivery({ app: notes.manifest.id, fresh, now: start });
  return { suite, delivery, review };
}
