import { describe, expect, it } from "vitest";
import {
  ACCOUNTS_EVENT_TYPES,
  CONNECTIONS_APP,
  CONNECTIONS_CATALOG,
  CONNECTIONS_SCOPES,
  SCOPES,
  ToolPolicyDeclaration,
  catalogTool,
  connectionsToolDeclarations,
  grantAllowed,
  lifecycleEffect,
  mayUse,
  needsConnectionsAudience,
  parseGranteeKey,
  granteeKey,
  providerToolSlug,
  toolDeclarationProblems,
  toolkitOf,
  type Grantee,
  type UsableConnection,
} from "../src/index.js";

const ALICE = "usr_alice0001";
const BOB = "usr_bob00001";
const AGENT = "agt_0123456789abcdef";

const org = (grants: Grantee[], status: UsableConnection["status"] = "active"): UsableConnection => ({ owner: { kind: "org" }, status, grants });
const alices = (grants: Grantee[]): UsableConnection => ({ owner: { kind: "person", id: ALICE }, status: "active", grants });

describe("connections: who may use a connection", () => {
  it("lets a person use their own connection and nobody else's", () => {
    expect(mayUse(alices([]), { kind: "person", id: ALICE })).toBe(true);
    expect(mayUse(alices([]), { kind: "person", id: BOB })).toBe(false);
  });
  it("lets members use an org connection only when it is granted to them", () => {
    expect(mayUse(org([]), { kind: "person", id: ALICE })).toBe(false);
    expect(mayUse(org([{ kind: "members" }]), { kind: "person", id: ALICE })).toBe(true);
    expect(mayUse(org([{ kind: "person", id: BOB }]), { kind: "person", id: ALICE })).toBe(false);
    expect(mayUse(org([{ kind: "person", id: BOB }]), { kind: "person", id: BOB })).toBe(true);
  });
  it("gives an agent only what it is granted by id, never a members grant", () => {
    expect(mayUse(org([{ kind: "members" }]), { kind: "agent", id: AGENT })).toBe(false);
    expect(mayUse(org([{ kind: "agent", id: AGENT }]), { kind: "agent", id: AGENT })).toBe(true);
    expect(mayUse(alices([{ kind: "agent", id: AGENT }]), { kind: "agent", id: AGENT })).toBe(true);
  });
  it("lets a product use a person's connection only on that person's behalf", () => {
    const c = alices([{ kind: "app", id: "podium" }]);
    expect(mayUse(c, { kind: "app", id: "podium" })).toBe(false);
    expect(mayUse(c, { kind: "app", id: "podium", actor: { kind: "person", id: BOB } })).toBe(false);
    expect(mayUse(c, { kind: "app", id: "podium", actor: { kind: "person", id: ALICE } })).toBe(true);
    expect(mayUse(c, { kind: "app", id: "marketer", actor: { kind: "person", id: ALICE } })).toBe(false);
    expect(mayUse(org([{ kind: "app", id: "podium" }]), { kind: "app", id: "podium" })).toBe(true);
  });
  it("uses nothing that is not active", () => {
    for (const status of ["pending", "failed", "revoked"] as const) expect(mayUse(org([{ kind: "members" }], status), { kind: "person", id: ALICE })).toBe(false);
  });
  it("never shares a person's connection with other people", () => {
    expect(grantAllowed({ kind: "person", id: ALICE }, { kind: "members" })).toBe(false);
    expect(grantAllowed({ kind: "person", id: ALICE }, { kind: "person", id: BOB })).toBe(false);
    expect(grantAllowed({ kind: "person", id: ALICE }, { kind: "app", id: "podium" })).toBe(true);
    expect(grantAllowed({ kind: "org" }, { kind: "members" })).toBe(true);
  });
  it("round-trips grantee keys and refuses malformed ones", () => {
    for (const g of [{ kind: "members" }, { kind: "person", id: ALICE }, { kind: "agent", id: AGENT }, { kind: "app", id: "podium" }] as Grantee[]) {
      expect(parseGranteeKey(granteeKey(g))).toEqual(g);
    }
    expect(parseGranteeKey("person:bob")).toBeUndefined();
    expect(parseGranteeKey("root")).toBeUndefined();
  });
});

describe("connections: the catalog", () => {
  it("declares every gateway tool soundly", () => {
    const tools = connectionsToolDeclarations();
    for (const t of tools) expect(ToolPolicyDeclaration.safeParse(t).success, t.name).toBe(true);
    expect(toolDeclarationProblems(tools)).toEqual([]);
    expect(new Set(tools.map((t) => t.name)).size).toBe(tools.length);
  });
  it("names each tool under its toolkit, and says how much an Instant call may cost", () => {
    for (const k of CONNECTIONS_CATALOG) {
      for (const t of k.tools) {
        expect(toolkitOf(t.name)?.slug, t.name).toBe(k.slug);
        expect(toolkitOf(providerToolSlug(t.name))?.slug).toBe(k.slug);
        expect(catalogTool(t.name)?.tool).toBe(t);
        if (k.kind === "instant") {
          expect(t.effect, t.name).toBe("external");
          expect(t.areas).toContain("billing");
          expect(t.maxCredits, t.name).toBeGreaterThan(0);
        } else expect(t.maxCredits).toBeUndefined();
      }
    }
    expect(toolkitOf("GOOGLEDOCS_CREATE_DOCUMENT")?.slug).toBe("googledocs");
    expect(toolkitOf("ROGUE_TOOL")).toBeUndefined();
  });
  it("treats what a model reads from outside as untrusted, and anything that sends as irreversible", () => {
    for (const t of connectionsToolDeclarations()) {
      if (t.effect === "external" || t.effect === "destructive") expect(t.compensation).toBe("none");
      expect(t.output).toBeDefined();
    }
  });
});

describe("connections: scopes and lifecycle", () => {
  it("adds its scopes to the closed vocabulary and its audience to what they need", () => {
    for (const s of CONNECTIONS_SCOPES) expect(s in SCOPES).toBe(true);
    expect("connections:manage" in SCOPES).toBe(false);
    expect("connections:lifecycle" in SCOPES).toBe(false);
    expect(needsConnectionsAudience(["openid", "connections:use"])).toBe(true);
    expect(needsConnectionsAudience(["openid", "events:publish"])).toBe(false);
  });
  it("maps each Accounts lifecycle event to what it ends", () => {
    const o = "org_aaaaaaaa";
    expect(lifecycleEffect(ACCOUNTS_EVENT_TYPES.memberRemoved, { org: o, userId: ALICE })).toEqual({ kind: "person", org: o, userId: ALICE, erase: false });
    expect(lifecycleEffect(ACCOUNTS_EVENT_TYPES.personErased, { org: o, userId: ALICE })).toEqual({ kind: "person", org: o, userId: ALICE, erase: true });
    expect(lifecycleEffect(ACCOUNTS_EVENT_TYPES.organizationDeleted, { org: o })).toEqual({ kind: "org", org: o });
    expect(lifecycleEffect(ACCOUNTS_EVENT_TYPES.installationRemoved, { org: o, appId: CONNECTIONS_APP })).toEqual({ kind: "org", org: o });
    expect(lifecycleEffect(ACCOUNTS_EVENT_TYPES.installationRemoved, { org: o, appId: "podium" })).toEqual({ kind: "app", org: o, appId: "podium" });
    expect(lifecycleEffect(ACCOUNTS_EVENT_TYPES.agentRevoked, { org: o, agentId: AGENT })).toEqual({ kind: "agent", org: o, agentId: AGENT });
    expect(lifecycleEffect(ACCOUNTS_EVENT_TYPES.memberRoleChanged, { org: o, userId: ALICE })).toBeUndefined();
    expect(lifecycleEffect(ACCOUNTS_EVENT_TYPES.memberRemoved, { userId: ALICE })).toBeUndefined();
  });
});
