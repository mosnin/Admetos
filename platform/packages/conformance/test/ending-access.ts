import { ACCOUNTS_EVENT_DATA, ACCOUNTS_EVENT_TYPES, AGENT_HOLD_TYPES, type AccountsEventType } from "@admetos/contracts";
import { verifyWebhook } from "@admetos/sdk";
import { decodeJwt } from "jose";
import { GOVERN_AGENT_STATUS_CHANGED, type AppUnderTest, type MemberRole } from "../src/index.js";

/**
 * What an app adds so the Accounts events that end access end it: a
 * workspace's sessions, person tokens and agent tokens on
 * `organization.deleted` and on its own `installation.removed`, and an
 * agent's tokens on `agent.revoked`, which Govern reporting the agent active
 * again does not lift. It wraps an app's token adapters and receiver, so the
 * kit's other tests keep their own verifier. Each flaw breaks one thing.
 */
export interface EndingFlaws {
  /** Ignores organization.deleted. */
  ignoresOrgDeleted?: boolean;
  /** Ignores installation.removed. */
  ignoresRemoval?: boolean;
  /** Keeps the workspace's sessions when it ends. */
  keepsSessions?: boolean;
  /** Keeps taking the workspace's person tokens when it ends. */
  keepsPersonTokens?: boolean;
  /** Keeps taking the workspace's agent tokens when it ends. */
  keepsAgentTokens?: boolean;
  /** Ends the workspace when any app is removed from it. */
  anyAppRemoval?: boolean;
  /** Ends the workspace when the removed app's id starts with its own. */
  prefixAppRemoval?: boolean;
  /** Ignores the registry's hold notices. */
  ignoresHolds?: boolean;
  /** Applies a hold notice whatever its seq. */
  ignoresHoldSeq?: boolean;
  /** Never resumes on a release. */
  neverReleases?: boolean;
  /** Ignores agent.revoked. */
  ignoresRevoke?: boolean;
  /** Stops every agent of the workspace on agent.revoked. */
  revokesAll?: boolean;
  /** Govern reporting an agent active lifts any block, Accounts' revocation included. */
  governLiftsAll?: boolean;
}

export interface EndingOptions {
  flaws?: EndingFlaws;
  /** Event types left out of the manifest's subscriptions (and so not handled). */
  omit?: string[];
}

type Block = "revoked" | "govern";

export function withEnding(app: AppUnderTest, opts: EndingOptions = {}): AppUnderTest {
  const flaws = opts.flaws ?? {};
  const manifest = app.manifest as { id: string; homepage: string; auth: { agents?: unknown }; events?: { publishes?: unknown[]; subscribes?: { filter: string; endpoint: string }[] } };
  const appId = manifest.id;
  const types = [
    ACCOUNTS_EVENT_TYPES.organizationDeleted,
    ACCOUNTS_EVENT_TYPES.installationRemoved,
    ...(manifest.auth.agents ? [ACCOUNTS_EVENT_TYPES.agentRevoked, GOVERN_AGENT_STATUS_CHANGED, AGENT_HOLD_TYPES.held, AGENT_HOLD_TYPES.released] : []),
  ].filter((t) => !opts.omit?.includes(t));
  const endpoint = `${manifest.homepage.replace(/\/$/, "")}/hooks`;
  const secret = typeof app.webhookSecret === "string" ? app.webhookSecret : "whsec_test";

  const members = new Map<string, MemberRole>();
  const sessions = new Set<string>();
  const ended = new Set<string>();
  const blocks = new Map<string, Block>();
  const stoppedOrgs = new Set<string>();
  const holdSeq = new Map<string, number>();
  const held = new Set<string>();
  const urnPrefix = `urn:admetos:${appId}:agent:`;

  const endOrg = (org: string) => {
    ended.add(org);
    if (!flaws.keepsSessions) for (const s of [...sessions]) if (s.startsWith(`${org}:`)) sessions.delete(s);
  };

  function apply(e: { type: string; source: string; orgid?: string; data?: Record<string, unknown> }): void {
    if (!types.includes(e.type)) return;
    const data = e.data ?? {};
    if (e.type === AGENT_HOLD_TYPES.held || e.type === AGENT_HOLD_TYPES.released) {
      const subject = (e as { subject?: string }).subject ?? "";
      if (flaws.ignoresHolds || e.source !== "adm://events" || !subject.startsWith(urnPrefix)) return;
      const body = (e.type === AGENT_HOLD_TYPES.held ? data.hold : data) as { urn?: string; seq?: number } | undefined;
      if (body?.urn !== subject || typeof body.seq !== "number") return;
      if (!flaws.ignoresHoldSeq && body.seq <= (holdSeq.get(subject) ?? 0)) return;
      holdSeq.set(subject, body.seq);
      const agentId = subject.slice(urnPrefix.length);
      if (e.type === AGENT_HOLD_TYPES.held) held.add(agentId);
      else if (!flaws.neverReleases) held.delete(agentId);
      return;
    }
    if (e.type === GOVERN_AGENT_STATUS_CHANGED) {
      if (e.source !== "adm://govern" || typeof data.agentId !== "string") return;
      if (data.status !== "active") {
        if (!blocks.has(data.agentId)) blocks.set(data.agentId, "govern");
      } else if (blocks.get(data.agentId) === "govern" || flaws.governLiftsAll) blocks.delete(data.agentId);
      return;
    }
    const parsed = ACCOUNTS_EVENT_DATA[e.type as AccountsEventType]?.safeParse(data);
    if (e.source !== "adm://accounts" || !parsed?.success) return;
    const d = parsed.data as { org: string; appId?: string; agentId?: string };
    if (d.org !== e.orgid) return;
    if (e.type === ACCOUNTS_EVENT_TYPES.organizationDeleted && !flaws.ignoresOrgDeleted) {
      endOrg(d.org);
      for (const k of [...members.keys()]) if (k.startsWith(`${d.org}:`)) members.delete(k);
    }
    if (e.type === ACCOUNTS_EVENT_TYPES.installationRemoved && !flaws.ignoresRemoval) {
      const ours = d.appId === appId || flaws.anyAppRemoval || (flaws.prefixAppRemoval && d.appId!.startsWith(appId));
      if (ours) endOrg(d.org);
    }
    if (e.type === ACCOUNTS_EVENT_TYPES.agentRevoked && !flaws.ignoresRevoke) {
      if (flaws.revokesAll) stoppedOrgs.add(d.org);
      else blocks.set(d.agentId!, "revoked");
    }
  }

  const claims = (t: string) => {
    try {
      return decodeJwt(t) as { sub?: string; org?: { id?: string }; agent?: { id?: string } };
    } catch {
      return {};
    }
  };
  const personOpen = (t: string) => flaws.keepsPersonTokens || !ended.has(claims(t).org?.id ?? "");
  const agentOpen = (t: string) => {
    const c = claims(t);
    const org = c.org?.id ?? "";
    if (ended.has(org) && !flaws.keepsAgentTokens) return false;
    return !stoppedOrgs.has(org) && !blocks.has(c.agent?.id ?? "") && !held.has(c.agent?.id ?? "");
  };
  const guard = (accepts?: (t: string) => Promise<boolean>) => accepts && (async (t: string) => (await accepts(t)) && personOpen(t));

  return {
    ...app,
    manifest: { ...manifest, events: { ...manifest.events, subscribes: [...(manifest.events?.subscribes ?? []), ...types.map((filter) => ({ filter, endpoint }))] } },
    webhookSecret: app.webhookSecret ?? secret,
    async receiveWebhook(body, headers) {
      const status = app.receiveWebhook ? await app.receiveWebhook(body, headers) : await verifyWebhook(secret, body, headers["admetos-signature"]).then(() => 200, () => 401);
      if (status >= 200 && status < 300) apply(JSON.parse(body));
      return status;
    },
    acceptsToken: guard(app.acceptsToken),
    acceptsPersonToken: guard(app.acceptsPersonToken),
    acceptsAgentToken:
      app.acceptsAgentToken &&
      (async (t) => {
        const answer = await app.acceptsAgentToken!(t);
        if (answer !== true && answer !== "agent") return answer;
        return agentOpen(t) ? answer : answer === true ? false : null;
      }),
    members: {
      async seed(m) {
        members.set(`${m.org}:${m.userId}`, m.role);
        if (!ended.has(m.org)) sessions.add(`${m.org}:${m.userId}`);
      },
      role: async (org, userId) => members.get(`${org}:${userId}`) ?? null,
      workRecords: async (org) => [...members.keys()].filter((k) => k.startsWith(`${org}:`)).length,
    },
    agentUrn: manifest.auth.agents ? async (_org, agent) => `${urnPrefix}${agent.id}` : undefined,
    sessionLive: async (org, userId) => sessions.has(`${org}:${userId}`) && (flaws.keepsSessions || !ended.has(org)),
    snapshot: async () => ({
      members: Object.fromEntries(members),
      sessions: [...sessions].sort(),
      ended: [...ended].sort(),
      blocks: Object.fromEntries(blocks),
      stoppedOrgs: [...stoppedOrgs].sort(),
      held: [...held].sort(),
    }),
  };
}
