import { DRIVE_APP_SCOPE, DRIVE_AUDIENCE, DRIVE_READ_SCOPE, DRIVE_WRITE_SCOPE } from "@admetos/contracts";
import { admetosVerifier, verifyAgentToken } from "@admetos/sdk/auth";
import { memoryLimiter } from "@admetos/sdk/ratelimit";
import { mockIssuer, orgClaim, type MockIssuer } from "@admetos/conformance";
import { createApp } from "../src/app.js";
import { memoryBlobStore } from "../src/blob.js";
import type { Drive, Principal } from "../src/drive.js";
import { d1FullText, memorySemantic } from "../src/search.js";
import { driveService } from "../src/service.js";
import { testD1 } from "./d1.js";

/**
 * One Drive on an in-memory database and an in-memory bucket, a clock the
 * test moves, and the mock issuer for tokens. No network.
 */
export const ORG = "org_acme0001";
export const OTHER_ORG = "org_other001";
export const PERSONAL_ORG = "org_ada00001";
export const ADA = "usr_ada00001";
export const BOB = "usr_bob00001";
export const CAROL = "usr_carol001";
export const AGENT = { id: "agt_writer01", name: "Writer" };
export const OTHER_AGENT = { id: "agt_other001", name: "Other" };

export const RW = [DRIVE_READ_SCOPE, DRIVE_WRITE_SCOPE] as const;
export const person = (userId: string, role: "owner" | "admin" | "member" = "member", orgId = ORG, extra: { consent?: string; personal?: boolean } = {}): Principal => ({ kind: "person", orgId, userId, role, personal: extra.personal ?? false, scopes: RW, consent: extra.consent });
export const agent = (agentId = AGENT.id, orgId = ORG, scopes: readonly string[] = RW): Principal => ({ kind: "agent", orgId, agentId, scopes });
export const appP = (appId = "operate", orgId = ORG): Principal => ({ kind: "app", orgId, appId, personal: false });

export const text = (s: string) => new TextEncoder().encode(s);

export function world(opts: { semantic?: boolean } = {}) {
  const { d1, raw } = testD1();
  const clock = { t: Date.parse("2026-12-08T12:00:00Z") };
  const blobs = memoryBlobStore();
  const drive: Drive = { db: d1, blobs, text: d1FullText(d1), semantic: opts.semantic ? memorySemantic() : undefined, publicUrl: "https://drive.test", urlSecret: "test-url-secret-0123456789abcdef", now: () => clock.t };
  return {
    drive,
    raw,
    blobs,
    clock,
    service: driveService(drive),
    outbox: () => (raw.prepare("SELECT type, org_id, subject, data FROM outbox ORDER BY rowid").all() as { type: string; org_id: string; subject: string; data: string }[]).map((r) => ({ ...r, data: JSON.parse(r.data) as Record<string, unknown> })),
    audit: () => raw.prepare("SELECT action, actor_type, actor_id, target FROM audit_log ORDER BY rowid").all() as { action: string; actor_type: string; actor_id: string; target: string }[],
    usageRow: (org = ORG) => raw.prepare("SELECT used_bytes, reserved_bytes, quota_bytes, writes_held, personal FROM org_usage WHERE org_id = ?").get(org) as { used_bytes: number; reserved_bytes: number; quota_bytes: number; writes_held: number; personal: number } | undefined,
  };
}
export type World = ReturnType<typeof world>;

/** The HTTP app over a world, with tokens from the mock issuer. */
export async function http(w: World, mcpIssuer?: Pick<import("@admetos/sdk/auth").AdmetosAuthOptions, "issuer" | "jwks">) {
  const iss: MockIssuer = await mockIssuer();
  const access = admetosVerifier({ issuer: iss.issuer, audience: DRIVE_AUDIENCE, jwks: iss.jwks, ...mcpIssuer });
  const app = createApp({
    drive: w.drive,
    verifyAgent: (t, mcpRequest) => verifyAgentToken(t, { mcpRequest, issuer: iss.issuer, audience: DRIVE_AUDIENCE, jwks: iss.jwks, ...mcpIssuer }),
    verifyAccess: (t, mcpRequest) => access.verifyAccessToken(t, [], mcpRequest),
    limiter: memoryLimiter({ now: () => w.clock.t }),
  });
  let rpc = 0;
  const h = {
    app,
    iss,
    agentToken: (a = AGENT, org = ORG, scope = `${DRIVE_READ_SCOPE} ${DRIVE_WRITE_SCOPE}`) => iss.agentToken({ audience: DRIVE_AUDIENCE, agent: a, org, scope }),
    personToken: (userId: string, role: "owner" | "admin" | "member" = "admin", org = ORG, scope = `openid ${DRIVE_READ_SCOPE} ${DRIVE_WRITE_SCOPE}`) => iss.accessToken({ audience: DRIVE_AUDIENCE, sub: userId, org: orgClaim(org, role), scope }),
    appToken: (appId = "operate", org = ORG) => iss.accessToken({ audience: DRIVE_AUDIENCE, clientId: appId, sub: `app:${appId}`, org: { ...orgClaim(org, "admin"), role: "app" }, scope: DRIVE_APP_SCOPE }),
    async mcp(token: string, method: string, params?: unknown) {
      const res = await app.request("https://drive.test/mcp", {
        method: "POST",
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: ++rpc, method, ...(params !== undefined ? { params } : {}) }),
      });
      return { status: res.status, json: (await res.json().catch(() => ({}))) as Record<string, unknown> };
    },
    async tool(token: string, name: string, args: unknown = {}) {
      const r = await h.mcp(token, "tools/call", { name, arguments: args });
      if (r.status !== 200) throw new Error(`HTTP ${r.status} ${JSON.stringify(r.json)}`);
      return r.json.result as { isError?: boolean; structuredContent: Record<string, unknown> };
    },
    req: (path: string, init: RequestInit = {}) => app.request(`https://drive.test${path}`, init),
  };
  return h;
}
