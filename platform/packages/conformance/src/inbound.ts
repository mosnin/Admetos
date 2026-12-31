import { ACCOUNTS_EVENT_TYPES, AGENT_HOLD_TYPES, agentHoldNoticeId, QUIET_TYPE, accountsUrn, canonicalJson, quietNoticeId, type AccountsEventType, type AppManifest, type EventEnvelope, type QuietNotice } from "@admetos/contracts";
import { appAudience, createEvent, signWebhook } from "@admetos/sdk";
import { deliver, domainState, envelopeOf, hmacHex, is2xx, secretFor, signatureEvent, subscribesTo, SIGNATURE_WINDOW_SECONDS, type Check } from "./check.js";
import { orgClaim, TEST_AGENT, TEST_ORG, type MockIssuer } from "./issuer.js";
import type { AppUnderTest, MemberRole } from "./index.js";

/**
 * The inbound half: how an app receives what the bus delivers. Signatures,
 * the freshness window, redelivery, per-subject order (ADR 0024), and the
 * Accounts lifecycle events that end or narrow access (specs/events.md).
 */

const now = () => Math.floor(Date.now() / 1000);

/** The other workspace the cross-org check names. The app holds nothing in it. */
export const OTHER_ORG_ID = "org_conformance_other";

/** The workspaces the org-end checks end, one each, so ending one leaves `TEST_ORG` and the others as they were. */
export const ENDING_ORGS = {
  deleted: "org_conformance_deleted",
  uninstalled: "org_conformance_uninstalled",
  otherapp: "org_conformance_otherapp",
} as const;

/** The agent `lifecycle.agent-revoked-ends-access` revokes in `TEST_ORG`; `TEST_AGENT` must keep working. */
export const REVOKED_AGENT = { id: "agt_conformance_revoked", name: "Revoked Agent" };

/** The agent `registry.holds-honoured` holds and releases in `TEST_ORG`. */
export const HELD_AGENT = { id: "agt_conformance_held", name: "Held Agent" };

/**
 * A registry hold notice (ADR 0055) as the events app publishes it: from
 * `adm://events`, subject the held record, `seq` the hold's sequence.
 */
export async function agentHoldNotice(urn: string, change: { kind: "pause" | "stop"; seq: number } | { kind: "release"; seq: number }, org = TEST_ORG.id): Promise<EventEnvelope> {
  const at = new Date().toISOString();
  const held = change.kind !== "release";
  return createEvent({
    id: await agentHoldNoticeId(org, urn, change.seq),
    source: "adm://events",
    type: held ? AGENT_HOLD_TYPES.held : AGENT_HOLD_TYPES.released,
    subject: urn,
    orgid: org,
    actortype: "system",
    actorid: "events",
    data: held ? { hold: { urn, kind: change.kind, reason: "admin", by: "usr_conformance_admin", at, seq: change.seq } } : { urn, by: "usr_conformance_admin", at, seq: change.seq },
  });
}

/** Govern's event for an agent's new status (`data.agentId`, `data.status`), published from `adm://govern`. */
export const GOVERN_AGENT_STATUS_CHANGED = "com.admetos.govern.agent.status_changed";

/** The subscription the quiet notice names: the kit cannot know the bus's id for the app's watch, so it names one of its own. */
export const QUIET_SUBSCRIPTION = "sub_conformance_quiet";

/** A quiet notice (ADR 0039) for the manifest's first watch, as the bus publishes it: from `adm://events`, about one window, with no payload. */
export function quietNotice(m: AppManifest, at = Date.now()): EventEnvelope {
  const watch = m.events.subscribes.find((s) => s.quiet)!.quiet!;
  const from = at - watch.after_seconds * 1000;
  const data: QuietNotice = {
    subscriptionId: QUIET_SUBSCRIPTION,
    app: m.id,
    window: { from: new Date(from).toISOString(), to: new Date(at).toISOString(), afterSeconds: watch.after_seconds },
    match: watch.match,
  };
  return createEvent({ id: quietNoticeId(QUIET_SUBSCRIPTION, from), source: "adm://events", type: QUIET_TYPE, subject: QUIET_SUBSCRIPTION, orgid: TEST_ORG.id, actortype: "system", actorid: "events", data });
}

function accountsEvent(type: AccountsEventType, envelopeOrg: string, subject: string, data: Record<string, unknown>): EventEnvelope {
  return createEvent({ source: "adm://accounts", type, subject, orgid: envelopeOrg, actortype: "system", actorid: "accounts", data });
}

const removed = (envelopeOrg: string, dataOrg: string, userId: string, role: MemberRole, reason: "removed" | "left" = "removed") =>
  accountsEvent(ACCOUNTS_EVENT_TYPES.memberRemoved, envelopeOrg, accountsUrn("person", userId), { org: dataOrg, memberId: `mem_${userId}`, userId, role, reason, by: reason === "left" ? userId : "usr_conformance_admin" });
const roleChanged = (envelopeOrg: string, dataOrg: string, userId: string, role: MemberRole, previousRole: MemberRole, membershipVersion?: number, teams?: string[]) =>
  accountsEvent(ACCOUNTS_EVENT_TYPES.memberRoleChanged, envelopeOrg, accountsUrn("person", userId), {
    org: dataOrg,
    memberId: `mem_${userId}`,
    userId,
    role,
    previousRole,
    by: "usr_conformance_admin",
    ...(membershipVersion ? { membershipVersion } : {}),
    ...(teams ? { teams } : {}),
  });

/** The teams `lifecycle.team-footing-out-of-order` moves a person between (ADR 0042). */
export const CONFORMANCE_TEAMS = { design: "tem_conformancedesign000000000", support: "tem_conformancesupport00000000" } as const;
const teamsChanged = (org: string, userId: string, role: MemberRole, teams: string[], membershipVersion: number) =>
  accountsEvent(ACCOUNTS_EVENT_TYPES.memberTeamsChanged, org, accountsUrn("person", userId), { org, userId, role, teams: [...teams].sort(), by: "usr_conformance_admin", membershipVersion });
const erased = (envelopeOrg: string, dataOrg: string, userId: string) =>
  accountsEvent(ACCOUNTS_EVENT_TYPES.personErased, envelopeOrg, accountsUrn("person", userId), { org: dataOrg, userId, by: userId });
const orgDeleted = (envelopeOrg: string, dataOrg: string) =>
  accountsEvent(ACCOUNTS_EVENT_TYPES.organizationDeleted, envelopeOrg, accountsUrn("organization", dataOrg), { org: dataOrg, by: "usr_conformance_owner" });
const installationRemoved = (envelopeOrg: string, dataOrg: string, appId: string) => {
  const installationId = `ins_conformance_${appId.replace(/[^A-Za-z0-9]/g, "_")}`;
  return accountsEvent(ACCOUNTS_EVENT_TYPES.installationRemoved, envelopeOrg, accountsUrn("installation", installationId), { org: dataOrg, appId, installationId, by: "usr_conformance_owner" });
};
const agentRevoked = (envelopeOrg: string, dataOrg: string, agentId: string) =>
  accountsEvent(ACCOUNTS_EVENT_TYPES.agentRevoked, envelopeOrg, accountsUrn("agent", agentId), { org: dataOrg, agentId, by: "usr_conformance_operator" });
const governActive = (org: string, agentId: string) =>
  createEvent({ source: "adm://govern", type: GOVERN_AGENT_STATUS_CHANGED, subject: `urn:admetos:govern:agent:${agentId}`, orgid: org, actortype: "system", actorid: "govern", data: { org, agentId, status: "active" } });

/**
 * Whether the app holds Admetos sessions or person tokens, and what in the
 * manifest says so (null: nothing does). Every manifest signs people in
 * (`auth.redirectUris` is required), so today every app does.
 */
export function holdsSessions(m: AppManifest): string | null {
  if (m.auth.redirectUris.length || m.auth.native) return "signs people in with Admetos";
  return m.mcp ? "takes person tokens on its MCP endpoint" : null;
}

/**
 * Whether the app holds Admetos agents, and what in the manifest says so
 * (null: nothing does): it accepts agent tokens (`auth.agents`), or one of
 * the kinds it declares is an agent. An MCP endpoint alone does not: without
 * `auth.agents` the gateway calls it with person tokens only.
 */
export function holdsAgents(m: AppManifest): string | null {
  if (m.auth.agents) return "accepts agent tokens (auth.agents)";
  const kinds = m.objects.filter((o) => o.is === "agent").map((o) => o.kind);
  return kinds.length ? `holds agents (objects ${kinds.join(", ")})` : null;
}

/** What the org-end checks ask the app about: the person's session, a person token, an agent token. */
type Access = { session: boolean; person?: boolean; agent?: boolean };
const ACCESS_WORDS: Record<keyof Access, string> = { session: "the person's session", person: "their person token", agent: "the agent's token" };
const accessWhere = (a: Access, open: boolean) => (Object.keys(ACCESS_WORDS) as (keyof Access)[]).filter((k) => a[k] === open).map((k) => ACCESS_WORDS[k]);

/** Who an org-end check seeds in its workspace: a member, and an agent when the app takes agent tokens. */
const endingPrincipals = (key: keyof typeof ENDING_ORGS) => ({ org: ENDING_ORGS[key], userId: `usr_conformance_${key}`, agent: { id: `agt_conformance_${key}`, name: "Conformance Agent" } });

/** Seed the person (and the agent) in the workspace, and read what of theirs opens the app. */
async function seedAccess(app: AppUnderTest, m: AppManifest, key: keyof typeof ENDING_ORGS): Promise<void> {
  const { org, userId, agent } = endingPrincipals(key);
  await app.members!.seed({ org, userId, role: "admin", ...person(key) });
  if (m.auth.agents && app.acceptsAgentToken && app.seedAgent) await app.seedAgent(org, agent);
}

async function readAccess(app: AppUnderTest, iss: MockIssuer, appId: string, m: AppManifest, key: keyof typeof ENDING_ORGS): Promise<Access> {
  const { org, userId, agent } = endingPrincipals(key);
  const audience = appAudience(appId);
  const access: Access = { session: await app.sessionLive!(org, userId) };
  if (app.acceptsToken) access.person = await app.acceptsToken(await iss.accessToken({ audience, sub: userId, org: orgClaim(org, "admin") }));
  if (m.auth.agents && app.acceptsAgentToken) {
    const answer = await app.acceptsAgentToken(await iss.agentToken({ audience, org, agent }));
    access.agent = answer === true || answer === "agent";
  }
  return access;
}

/** The workspace's access opens the app before the check, so a refusal after it says something. */
function closedBefore(a: Access, org: string, what: string): string | null {
  const closed = accessWhere(a, false);
  if (!closed.length) return null;
  const how = [
    a.session ? null : "members.seed must sign the person in to the workspace it names, as sign-in does, and sessionLive must see that session",
    a.person === false ? `acceptsToken must accept a person token for ${org} once that person signed in` : null,
    a.agent === false ? "acceptsAgentToken must accept a Govern agent's token in that workspace (supply seedAgent when the app holds an agent only once it is registered)" : null,
  ].filter(Boolean);
  return `before ${what} arrived, ${closed.join(" and ")} in ${org} did not open the app, so its end cannot be checked: ${how.join("; ")}`;
}

/** Seed a workspace, end it with `event`, and say what of it still opens the app. */
async function endsAccess(app: AppUnderTest, iss: MockIssuer, appId: string, m: AppManifest, key: "deleted" | "uninstalled", event: EventEnvelope, what: string): Promise<string | null> {
  const org = ENDING_ORGS[key];
  await seedAccess(app, m, key);
  const refused = closedBefore(await readAccess(app, iss, appId, m, key), org, what);
  if (refused) return refused;
  const problem = await deliverOk(app, event, what);
  if (problem) return problem;
  const open = accessWhere(await readAccess(app, iss, appId, m, key), true);
  return open.length ? `after ${what}, ${open.join(" and ")} in ${org} still opened the app; end every session and token the workspace holds` : null;
}

/** Deliver and say what went wrong when the app does not acknowledge it. */
async function deliverOk(app: AppUnderTest, event: EventEnvelope, what: string): Promise<string | null> {
  const status = await deliver(app, event);
  return is2xx(status) ? null : `${what} got ${status}; the bus would retry it and then dead-letter it`;
}

/**
 * The people the lifecycle checks seed. Every name part is distinctive and
 * belongs to one person, so a search for a part of one never finds another,
 * or a word the app uses for itself.
 */
const PEOPLE = {
  removed: ["Wilhelmina", "Ashcombe"],
  demoted: ["Bartholomew", "Fenwicke"],
  reordered: ["Philippa", "Wetherall"],
  erased: ["Ysolde", "Brackenridge"],
  crossorg: ["Peregrine", "Holloway"],
  deleted: ["Theodora", "Quarrington"],
  uninstalled: ["Leopold", "Marchbanks"],
  otherapp: ["Cordelia", "Ravenscroft"],
  teamed: ["Octavian", "Pemberleigh"],
} as const;

const person = (key: keyof typeof PEOPLE) => {
  const [givenName, familyName] = PEOPLE[key];
  return { name: `${givenName} ${familyName}`, givenName, familyName, email: `${givenName}.${familyName}@conformance.invalid`.toLowerCase() };
};

/** The parts of a name a search looks for on their own: words of three letters or more. */
const nameParts = (name: string) => name.split(/\s+/).filter((p) => p.length >= 3);

const needsLifecycle = (type: AccountsEventType) => ({
  notFor: (m: AppManifest) => (subscribesTo(m, type) ? null : `the manifest does not subscribe to ${type}`),
  required: (m: AppManifest) => (subscribesTo(m, type) ? `subscribes to ${type}` : null),
});

const LIFECYCLE = [
  ACCOUNTS_EVENT_TYPES.memberRemoved,
  ACCOUNTS_EVENT_TYPES.memberRoleChanged,
  ACCOUNTS_EVENT_TYPES.personErased,
  ACCOUNTS_EVENT_TYPES.organizationDeleted,
  ACCOUNTS_EVENT_TYPES.installationRemoved,
  ACCOUNTS_EVENT_TYPES.agentRevoked,
] as const;

/** The events that end a workspace's access for an app that holds sessions. */
const ORG_END = [ACCOUNTS_EVENT_TYPES.organizationDeleted, ACCOUNTS_EVENT_TYPES.installationRemoved] as const;

export const INBOUND_CHECKS: Check[] = [
  {
    // A wrong secret, a malformed header and a header without its timestamp all fail verification.
    id: "webhook.bad-signature-refused",
    needs: ["receiveWebhook", "webhookSecret"],
    async run(app, _iss, _appId, m) {
      const event = signatureEvent(app, m);
      const body = JSON.stringify(event);
      const t = now();
      const headers = [
        await signWebhook("whsec_conformance_not_the_secret", body, t),
        "t=yesterday,v1=deadbeef",
        `v1=${await hmacHex(await secretFor(app, event), `${t}.${body}`)}`,
      ];
      const problems: string[] = [];
      for (const [i, h] of headers.entries()) {
        const status = await app.receiveWebhook!(body, { "admetos-signature": h, "content-type": "application/json" });
        if (status < 400) problems.push(`${["wrong secret", "malformed header", "no timestamp"][i]} got ${status}`);
      }
      return problems.length ? problems.join("; ") : null;
    },
  },
  {
    // A delivery captured and sent again after the window closes, or one dated ahead of it, is a replay.
    id: "webhook.replay-outside-window-refused",
    needs: ["receiveWebhook", "webhookSecret"],
    async run(app, _iss, _appId, m) {
      const problems: string[] = [];
      for (const [label, offset] of [["signed 10 minutes ago", -600], ["signed 10 minutes ahead", 600]] as const) {
        const status = await deliver(app, signatureEvent(app, m), { at: now() + offset });
        if (status < 400) problems.push(`${label} got ${status} (the window is ${SIGNATURE_WINDOW_SECONDS} s)`);
      }
      return problems.length ? problems.join("; ") : null;
    },
  },
  {
    // Delivery is at least once: the same (org, event id) again, freshly signed, is acknowledged and changes nothing,
    // even after a person in the app changed what the first delivery did (undoInbound).
    id: "webhook.redelivery-idempotent",
    needs: ["receiveWebhook", "webhookSecret", "inboundEvent", "snapshot"],
    async run(app, _iss, _appId, m) {
      const e = envelopeOf(await app.inboundEvent!(), "inboundEvent");
      if (typeof e === "string") return e;
      if (!subscribesTo(m, e.type)) return `inboundEvent type ${e.type} is not in events.subscribes`;
      const before = await domainState(app);
      const first = await deliver(app, e);
      if (!is2xx(first)) return `first delivery got ${first}`;
      let after = await domainState(app);
      if (before === after) return `the first delivery changed nothing${app.bookkeeping?.length ? " outside bookkeeping" : ""}, so a redelivery cannot be told apart: inboundEvent must return an event the app acts on`;
      if (app.undoInbound) {
        await app.undoInbound(e);
        const undone = await domainState(app);
        if (after === undone) return "undoInbound changed nothing, so a redelivery that applies the event again cannot show";
        after = undone;
      }
      const again = await deliver(app, e, { at: now() - 30 });
      if (!is2xx(again)) return `redelivery got ${again}; acknowledge a duplicate so the bus stops retrying it`;
      if (after === await domainState(app)) return null;
      return app.undoInbound
        ? `redelivery of (${e.orgid}, ${e.id}) applied the event again over the change undoInbound made; record each (org, event id) and skip a repeat`
        : `redelivery of (${e.orgid}, ${e.id}) changed the app's state`;
    },
  },
  {
    // A quiet watch (ADR 0039) ends in a notice the app must take like any delivery: acknowledged, and the same
    // notice again (the bus delivers at least once) changes nothing. A watch with no subscription to the notice is
    // a watch nobody hears.
    id: "webhook.quiet-notice-idempotent",
    needs: ["receiveWebhook", "webhookSecret"],
    notFor: (m) => (m.events.subscribes.some((s) => s.quiet) ? null : "the manifest declares no quiet watch"),
    async run(app, _iss, _appId, m) {
      if (!subscribesTo(m, QUIET_TYPE)) return `the manifest declares a quiet watch but no subscription receives ${QUIET_TYPE}, so its notice reaches nobody`;
      const notice = quietNotice(m);
      const first = await deliver(app, notice);
      if (!is2xx(first)) return `a quiet notice got ${first}; the bus would retry it and then dead-letter it`;
      const after = app.snapshot ? await domainState(app) : undefined;
      const again = await deliver(app, notice, { at: now() - 30 });
      if (!is2xx(again)) return `the same quiet notice again got ${again}; acknowledge a duplicate so the bus stops retrying it`;
      if (app.snapshot && after !== await domainState(app)) return `the same quiet notice (${notice.orgid}, ${notice.id}) again changed the app's state; record each (org, event id) and skip a repeat`;
      return null;
    },
  },
  {
    // With ordering declared, the same events for one record, numbered by subjectseq as the bus numbers them,
    // delivered out of order (and one twice) end in the same state.
    id: "webhook.out-of-order-converges",
    needs: ["receiveWebhook", "webhookSecret", "ordering"],
    async run(app, _iss, _appId, m) {
      const runs: EventEnvelope[][] = [];
      for (const key of ["conformance-a", "conformance-b"]) {
        const raw = await app.ordering!.events(key);
        const events: EventEnvelope[] = [];
        for (const [i, r] of raw.entries()) {
          const e = envelopeOf(r, `ordering.events("${key}")[${i}]`);
          if (typeof e === "string") return e;
          if (!subscribesTo(m, e.type)) return `${e.type} is not in events.subscribes`;
          events.push({ ...e, subjectseq: i + 1 });
        }
        if (events.length < 3) return `ordering.events("${key}") returned ${events.length} events; give at least three for one record`;
        if (!events[0]!.subject || events.some((e) => e.subject !== events[0]!.subject)) return `ordering.events("${key}") must name one record in every event's subject`;
        runs.push(events);
      }
      const [a, b] = runs as [EventEnvelope[], EventEnvelope[]];
      const subjectA = a[0]!.subject!;
      const subjectB = b[0]!.subject!;
      if (subjectA === subjectB) return "ordering.events must give a different record for each key";
      if (a.length !== b.length) return "ordering.events must give the same sequence for each key";
      if (new Set([...a, ...b].map((e) => e.id)).size !== a.length * 2) return "ordering.events must give every event its own id";

      const before = canonicalJson(await app.ordering!.state(subjectA));
      const fail = await deliverAll(app, a);
      if (fail) return `in order: ${fail}`;
      const want = canonicalJson(await app.ordering!.state(subjectA));
      if (before === want) return "delivering the events in order changed nothing for the record";
      // First event, then the rest newest first, then one of them again: every reorder a retrying bus can produce.
      const shuffled = [b[0]!, ...b.slice(1).reverse(), b[1]!];
      const failB = await deliverAll(app, shuffled);
      if (failB) return `out of order: ${failB}`;
      const stateB = await app.ordering!.state(subjectB);
      const got = canonicalJson(stateB).replaceAll(subjectB, subjectA).replaceAll("conformance-b", "conformance-a");
      return want === got ? null : "the reordered deliveries produced a different record state";
    },
  },
  {
    id: "lifecycle.member-removed-ends-access",
    needs: ["receiveWebhook", "webhookSecret", "members"],
    ...needsLifecycle(ACCOUNTS_EVENT_TYPES.memberRemoved),
    async run(app) {
      const userId = "usr_conformance_removed";
      await app.members!.seed({ org: TEST_ORG.id, userId, role: "member", ...person("removed") });
      if ((await app.members!.role(TEST_ORG.id, userId)) !== "member") return "members.seed did not make the person a member, so removal cannot be checked";
      const problem = await deliverOk(app, removed(TEST_ORG.id, TEST_ORG.id, userId, "member"), "member.removed");
      if (problem) return problem;
      const role = await app.members!.role(TEST_ORG.id, userId);
      return role === null ? null : `after member.removed the person still holds ${role}`;
    },
  },
  {
    // A role change sets exactly the role Accounts names, and never creates a membership the app does not hold.
    id: "lifecycle.role-change-never-widens",
    needs: ["receiveWebhook", "webhookSecret", "members"],
    ...needsLifecycle(ACCOUNTS_EVENT_TYPES.memberRoleChanged),
    async run(app) {
      const userId = "usr_conformance_demoted";
      await app.members!.seed({ org: TEST_ORG.id, userId, role: "admin", ...person("demoted") });
      const problems: string[] = [];
      const p1 = await deliverOk(app, roleChanged(TEST_ORG.id, TEST_ORG.id, userId, "member", "admin"), "member.role_changed");
      if (p1) return p1;
      const demoted = await app.members!.role(TEST_ORG.id, userId);
      if (demoted !== "member") problems.push(`admin demoted to member holds ${demoted}`);
      const stranger = "usr_conformance_stranger";
      await deliver(app, roleChanged(TEST_ORG.id, TEST_ORG.id, stranger, "owner", "member"));
      const granted = await app.members!.role(TEST_ORG.id, stranger);
      if (granted !== null) problems.push(`a role change for a person the app never held made them ${granted}`);
      return problems.length ? problems.join("; ") : null;
    },
  },
  {
    // Role changes arrive in any order. Accounts stamps each with the membership's version, and a
    // late one older than what the app applied must not stand (specs/tla/MemberLifecycle.tla).
    id: "lifecycle.role-change-out-of-order",
    needs: ["receiveWebhook", "webhookSecret", "members"],
    ...needsLifecycle(ACCOUNTS_EVENT_TYPES.memberRoleChanged),
    async run(app) {
      const userId = "usr_conformance_reordered";
      await app.members!.seed({ org: TEST_ORG.id, userId, role: "member", ...person("reordered") });
      // Accounts made them admin (version 2), then member again (version 3); the bus delivers 3, then 2.
      const p1 = await deliverOk(app, roleChanged(TEST_ORG.id, TEST_ORG.id, userId, "member", "admin", 3), "member.role_changed (version 3)");
      if (p1) return p1;
      const p2 = await deliverOk(app, roleChanged(TEST_ORG.id, TEST_ORG.id, userId, "admin", "member", 2), "member.role_changed (version 2, delivered late)");
      if (p2) return p2;
      const role = await app.members!.role(TEST_ORG.id, userId);
      return role === "member"
        ? null
        : `after a role change to member (membershipVersion 3) and a late one to admin (membershipVersion 2) the person holds ${role}; keep the newest membershipVersion applied per workspace and person (membershipChangeApplies in @admetos/contracts) and refuse older changes`;
    },
  },
  {
    // ADR 0042: a person's teams are part of their footing. Each event carries the whole footing at
    // its membership version; an app replaces what it holds with the newest and never merges.
    id: "lifecycle.team-footing-out-of-order",
    needs: ["receiveWebhook", "webhookSecret", "members", "teams"],
    ...needsLifecycle(ACCOUNTS_EVENT_TYPES.memberTeamsChanged),
    async run(app) {
      const userId = "usr_conformance_teamed";
      await app.members!.seed({ org: TEST_ORG.id, userId, role: "member", ...person("teamed") });
      const [t1, t2] = [CONFORMANCE_TEAMS.design, CONFORMANCE_TEAMS.support];
      // Accounts put them in two teams (version 3) after one (version 2), then made them admin with
      // only the second (version 4). The bus delivers 3, then 2 late, then 4, then 3 again.
      const steps: [EventEnvelope, string][] = [
        [teamsChanged(TEST_ORG.id, userId, "member", [t1, t2], 3), "member.teams_changed (version 3)"],
        [teamsChanged(TEST_ORG.id, userId, "member", [t1], 2), "member.teams_changed (version 2, delivered late)"],
        [roleChanged(TEST_ORG.id, TEST_ORG.id, userId, "admin", "member", 4, [t2]), "member.role_changed (version 4)"],
        [teamsChanged(TEST_ORG.id, userId, "member", [t1, t2], 3), "member.teams_changed (version 3, again)"],
      ];
      for (const [e, what] of steps) {
        const p = await deliverOk(app, e, what);
        if (p) return p;
      }
      const problems: string[] = [];
      const teams = [...((await app.teams!(TEST_ORG.id, userId)) ?? [])].sort();
      if (JSON.stringify(teams) !== JSON.stringify([t2]))
        problems.push(`after the footing at version 4 (teams [${t2}]) the app holds [${teams.join(", ")}]; replace a person's teams with the newest footing (membershipChangeApplies), never merge`);
      const role = await app.members!.role(TEST_ORG.id, userId);
      if (role !== "admin") problems.push(`after the footing at version 4 (admin) the person holds ${role}`);
      // A footing for a person the app never held makes no membership.
      const stranger = "usr_conformance_teamstranger";
      await deliver(app, teamsChanged(TEST_ORG.id, stranger, "owner", [t1], 7));
      const granted = await app.members!.role(TEST_ORG.id, stranger);
      if (granted !== null) problems.push(`member.teams_changed for a person the app never held made them ${granted}`);
      return problems.length ? problems.join("; ") : null;
    },
  },
  {
    // The person's name, each part of it and their address are gone from everything the app holds; the work they did stays.
    id: "lifecycle.person-erased-replaces-names",
    needs: ["receiveWebhook", "webhookSecret", "members", "snapshot"],
    ...needsLifecycle(ACCOUNTS_EVENT_TYPES.personErased),
    async run(app, _iss, _appId, m) {
      const userId = "usr_conformance_erased";
      const who = person("erased");
      await app.members!.seed({ org: TEST_ORG.id, userId, role: "member", ...who });
      const names = [who.name, ...nameParts(who.name)];
      // The whole snapshot, bookkeeping included: a name is no more allowed in a ledger than anywhere else.
      const found = (s: unknown, xs: string[], without = "") => {
        const text = JSON.stringify(s ?? null).toLowerCase().replaceAll(without, "");
        return xs.filter((x) => text.includes(x.toLowerCase()));
      };
      // The name itself, not its letters inside the email address.
      if (!found(await app.snapshot!(), names, who.email).length) return `the snapshot does not show the seeded person's name (${who.name}, or ${who.givenName} or ${who.familyName} alone), so erasure cannot be checked: members.seed must store the name as sign-in does`;
      const work = await app.members!.workRecords(TEST_ORG.id);
      if (work < 1) return "members.seed must give the person one work record, so its survival can be checked";
      if (subscribesTo(m, ACCOUNTS_EVENT_TYPES.memberRemoved)) {
        const p = await deliverOk(app, removed(TEST_ORG.id, TEST_ORG.id, userId, "member", "left"), "member.removed");
        if (p) return p;
      }
      const p = await deliverOk(app, erased(TEST_ORG.id, TEST_ORG.id, userId), "person.erased");
      if (p) return p;
      const problems: string[] = [];
      const left = found(await app.snapshot!(), [...names, who.email]);
      if (left.length) problems.push(`still holds ${left.join(" and ")}`);
      const kept = await app.members!.workRecords(TEST_ORG.id);
      if (kept < work) problems.push(`work records went from ${work} to ${kept}; erasure replaces names and keeps the work`);
      const role = await app.members!.role(TEST_ORG.id, userId);
      if (role !== null) problems.push(`the erased person still holds ${role}`);
      return problems.length ? problems.join("; ") : null;
    },
  },
  {
    // A lifecycle payload whose data.org is not the envelope's org is ignored, whichever of the two is the app's.
    id: "lifecycle.cross-org-ignored",
    needs: ["receiveWebhook", "webhookSecret", "members", "snapshot"],
    notFor: (m) => (LIFECYCLE.some((t) => subscribesTo(m, t)) ? null : "the manifest subscribes to no Accounts lifecycle event"),
    required: (m) => (LIFECYCLE.some((t) => subscribesTo(m, t)) ? "subscribes to Accounts lifecycle events" : null),
    async run(app, iss, appId, m) {
      const userId = "usr_conformance_crossorg";
      await app.members!.seed({ org: TEST_ORG.id, userId, role: "admin", ...person("crossorg") });
      // What else of TEST_ORG the mismatched payloads must leave alone: the person's session, and an agent's token.
      const agent = { id: "agt_conformance_crossorg", name: "Conformance Agent" };
      const agentCheck = m.auth.agents && app.acceptsAgentToken ? async () => {
        const answer = await app.acceptsAgentToken!(await iss.agentToken({ audience: appAudience(appId), agent }));
        return answer === true || answer === "agent";
      } : undefined;
      if (agentCheck && app.seedAgent) await app.seedAgent(TEST_ORG.id, agent);
      const sessionBefore = app.sessionLive ? await app.sessionLive(TEST_ORG.id, userId) : false;
      const agentBefore = agentCheck ? await agentCheck() : false;
      const before = await domainState(app);
      // Authorizing or reading access can itself update a key or record usage.
      // Isolate each delivery before asking the access adapters another question.
      let changed = false;
      const checkDelivery = async (event: EventEnvelope) => {
        await deliver(app, event);
        if (before !== await domainState(app)) changed = true;
      };
      const variants: [string, string][] = [
        [TEST_ORG.id, OTHER_ORG_ID],
        [OTHER_ORG_ID, TEST_ORG.id],
      ];
      for (const [envelopeOrg, dataOrg] of variants) {
        if (subscribesTo(m, ACCOUNTS_EVENT_TYPES.memberRemoved)) await checkDelivery(removed(envelopeOrg, dataOrg, userId, "admin"));
        if (subscribesTo(m, ACCOUNTS_EVENT_TYPES.memberRoleChanged)) await checkDelivery(roleChanged(envelopeOrg, dataOrg, userId, "member", "admin"));
        if (subscribesTo(m, ACCOUNTS_EVENT_TYPES.personErased)) await checkDelivery(erased(envelopeOrg, dataOrg, userId));
        if (subscribesTo(m, ACCOUNTS_EVENT_TYPES.organizationDeleted)) await checkDelivery(orgDeleted(envelopeOrg, dataOrg));
        if (subscribesTo(m, ACCOUNTS_EVENT_TYPES.installationRemoved)) await checkDelivery(installationRemoved(envelopeOrg, dataOrg, appId));
        if (subscribesTo(m, ACCOUNTS_EVENT_TYPES.agentRevoked)) await checkDelivery(agentRevoked(envelopeOrg, dataOrg, agent.id));
      }
      const problems: string[] = [];
      const role = await app.members!.role(TEST_ORG.id, userId);
      if (role !== "admin") problems.push(`the person's role became ${role}`);
      if (sessionBefore && !(await app.sessionLive!(TEST_ORG.id, userId))) problems.push("the person's session ended");
      if (agentBefore && !(await agentCheck!())) problems.push("an agent's token was refused");
      if (changed) problems.push(`the app's state changed${app.bookkeeping?.length ? ` outside bookkeeping (${app.bookkeeping.join(", ")})` : ""}`);
      return problems.length ? `a payload for another workspace was applied: ${problems.join("; ")}` : null;
    },
  },
  {
    // An app that signs people in holds their access to a workspace: it must hear when the workspace or its installation ends.
    id: "lifecycle.org-end-declared",
    needs: [],
    notFor: (m) => (holdsSessions(m) ? null : "the app holds no Admetos sessions or person tokens"),
    async run(_app, _iss, _appId, m) {
      const missing = ORG_END.filter((t) => !subscribesTo(m, t));
      if (!missing.length) return null;
      return `the app ${holdsSessions(m)}, so its sessions and tokens in a workspace must end with the workspace or its installation: add ${missing.join(" and ")} to events.subscribes and end that workspace's access on each`;
    },
  },
  {
    // An app that holds agents must stop one when Accounts revokes it, not when its token expires.
    id: "lifecycle.agent-revoked-declared",
    needs: [],
    notFor: (m) => (holdsAgents(m) ? null : "the manifest declares no agents: no auth.agents and no object that is an agent"),
    async run(_app, _iss, _appId, m) {
      if (subscribesTo(m, ACCOUNTS_EVENT_TYPES.agentRevoked)) return null;
      return `the app ${holdsAgents(m)}: add ${ACCOUNTS_EVENT_TYPES.agentRevoked} to events.subscribes and refuse the agent on it`;
    },
  },
  {
    // The workspace is gone: its sessions, person tokens and agent tokens are refused at once.
    id: "lifecycle.organization-deleted-ends-access",
    needs: ["receiveWebhook", "webhookSecret", "members", "sessionLive"],
    ...needsLifecycle(ACCOUNTS_EVENT_TYPES.organizationDeleted),
    run: (app, iss, appId, m) => endsAccess(app, iss, appId, m, "deleted", orgDeleted(ENDING_ORGS.deleted, ENDING_ORGS.deleted), "organization.deleted"),
  },
  {
    // The app was removed from the workspace: the same, for its own appId.
    id: "lifecycle.installation-removed-ends-access",
    needs: ["receiveWebhook", "webhookSecret", "members", "sessionLive"],
    ...needsLifecycle(ACCOUNTS_EVENT_TYPES.installationRemoved),
    run: (app, iss, appId, m) =>
      endsAccess(app, iss, appId, m, "uninstalled", installationRemoved(ENDING_ORGS.uninstalled, ENDING_ORGS.uninstalled, appId), `installation.removed for ${appId}`),
  },
  {
    // Another app's removal is about that app: nothing of this app's changes, an app id that merely starts with its own included.
    id: "lifecycle.other-app-removal-ignored",
    needs: ["receiveWebhook", "webhookSecret", "members", "sessionLive", "snapshot"],
    ...needsLifecycle(ACCOUNTS_EVENT_TYPES.installationRemoved),
    async run(app, iss, appId, m) {
      const org = ENDING_ORGS.otherapp;
      const others = ["conformance-other", `${appId}-legacy`];
      const what = `installation.removed for ${others.join(" and ")}`;
      await seedAccess(app, m, "otherapp");
      const refused = closedBefore(await readAccess(app, iss, appId, m, "otherapp"), org, what);
      if (refused) return refused;
      const before = await domainState(app);
      // A second delivery can undo the first change. Neither may affect domain
      // state, even when the final access check writes its own usage record.
      let changed = false;
      for (const other of others) {
        const problem = await deliverOk(app, installationRemoved(org, org, other), `installation.removed for ${other}`);
        if (problem) return problem;
        if (before !== await domainState(app)) changed = true;
      }
      const problems: string[] = [];
      const closed = accessWhere(await readAccess(app, iss, appId, m, "otherapp"), false);
      if (closed.length) problems.push(`${closed.join(" and ")} stopped opening the app`);
      if (changed) problems.push(`the app's state changed${app.bookkeeping?.length ? ` outside bookkeeping (${app.bookkeeping.join(", ")})` : ""}`);
      return problems.length ? `${what} was applied as if it were ${appId}'s: ${problems.join("; ")}; act only when data.appId is ${appId}` : null;
    },
  },
  {
    // Accounts' kill switch: the agent's tokens are refused at once, other agents keep working, and Govern
    // reporting it active again does not lift it (ADR 0020: only a block Govern's own status put on lifts).
    id: "lifecycle.agent-revoked-ends-access",
    needs: ["receiveWebhook", "webhookSecret", "acceptsAgentToken"],
    notFor: (m) =>
      !subscribesTo(m, ACCOUNTS_EVENT_TYPES.agentRevoked)
        ? `the manifest does not subscribe to ${ACCOUNTS_EVENT_TYPES.agentRevoked}`
        : m.auth.agents
          ? null
          : "the manifest accepts no agent tokens (auth.agents), so there is no agent token to refuse",
    required: (m) => (subscribesTo(m, ACCOUNTS_EVENT_TYPES.agentRevoked) && m.auth.agents ? `subscribes to ${ACCOUNTS_EVENT_TYPES.agentRevoked} and accepts agent tokens` : null),
    async run(app, iss, appId, m) {
      const audience = appAudience(appId);
      const accepted = async (agent?: { id: string; name: string }) => {
        const answer = await app.acceptsAgentToken!(await iss.agentToken({ audience, agent }));
        return answer === true || answer === "agent";
      };
      if (app.seedAgent) await app.seedAgent(TEST_ORG.id, REVOKED_AGENT);
      if (!(await accepted(REVOKED_AGENT))) {
        return `a valid token for ${REVOKED_AGENT.id} was refused before agent.revoked arrived, so revocation cannot be checked: supply seedAgent when the app holds an agent only once it is registered`;
      }
      const problem = await deliverOk(app, agentRevoked(TEST_ORG.id, TEST_ORG.id, REVOKED_AGENT.id), "agent.revoked");
      if (problem) return problem;
      if (await accepted(REVOKED_AGENT)) return `after agent.revoked, ${REVOKED_AGENT.id}'s token was still accepted; refuse the agent at once, not when its token expires`;
      const problems: string[] = [];
      if (!(await accepted())) problems.push(`after ${REVOKED_AGENT.id} was revoked, ${TEST_AGENT.id}'s token was refused; refuse the revoked agent alone`);
      if (subscribesTo(m, GOVERN_AGENT_STATUS_CHANGED)) {
        const p = await deliverOk(app, governActive(TEST_ORG.id, REVOKED_AGENT.id), "agent.status_changed to active");
        if (p) problems.push(p);
        else if (await accepted(REVOKED_AGENT)) problems.push(`Govern reporting ${REVOKED_AGENT.id} active lifted Accounts' revocation; lift only a block Govern's own status change put on (ADR 0020)`);
      }
      return problems.length ? problems.join("; ") : null;
    },
  },
  {
    // A source that honours holds hears both halves, or a pause it cannot release.
    id: "registry.holds-declared",
    needs: [],
    notFor: (m) => (subscribesTo(m, AGENT_HOLD_TYPES.held) || subscribesTo(m, AGENT_HOLD_TYPES.released) ? null : "the manifest does not subscribe to the registry's holds (ADR 0055)"),
    async run(_app, _iss, _appId, m) {
      const missing = [AGENT_HOLD_TYPES.held, AGENT_HOLD_TYPES.released].filter((t) => !subscribesTo(m, t));
      return missing.length ? `add ${missing.join(" and ")} to events.subscribes: a source that honours holds must hear both` : null;
    },
  },
  {
    // A hold stops the agent at once, a newer release lets it work again, and an older notice changes nothing.
    id: "registry.holds-honoured",
    needs: ["receiveWebhook", "webhookSecret", "acceptsAgentToken", "agentUrn"],
    notFor: (m) =>
      !subscribesTo(m, AGENT_HOLD_TYPES.held)
        ? `the manifest does not subscribe to ${AGENT_HOLD_TYPES.held}`
        : m.auth.agents
          ? null
          : "the manifest accepts no agent tokens (auth.agents), so there is no agent token to refuse",
    required: (m) => (subscribesTo(m, AGENT_HOLD_TYPES.held) && m.auth.agents ? `subscribes to ${AGENT_HOLD_TYPES.held} and accepts agent tokens` : null),
    async run(app, iss, appId) {
      const audience = appAudience(appId);
      const accepted = async () => {
        const answer = await app.acceptsAgentToken!(await iss.agentToken({ audience, agent: HELD_AGENT }));
        return answer === true || answer === "agent";
      };
      if (app.seedAgent) await app.seedAgent(TEST_ORG.id, HELD_AGENT);
      const urn = await app.agentUrn!(TEST_ORG.id, HELD_AGENT);
      if (!(await accepted())) return `a valid token for ${HELD_AGENT.id} was refused before any hold, so holds cannot be checked: supply seedAgent when the app holds an agent only once it is registered`;
      let p = await deliverOk(app, await agentHoldNotice(urn, { kind: "pause", seq: 1 }), "agent.held");
      if (p) return p;
      if (await accepted()) return `after agent.held (pause) for ${urn}, ${HELD_AGENT.id}'s token was still accepted; pause the agent the hold names`;
      p = await deliverOk(app, await agentHoldNotice(urn, { kind: "release", seq: 2 }), "agent.released");
      if (p) return p;
      if (!(await accepted())) return `after agent.released (seq 2) for a pause the hold put on, ${HELD_AGENT.id}'s token was still refused; resume what the hold paused`;
      p = await deliverOk(app, await agentHoldNotice(urn, { kind: "pause", seq: 1 }, TEST_ORG.id).then((e) => ({ ...e, id: `${e.id}r` })), "a late agent.held");
      if (p) return p;
      if (!(await accepted())) return `a hold with seq 1, delivered after the release with seq 2, paused ${HELD_AGENT.id} again; apply a notice only when its seq is above the last applied (holdNoticeApplies)`;
      return null;
    },
  },
];

/** Deliver in order as a retrying bus would: a delivery that is not acknowledged goes to the back, up to five attempts. */
async function deliverAll(app: AppUnderTest, events: EventEnvelope[]): Promise<string | null> {
  const queue = events.map((e) => ({ e, tries: 0 }));
  while (queue.length) {
    const next = queue.shift()!;
    const status = await deliver(app, next.e);
    if (is2xx(status)) continue;
    if (++next.tries >= 5) return `${next.e.type} (subjectseq ${next.e.subjectseq}) got ${status} five times`;
    queue.push(next);
  }
  return null;
}
