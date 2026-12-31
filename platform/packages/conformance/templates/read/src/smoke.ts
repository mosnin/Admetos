// Offline fixtures only. No job can be created or changed by calling the tool.
import { mockIssuer, orgClaim, runConformance, formatResults, TEST_AGENT, TEST_ORG } from "@admetos/conformance";
import { ACCOUNTS_EVENT_TYPES, accountsUrn, formatUrn, parseUrn } from "@admetos/contracts";
import { appAudience } from "@admetos/sdk/auth";
import { createEvent } from "@admetos/sdk/events";
import { memoryStore } from "@admetos/sdk/storage";
import { jobs, Status, webhook } from "./contract.js";
import { access, createService, type JobKey } from "./server.js";

const store = memoryStore();
const issuer = await mockIssuer();
const { id, auth, mcp } = jobs.manifest;
const audience = appAudience(id), scope = "context:read", org = TEST_ORG.id;
const urn = formatUrn(id, "job", "demo");
const secret = (org: string, type: string) => "fixture." + org + "." + type;
const profile = (org: string, user: string) => "app/name/" + JSON.stringify([org, user]);
const position = ({ orgId, installationId, urn }: JobKey) => "app/job/" + JSON.stringify([orgId, installationId, urn]);
const endpoint = createService({
  store, issuer: issuer.issuer, jwks: issuer.jwks,
  lookup: ({ orgId, type }) => store.transaction(tx => {
    const grant = access.grant(tx, orgId);
    return grant && { orgId, filter: type, secret: secret(orgId, type), installationId: grant.installationId };
  }),
  permit: (_, { action }) => !action || action.effect === "read",
  read(tx, key) {
    const row = tx.get(position(key));
    return row ? JSON.parse(row) : null;
  },
  erase(tx, org, user) { tx.delete(profile(org, user)); },
});

const sessions = new Map<string, string>();
async function seed(orgId: string, userId: string, role: "owner" | "admin" | "member", name: string) {
  store.transaction(tx => {
    const grant = access.grant(tx, orgId) ?? access.install(tx, {
      orgId, accountsId: "ins_conformance_" + id.replaceAll("-", "_"), scopes: auth.scopes, expectedRevision: 0,
    });
    if (!access.enroll(tx, { orgId, userId, role })) throw new Error("Member unavailable");
    tx.put(profile(orgId, userId), name);
    for (const subject of [urn, formatUrn(id, "job", userId)]) {
      const key = { orgId, urn: subject, installationId: grant.installationId };
      tx.put(position(key), JSON.stringify({ ...key, state: "running", version: 2, privateLog: "private" }));
    }
  });
  sessions.set(profile(orgId, userId), await issuer.accessToken({ audience, scope, org: orgClaim(orgId, role), sub: userId }));
}
async function request(token: string, list = false) {
  const response = await endpoint.fetch(new Request(mcp.url, {
    method: "POST", headers: { authorization: "Bearer " + token, "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: list ? "tools/list" : "tools/call",
      params: list ? {} : { name: "status", arguments: { urn } } }),
  }));
  if (!response.ok) return;
  const data = await response.json() as { result?: { structuredContent?: unknown; tools?: unknown[] } };
  return data.result;
}
async function accepts(token: string, kind: "person" | "agent") {
  try {
    if ((await endpoint.verify(token)).kind !== kind) return false;
    const row = Status.safeParse((await request(token))?.structuredContent);
    return row.success && row.data.urn === urn && row.data.state === "running";
  } catch { return false; }
}
const member = (org: string, user: string) => store.transaction(tx => access.member(tx, org, user));
const seedAgent = (org: string, agent: { id: string }) => store.transaction(tx => access.admitAgent(tx, org, agent.id));
await seed(org, "usr_test0001", "admin", "Example");
const agent = await issuer.agentToken({ audience, scope });
const bearer = sessions.get(profile(org, "usr_test0001"))!;
if (await accepts(agent, "agent")) throw new Error("Agent admitted before enrollment");
seedAgent(org, TEST_AGENT);
if (!await accepts(bearer, "person") || !await accepts(agent, "agent")) throw new Error("Missing job");
console.log("A person and an enrolled agent read job demo at version 2.");

const suite = await runConformance({
  manifest: jobs.manifest, spendingTools: [],
  notApplicable: {
    CLIENT_PROFILE_RULES: "This app runs behind the workspace gateway.",
    REACTION_RULES: "Access notifications apply locally. The app produces no events.",
    "objects.events-name-their-record": "A read exposes a job status without publishing an event.",
    "trace.self-initiated-traceparent": "The service makes no outbound calls to the platform.",
    "logout.backchannel-accepted": "The service accepts signed request tokens and owns no browser session.",
  },
  acceptsToken: t => accepts(t, "person"), acceptsPersonToken: t => accepts(t, "person"),
  acceptsAgentToken: t => accepts(t, "agent"), requiredScopes: [scope], requiredAgentScopes: [scope],
  mcpTools: async () => (await request(bearer, true))?.tools,
  webhookSecret: e => secret(e.orgid, e.type),
  receiveWebhook: async (body, headers) => (await endpoint.fetch(new Request(webhook, { method: "POST", body, headers }))).status,
  members: {
    seed: ({ org, userId, role, name }) => seed(org, userId, role, name),
    role: async (org, user) => member(org, user)?.role ?? null,
    workRecords: async org => store.snapshotForTests().filter(({ key }) =>
      key.startsWith("app/job/") && JSON.parse(key.slice(8))[0] === org).length,
  },
  sessionLive: (org, user) => accepts(sessions.get(profile(org, user)) ?? "", "person"),
  teams: async (org, user) => member(org, user)?.teams ?? null,
  seedAgent: async (org, agent) => { seedAgent(org, agent); },
  snapshot: async () => {
    const isInbox = (key: string) => key.startsWith("[") && JSON.parse(key)[2] === "inbox";
    const rows = store.snapshotForTests();
    return { inbox: rows.filter(r => isInbox(r.key)), domain: rows.filter(r => !isInbox(r.key)) };
  },
  bookkeeping: ["inbox"],
  ordering: {
    events: async key => {
      const userId = "usr_" + key.replaceAll("-", "");
      store.transaction(tx => access.enroll(tx, { orgId: org, userId, role: "member", membershipVersion: 1 }));
      return ["admin", "member", "admin"].map((role, i) => createEvent({
        source: "adm://accounts", type: ACCOUNTS_EVENT_TYPES.memberRoleChanged, subject: accountsUrn("person", userId),
        orgid: org, actortype: "system", actorid: "accounts",
        data: { org, memberId: "mem_" + userId, userId, role, previousRole: i === 1 ? "admin" : "member",
          by: "usr_test0001", membershipVersion: i + 2 },
      }));
    },
    state: async subject => member(org, parseUrn(subject)!.id),
  },
  inboundEvent: async () => {
    const userId = "usr_delivery_case";
    store.transaction(tx => access.enroll(tx, { orgId: org, userId, role: "member", membershipVersion: 1 }));
    return createEvent({ source: "adm://accounts", type: ACCOUNTS_EVENT_TYPES.memberRemoved,
      subject: accountsUrn("person", userId), orgid: org, actortype: "system", actorid: "accounts",
      data: { org, memberId: "mem_delivery_case", userId, role: "member", reason: "removed",
        by: "usr_test0001", membershipVersion: 2 } });
  },
  undoInbound: async () => {
    store.transaction(tx => {
      if (!access.enroll(tx, { orgId: org, userId: "usr_delivery_case", role: "member", membershipVersion: 3 })) {
        throw new Error("Member restore failed");
      }
    });
  },
}, { issuer });
console.log(formatResults(suite.results));
if (!suite.ok) throw new Error("Conformance failed");
