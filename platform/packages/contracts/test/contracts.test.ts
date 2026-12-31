import { describe, expect, it } from "vitest";
import {
  APP_ROLE,
  AppManifest,
  MemberRole,
  EVENTS_AUDIENCE,
  EVENTS_SCOPES,
  EventEnvelope,
  SCOPES,
  assertPublisherOwnsEvent,
  manifestProblems,
  receiveFilters,
  RESERVED_APP_IDS,
  TypeFilter,
  FIRST_PARTY_SERVICE_IDS,
  matchesFilter,
  filterCovers,
  needsEventsAudience,
  parseScopes,
  channelOrg,
  AccessTokenClaims,
  AGENT_ROLE,
  AgentTokenClaims,
  agentSubject,
  agentIdFromSubject,
  AGENT_SUBJECT_PREFIX,
  AGENT_TOKEN_HEADER,
  isAgentToken,
  MCP_CLIENT_SCOPES,
  MCP_SCOPES,
  MCP_ACCESS_KEY_PREFIX,
  MCP_ACCESS_KEY_SCOPES,
  isMcpAccessKey,
  PERSON_SCOPES,
  federatedToolName,
  splitFederatedToolName,
  ACCOUNTS_EVENT_TYPES,
  BILLING_SCOPES,
  EVENT_TYPE_PATTERN,
  MemberRemovedData,
  MemberRoleChangedData,
  PersonErasedData,
  ACCOUNTS_EVENT_DATA,
  accountsUrn,
  isPlatformPublisher,
  needsBillingAudience,
  SettlementResolution,
  BILLING_ERRORS,
} from "../src/index.js";

const event = {
  specversion: "1.0",
  id: "01JABCDEF0123456",
  source: "adm://operate",
  type: "com.admetos.operate.task.created",
  time: "2026-12-07T08:00:00Z",
  data: { taskId: "t1" },
  orgid: "org_abc12345",
  actortype: "agent",
  actorid: "agt_abc12345",
} as const;

describe("event envelope", () => {
  it("accepts a well formed event and defaults content type", () => {
    const e = EventEnvelope.parse(event);
    expect(e.datacontenttype).toBe("application/json");
  });
  it("rejects types outside the com.admetos namespace", () => {
    expect(EventEnvelope.safeParse({ ...event, type: "task.created" }).success).toBe(false);
  });
  it("rejects data and dataref together", () => {
    expect(EventEnvelope.safeParse({ ...event, dataref: "https://r2.example/x" }).success).toBe(false);
  });
  it("stops one app publishing another's events", () => {
    expect(() => assertPublisherOwnsEvent("operate", event)).not.toThrow();
    expect(() => assertPublisherOwnsEvent("marketer", event)).toThrow();
    expect(() => assertPublisherOwnsEvent("operate", { ...event, source: "adm://marketer" })).toThrow();
  });
  it("matches filters by exact type and prefix", () => {
    expect(matchesFilter("com.admetos.operate.*", event.type)).toBe(true);
    expect(matchesFilter("com.admetos.operate.task.created", event.type)).toBe(true);
    expect(matchesFilter("com.admetos.op*", event.type)).toBe(false);
    expect(matchesFilter("com.admetos.marketer.*", event.type)).toBe(false);
    expect(matchesFilter("com.admetos.*", event.type)).toBe(true);
  });
  it("tells whether one filter lies inside another", () => {
    expect(filterCovers("com.admetos.*", "com.admetos.operate.task.*")).toBe(true);
    expect(filterCovers("com.admetos.operate.*", "com.admetos.operate.*")).toBe(true);
    expect(filterCovers("com.admetos.operate.*", "com.admetos.operate.task.*")).toBe(true);
    expect(filterCovers("com.admetos.operate.*", "com.admetos.operate.task.created")).toBe(true);
    expect(filterCovers("com.admetos.operate.task.*", "com.admetos.operate.*")).toBe(false);
    expect(filterCovers("com.admetos.operate.*", "com.admetos.*")).toBe(false);
    expect(filterCovers("com.admetos.operate.*", "com.admetos.operates.task.created")).toBe(false);
    expect(filterCovers("com.admetos.operate.task.created", "com.admetos.operate.task.*")).toBe(false);
    expect(filterCovers("com.admetos.operate.task.created", "com.admetos.operate.task.created")).toBe(true);
  });
  it("takes an app wildcard: one entity's events from every app", () => {
    expect(TypeFilter.safeParse("com.admetos.*.claim.graded").success).toBe(true);
    expect(TypeFilter.safeParse("com.admetos.*.claim.*").success).toBe(true);
    expect(TypeFilter.safeParse("com.admetos.*.*.graded").success).toBe(false);
    expect(TypeFilter.safeParse("com.admetos.*.claim").success).toBe(false);
    expect(matchesFilter("com.admetos.*.claim.graded", "com.admetos.symbolic.claim.graded")).toBe(true);
    expect(matchesFilter("com.admetos.*.claim.graded", "com.admetos.newapp.claim.graded")).toBe(true);
    expect(matchesFilter("com.admetos.*.claim.graded", "com.admetos.operate.claim.made")).toBe(false);
    expect(matchesFilter("com.admetos.*.claim.*", "com.admetos.operate.claim.made")).toBe(true);
    expect(matchesFilter("com.admetos.*.claim.*", "com.admetos.operate.claims.made")).toBe(false);
    expect(matchesFilter("com.admetos.*.claim.*", "com.admetos.operate.task.created")).toBe(false);
    expect(filterCovers("com.admetos.*.claim.*", "com.admetos.*.claim.made")).toBe(true);
    expect(filterCovers("com.admetos.*.claim.*", "com.admetos.operate.claim.*")).toBe(true);
    expect(filterCovers("com.admetos.*.claim.*", "com.admetos.operate.claim.made")).toBe(true);
    expect(filterCovers("com.admetos.*.claim.made", "com.admetos.*.claim.*")).toBe(false);
    expect(filterCovers("com.admetos.*.claim.made", "com.admetos.operate.claim.*")).toBe(false);
    expect(filterCovers("com.admetos.*.claim.*", "com.admetos.operate.*")).toBe(false);
    expect(filterCovers("com.admetos.*", "com.admetos.*.claim.made")).toBe(true);
    expect(filterCovers("com.admetos.operate.*", "com.admetos.*.claim.made")).toBe(false);
    expect(filterCovers("com.admetos.operate.claim.made", "com.admetos.*.claim.made")).toBe(false);
  });
});

describe("scopes", () => {
  it("drops scopes the platform does not enumerate", () => {
    expect(parseScopes("openid root:everything email openid")).toEqual(["openid", "email"]);
    expect(parseScopes("constructor __proto__ org:read toString")).toEqual(["org:read"]);
  });
  it("names the bus audience as an absolute URI no app audience can equal", () => {
    expect(new URL(EVENTS_AUDIENCE).protocol).toBe("urn:");
    expect(EVENTS_AUDIENCE.startsWith("urn:admetos:app:")).toBe(false);
    for (const s of EVENTS_SCOPES) expect(s in SCOPES).toBe(true);
  });
  it("links an app to the bus only for an events or realtime scope", () => {
    expect(needsEventsAudience(["openid", "events:publish"])).toBe(true);
    expect(needsEventsAudience(["openid", "realtime:subscribe"])).toBe(true);
    expect(needsEventsAudience(["openid", "events:read"])).toBe(true);
    expect(needsEventsAudience(["openid", "org:admin", "context:read"])).toBe(false);
  });
});

describe("billing scopes", () => {
  it("enumerates wallet:govern with a plain label, and every billing scope", () => {
    expect(SCOPES["wallet:govern"]).toBe("Set the workspace wallet's budgets and caps");
    for (const s of BILLING_SCOPES) expect(s in SCOPES).toBe(true);
    expect(PERSON_SCOPES).not.toContain("wallet:govern");
  });
  it("links an app to billing only for a wallet scope", () => {
    expect(needsBillingAudience(["openid", "wallet:read"])).toBe(true);
    expect(needsBillingAudience(["openid", "wallet:govern"])).toBe(true);
    expect(needsBillingAudience(["openid", "org:admin"])).toBe(false);
  });
});

describe("settlement resolutions", () => {
  it("needs the verified transaction to settle, and a reason either way", () => {
    expect(SettlementResolution.parse({ outcome: "settled", idempotencyKey: "r-1", txReference: "0xabc123", reason: "seen on chain" })).toMatchObject({ outcome: "settled", txReference: "0xabc123" });
    expect(SettlementResolution.parse({ outcome: "failed", idempotencyKey: "r-2", reason: "never landed" }).outcome).toBe("failed");
    expect(SettlementResolution.safeParse({ outcome: "settled", idempotencyKey: "r-1", reason: "no tx" }).success).toBe(false);
    expect(SettlementResolution.safeParse({ outcome: "settled", idempotencyKey: "r-1", txReference: "0x a", reason: "x" }).success).toBe(false);
    expect(SettlementResolution.safeParse({ outcome: "failed", idempotencyKey: "r-1", reason: "" }).success).toBe(false);
    expect(SettlementResolution.safeParse({ outcome: "refunded", idempotencyKey: "r-1", reason: "x" }).success).toBe(false);
  });
  it("names its refusals and the rate refusal", () => {
    for (const e of ["not_needs_operator", "intent_mismatch", "tx_mismatch", "rate_limited"]) expect(BILLING_ERRORS).toContain(e);
  });
});

describe("platform events", () => {
  it("names Accounts' lifecycle events in its own namespace, with ids-only payloads", () => {
    for (const t of Object.values(ACCOUNTS_EVENT_TYPES)) {
      expect(t).toMatch(EVENT_TYPE_PATTERN);
      expect(t.startsWith("com.admetos.accounts.")).toBe(true);
      // Every type has a payload schema in the registry.
      expect(ACCOUNTS_EVENT_DATA[t]).toBeDefined();
      // A product can subscribe to it with the namespace filter it declares in its manifest.
      expect(matchesFilter("com.admetos.accounts.*", t)).toBe(true);
    }
    expect(matchesFilter("com.admetos.accounts.member.*", ACCOUNTS_EVENT_TYPES.memberRemoved)).toBe(true);
    expect(matchesFilter("com.admetos.accounts.member.*", ACCOUNTS_EVENT_TYPES.memberRoleChanged)).toBe(true);
    const removed = { org: "org_1", memberId: "mem_1", userId: "usr_1", role: "admin", reason: "left", by: "usr_1" };
    expect(MemberRemovedData.safeParse(removed).success).toBe(true);
    expect(MemberRemovedData.safeParse({ ...removed, reason: "fired" }).success).toBe(false);
    expect(MemberRemovedData.safeParse({ ...removed, org: undefined }).success).toBe(false);
    expect(MemberRemovedData.safeParse({ ...removed, role: "app" }).success).toBe(false);
    // Ids and roles only: a name or an address is not part of the payload.
    expect(MemberRemovedData.parse({ ...removed, email: "a@example.com", name: "Ada" })).toEqual(removed);
    const changed = { org: "org_1", memberId: "mem_1", userId: "usr_1", role: "admin", previousRole: "member", by: "usr_2" };
    expect(MemberRoleChangedData.safeParse(changed).success).toBe(true);
    expect(accountsUrn("person", "usr_1")).toBe("urn:admetos:accounts:person:usr_1");
  });
  it("tells products a person erased their account, with ids only", () => {
    expect(ACCOUNTS_EVENT_TYPES.personErased).toBe("com.admetos.accounts.person.erased");
    expect(ACCOUNTS_EVENT_DATA[ACCOUNTS_EVENT_TYPES.personErased]).toBe(PersonErasedData);
    const erased = { org: "org_1", userId: "usr_1", by: "usr_1" };
    expect(PersonErasedData.safeParse(erased).success).toBe(true);
    expect(PersonErasedData.safeParse({ ...erased, userId: "" }).success).toBe(false);
    expect(PersonErasedData.safeParse({ ...erased, org: undefined }).success).toBe(false);
    // The address that was erased is never in the payload.
    expect(PersonErasedData.parse({ ...erased, email: "a@example.com", name: "Ada" })).toEqual(erased);
  });
  it("knows the platform publishers and nothing else", () => {
    expect(isPlatformPublisher("accounts")).toBe(true);
    expect(isPlatformPublisher("billing")).toBe(true);
    expect(isPlatformPublisher("operate")).toBe(false);
  });
});

describe("realtime channels", () => {
  it("extracts the org a channel belongs to", () => {
    expect(channelOrg("org:org_abc12345:events")).toBe("org_abc12345");
    expect(() => channelOrg("public:events")).toThrow();
  });
});

describe("tokens", () => {
  it("parses an agent acting for a user", () => {
    const claims = AccessTokenClaims.parse({
      iss: "https://accounts.admetos.org",
      sub: "usr_abc12345",
      aud: "operate",
      exp: 2,
      iat: 1,
      jti: "jti-12345678",
      client_id: "operate",
      scope: "openid events:publish",
      org: { id: "org_abc12345", slug: "acme", name: "Acme", role: "admin" },
      act: { sub: "agt_abc12345" },
    });
    expect(claims.act?.sub).toBe("agt_abc12345");
  });

  it("parses a machine token (role app), which is not a member role", () => {
    const base = { iss: "https://accounts.admetos.org", sub: "client123", aud: "urn:admetos:events", exp: 2, iat: 1, jti: "jti-12345678", client_id: "client123", app: "operate", scope: "events:publish" };
    const claims = AccessTokenClaims.parse({ ...base, org: { id: "org_abc12345", slug: "acme", name: "Acme", role: APP_ROLE } });
    expect(claims.org.role).toBe("app");
    expect(MemberRole.safeParse("app").success).toBe(false);
    expect(AccessTokenClaims.safeParse({ ...base, org: { id: "org_abc12345", slug: "acme", name: "Acme", role: "robot" } }).success).toBe(false);
  });
});

describe("agent tokens", () => {
  const agent = {
    iss: "https://accounts.admetos.org",
    sub: "agent:agt_live_abc12345",
    aud: "urn:admetos:app:operate",
    exp: 2,
    iat: 1,
    jti: "jti-12345678",
    client_id: "govern-client",
    app: "govern",
    scope: "context:read",
    org: { id: "org_abc12345", slug: "acme", name: "Acme", role: AGENT_ROLE },
    agent: { id: "agt_live_abc12345", name: "Ledger bot" },
  };
  it("parses an agent token, whose subject cannot be a person's", () => {
    const claims = AgentTokenClaims.parse(agent);
    expect(claims.sub).toBe(agentSubject(claims.agent.id));
    expect(isAgentToken(claims)).toBe(true);
    expect(MemberRole.safeParse(AGENT_ROLE).success).toBe(false);
  });
  it("refuses a mismatched subject, a person's role, delegation, or two audiences", () => {
    expect(AgentTokenClaims.safeParse({ ...agent, sub: "agent:agt_other1234" }).success).toBe(false);
    expect(AgentTokenClaims.safeParse({ ...agent, sub: "usr_abc12345" }).success).toBe(false);
    expect(AgentTokenClaims.safeParse({ ...agent, org: { ...agent.org, role: "admin" } }).success).toBe(false);
    expect(AgentTokenClaims.safeParse({ ...agent, act: { sub: "usr_abc12345" } }).success).toBe(false);
    expect(AgentTokenClaims.safeParse({ ...agent, aud: ["urn:admetos:app:operate", "urn:admetos:app:stored"] }).success).toBe(false);
  });
  it("reads the agent id out of an agent subject, and nothing else", () => {
    expect(agentIdFromSubject("agent:agt_live_abc12345")).toBe("agt_live_abc12345");
    expect(agentIdFromSubject(agentSubject("agt_0123456789ab"))).toBe("agt_0123456789ab");
    expect(AGENT_SUBJECT_PREFIX).toBe("agent:");
    for (const sub of ["agt_live_abc12345", "usr_abc12345", "client123", "agent:", "agent:usr_abc12345", "agent:agt_x", "Agent:agt_live_abc12345", "agent:agt_live_abc12345 ", "agent:agent:agt_live_abc12345"]) {
      expect(agentIdFromSubject(sub), sub).toBeNull();
    }
  });
  it("names the header an app attaches an agent token in, in lowercase", () => {
    expect(AGENT_TOKEN_HEADER).toBe("admetos-agent-token");
  });
  it("tells a person's and an app's token from an agent's", () => {
    expect(isAgentToken({ sub: "usr_abc12345", org: { role: "member" } })).toBe(false);
    expect(isAgentToken({ sub: "client123", org: { role: APP_ROLE } })).toBe(false);
  });
});

describe("app manifest", () => {
  const manifest = {
    manifestVersion: 1,
    id: "operate",
    name: "Operate",
    description: "Work management for people and agents.",
    homepage: "https://operate.to",
    publisher: { name: "Admetos", url: "https://admetos.org", firstParty: true },
    auth: {
      redirectUris: ["https://operate.to/api/auth/callback/admetos"],
      backchannelLogoutUri: "https://operate.to/api/auth/backchannel-logout",
      scopes: ["openid", "profile", "email", "events:publish"],
    },
    events: { publishes: [{ type: "com.admetos.operate.task.created" }] },
  };
  it("allows event consumers without webhooks and counts distinct grant filters once", () => {
    const consumes = Array.from({ length: 50 }, (_, i) => `com.admetos.folder${i}.*`);
    const withEvents = (events: unknown) => AppManifest.parse({
      ...manifest, auth: { ...manifest.auth, scopes: [...manifest.auth.scopes, "events:subscribe"] }, events,
    });
    expect(AppManifest.parse(manifest).events).not.toHaveProperty("consumes");
    expect(manifestProblems(withEvents({ consumes }))).toEqual([]);
    expect(manifestProblems(AppManifest.parse({ ...manifest, events: { consumes } }))).toEqual([
      "subscribes to events without events:subscribe scope",
    ]);
    const endpoint = "https://operate.to/events";
    const covered = withEvents({ consumes, subscribes: [{ filter: consumes[0], endpoint }] });
    expect(manifestProblems(covered)).toEqual([]);
    expect(receiveFilters(covered.events)).toEqual(consumes);
    expect(manifestProblems(withEvents({ consumes, subscribes: [{ filter: "com.admetos.example.*", endpoint }] })))
      .toEqual(["events: at most 50 distinct receive filters across subscribes and consumes"]);
    expect(() => withEvents({ consumes: ["other.activity.*"] })).toThrow();
  });

  it("parses and has no problems", () => {
    const m = AppManifest.parse(manifest);
    expect(manifestProblems(m)).toEqual([]);
  });
  it("flags events published outside the app namespace", () => {
    const m = AppManifest.parse({ ...manifest, events: { publishes: [{ type: "com.admetos.stored.memory.created" }] } });
    expect(manifestProblems(m)).toHaveLength(1);
  });
  it("reserves the platform's service ids, except the gateway's own first-party client", () => {
    const as = (id: string, firstParty = true) => manifestProblems(AppManifest.parse({ ...manifest, id, events: {}, publisher: { ...manifest.publisher, firstParty } }));
    for (const id of RESERVED_APP_IDS) {
      if ((FIRST_PARTY_SERVICE_IDS as readonly string[]).includes(id)) continue;
      expect(as(id), id).toEqual([`id: ${id} is reserved for the platform`]);
    }
    expect(as("mcp")).toEqual([]);
    expect(as("mcp", false)).toEqual(["id: mcp is reserved for the platform"]);
    expect(as("billing")).toEqual([]);
    expect(as("billing", false)).toEqual(["id: billing is reserved for the platform"]);
    // The card vault (ADR 0036) is a platform service with a first-party client, like billing.
    expect(as("cards")).toEqual([]);
    expect(as("cards", false)).toEqual(["id: cards is reserved for the platform"]);
    // The agent layer (ADR 0027) holds the agents audience, so only its first-party manifest may use the id.
    expect(as("agents")).toEqual([]);
    expect(as("agents", false)).toEqual(["id: agents is reserved for the platform"]);
    // Connections (ADR 0035) holds the connections audience and the provider key.
    expect(as("connections")).toEqual([]);
    expect(as("connections", false)).toEqual(["id: connections is reserved for the platform"]);
    // Research (ADR 0033) is a platform service with its own first-party client.
    expect(as("research")).toEqual([]);
    expect(as("research", false)).toEqual(["id: research is reserved for the platform"]);
    // Drive (ADR 0053) has a first-party client and publishes com.admetos.drive.*.
    expect(as("drive")).toEqual([]);
    expect(as("drive", false)).toEqual(["id: drive is reserved for the platform"]);
    // Collab (ADR 0064) publishes com.admetos.collab.* and has no client, so nobody may register the id.
    expect(as("collab")).toEqual(["id: collab is reserved for the platform"]);
    expect(as("collab", false)).toEqual(["id: collab is reserved for the platform"]);
    // Every first-party service id is reserved for anyone else.
    for (const id of FIRST_PARTY_SERVICE_IDS) {
      expect(RESERVED_APP_IDS, id).toContain(id);
      expect(as(id), id).toEqual([]);
      expect(as(id, false), id).toEqual([`id: ${id} is reserved for the platform`]);
    }
  });
  it("requires openid and https", () => {
    expect(AppManifest.safeParse({ ...manifest, auth: { ...manifest.auth, scopes: ["email"] } }).success).toBe(false);
    expect(AppManifest.safeParse({ ...manifest, homepage: "http://operate.to" }).success).toBe(false);
    for (const local of ["http://localhost:3000/callback", "http://127.0.0.1:3000/callback"]) {
      expect(AppManifest.safeParse({ ...manifest, auth: { ...manifest.auth, redirectUris: [local] } }).success, local).toBe(false);
      expect(
        AppManifest.safeParse({ ...manifest, auth: { ...manifest.auth, scopes: [...manifest.auth.scopes, "events:subscribe"] }, events: { subscribes: [{ filter: "com.admetos.*", endpoint: local }] } }).success,
        local,
      ).toBe(false);
    }
  });
  it("lets an app declare agent scopes from its own, never a person's", () => {
    const withAgents = (scopes: string[]) => manifestProblems(AppManifest.parse({ ...manifest, auth: { ...manifest.auth, agents: { scopes } } }));
    expect(withAgents(["events:publish"])).toEqual([]);
    expect(withAgents(["email"])).toHaveLength(1);
    expect(withAgents(["context:read"])).toHaveLength(1);
  });
  it("needs an installable scope beside an MCP endpoint, and an https one", () => {
    const withMcp = (scopes: string[], url = "https://operate.to/api/mcp") =>
      AppManifest.safeParse({ ...manifest, auth: { ...manifest.auth, scopes }, events: {}, mcp: { url } });
    expect(manifestProblems(withMcp(["openid", "org:read"]).data!)).toEqual([]);
    expect(manifestProblems(withMcp(["openid", "profile", "email"]).data!)).toHaveLength(1);
    expect(withMcp(["openid", "org:read"], "http://operate.to/api/mcp").success).toBe(false);
  });
  it("accepts only portless loopback IP redirects for the native client", () => {
    const native = (redirectUris: string[]) => AppManifest.safeParse({ ...manifest, auth: { ...manifest.auth, native: { redirectUris } } }).success;
    expect(native(["http://127.0.0.1/callback", "http://[::1]/callback"])).toBe(true);
    expect(native([])).toBe(false);
    for (const bad of ["http://127.0.0.1:8123/callback", "http://localhost/callback", "https://127.0.0.1/callback", "http://operate.to/callback"]) {
      expect(native([bad])).toBe(false);
    }
  });
});

describe("MCP gateway", () => {
  it("recognises an MCP access key by its exact shape, and keys hold no person scope", () => {
    const key = `${MCP_ACCESS_KEY_PREFIX}${"a1B2".repeat(10)}`;
    expect(isMcpAccessKey(key)).toBe(true);
    for (const bad of [key.slice(0, -1), `${key}x`, `amk_${"!".repeat(40)}`, `amx_${"a".repeat(40)}`, "eyJhbGciOi.x.y"]) expect(isMcpAccessKey(bad), bad).toBe(false);
    for (const s of PERSON_SCOPES) expect(MCP_ACCESS_KEY_SCOPES).not.toContain(s);
  });

  it("names federated tools <app>_<tool> and splits them back at the first underscore", () => {
    expect(federatedToolName("operate", "create_task")).toBe("operate_create_task");
    expect(splitFederatedToolName("operate_create_task")).toEqual({ appId: "operate", tool: "create_task" });
    expect(splitFederatedToolName("company-os_read")).toEqual({ appId: "company-os", tool: "read" });
    for (const bad of ["operate", "_x", "operate_"]) expect(splitFederatedToolName(bad), bad).toBeUndefined();
  });
  it("never lets a gateway token carry a person's scope beyond sign-in and refresh", () => {
    for (const s of PERSON_SCOPES) expect(MCP_SCOPES).not.toContain(s);
    expect(MCP_CLIENT_SCOPES.filter((s) => (PERSON_SCOPES as readonly string[]).includes(s)).sort()).toEqual(["offline_access", "openid"]);
  });
});
