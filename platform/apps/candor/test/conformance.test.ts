import { describe, expect, it } from "vitest";
import { CONFORMANCE_TEAMS, ENDING_ORGS, formatResults, mockIssuer, RULE_IDS, runConformance, TEST_AGENT, TEST_ORG } from "@admetos/conformance";
import { ACCOUNTS_EVENT_TYPES, accountsUrn, EVENTS_AUDIENCE, RECEIPT_ID_HEADER, type EventEnvelope } from "@admetos/contracts";
import { createEvent } from "@admetos/sdk/events";
import { inTrace, tracedFetch } from "@admetos/sdk/trace";
import { appTokens, drainOutbox, httpBusPublisher } from "../src/outbox.js";
import { liveSession, memberRole, memberTeams, signIn } from "../src/members.js";
import { secretsFor } from "../src/subscriptions.js";
import { accountsEvent, manifest, world } from "./harness.js";

/**
 * The platform's offline conformance kit (packages/conformance) against
 * Candor's real routes, verifier and D1 schema. M1 runs the manifest, token,
 * webhook, lifecycle, back-channel logout and policy rules that apply to an
 * app; M3 adds the evidence tools, so the policy rules over declarations
 * and the compensation round trip (ADR 0032 decision 8) run against real
 * calls; M5 adds the review tools, so the round trip also imports a review
 * and archives it, and the irreversible and untrusted-output rules read real
 * declarations (review_submit, review_get). The delivery rules run against
 * the real outbox in delivery.test.ts (M6). The publish hook runs Candor's
 * own drain in the cron's trace (trace.self-initiated-traceparent), and the
 * ordering hook delivers a person's footing out of order
 * (webhook.out-of-order-converges). The reaction rules (REACTION_RULES) are
 * still to be wired, and say so with their reason.
 */
const TABLES_SQL = "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name";

describe("Admetos conformance", () => {
  it("passes every rule that applies to Candor so far", async () => {
    const iss = await mockIssuer();
    // The kit addresses logout tokens to the manifest id in place of the OAuth client id (packages/conformance).
    const w = await world({ iss, clientId: "candor" });
    // The bus's subscriptions in every workspace the kit delivers into, as the cron makes them.
    for (const org of [TEST_ORG.id, ...Object.values(ENDING_ORGS)]) await w.subscribe(org);

    const req = (path: string, token: string) => w.app.request(`https://candor.sh${path}`, { headers: { authorization: `Bearer ${token}` } });
    let inbound = 0;

    const { results } = await runConformance(
      {
        manifest,
        acceptsToken: async (t) => (await req("/v1/me", t)).status === 200,
        acceptsPersonToken: async (t) => (await req("/v1/settings", t)).status === 200,
        acceptsAgentToken: async (t) => {
          const res = await req("/v1/me", t);
          if (res.status !== 200) return null;
          return ((await res.json()) as { kind: string }).kind === "agent" ? "agent" : "person";
        },
        requiredScopes: ["openid"],
        requiredAgentScopes: ["drive:app"],
        receiveWebhook: async (body, headers) => (await w.app.request("https://candor.sh/v1/webhooks/events", { method: "POST", headers, body })).status,
        webhookSecret: async (e: EventEnvelope) => (await secretsFor(w.d1, w.key, e.orgid, e.type))[0],
        receiveLogout: async (token) =>
          (await w.app.request("https://candor.sh/auth/backchannel-logout", { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: `logout_token=${encodeURIComponent(token)}` })).status,
        snapshot: async () => {
          const out: Record<string, unknown> = {};
          for (const { name } of w.raw.prepare(TABLES_SQL).all() as { name: string }[]) out[name] = w.raw.prepare(`SELECT * FROM ${name}`).all();
          return JSON.parse(JSON.stringify(out));
        },
        bookkeeping: ["received_events"],
        members: {
          async seed(m) {
            await signIn(w.d1, { org: m.org, sub: m.userId, role: m.role, name: m.name, sid: `sid_${m.userId}`, sessionHash: `hash_${m.org}_${m.userId}` }, w.now());
            // One piece of their work: a proposed change to the trust page.
            w.raw
              .prepare("INSERT INTO changesets (org_id, id, target_kind, target_id, base_version, content_json, proposed_by, created_at) VALUES (?, ?, 'trust_page', 'tp_conformance', 0, '{}', ?, ?)")
              .run(m.org, `chg_${m.org}_${m.userId}`, m.userId, new Date(w.now()).toISOString());
          },
          role: (org, userId) => memberRole(w.d1, org, userId),
          workRecords: async (org) => (w.raw.prepare("SELECT count(*) AS n FROM changesets WHERE org_id = ?").get(org) as { n: number }).n,
        },
        // Candor keeps the bus's order for one record where it has one: a person's footing (role and teams), which
        // Accounts numbers with membershipVersion. Each key is a person; their footing changes three times, each event
        // carrying the whole footing at its version, and Candor keeps the newest version applied and drops an older
        // one (membershipChangeApplies), so any order the bus delivers in ends the same. The bus's subjectseq rises
        // with the version here, as it does when Accounts publishes them.
        ordering: {
          async events(key) {
            const userId = key === "conformance-a" ? "usr_ordering_a" : "usr_ordering_b";
            await signIn(w.d1, { org: TEST_ORG.id, sub: userId, role: "member", membershipVersion: 1, name: "Ordered Person", sid: `sid_${userId}`, sessionHash: `hash_${userId}` }, w.now());
            const subject = accountsUrn("person", userId);
            const [t1, t2] = [CONFORMANCE_TEAMS.design, CONFORMANCE_TEAMS.support];
            return [
              accountsEvent(ACCOUNTS_EVENT_TYPES.memberRoleChanged, TEST_ORG.id, subject, { memberId: `mem_${userId}`, userId, role: "admin", previousRole: "member", by: "usr_admin", membershipVersion: 2, teams: [t1] }),
              accountsEvent(ACCOUNTS_EVENT_TYPES.memberTeamsChanged, TEST_ORG.id, subject, { userId, role: "admin", teams: [t1, t2], by: "usr_admin", membershipVersion: 3 }),
              accountsEvent(ACCOUNTS_EVENT_TYPES.memberRoleChanged, TEST_ORG.id, subject, { memberId: `mem_${userId}`, userId, role: "member", previousRole: "admin", by: "usr_admin", membershipVersion: 4, teams: [t2] }),
            ];
          },
          state: async (subject) => {
            const userId = subject.slice(subject.lastIndexOf(":") + 1);
            return w.raw.prepare("SELECT role, teams_json, membership_version FROM members WHERE org_id = ? AND account_sub = ?").get(TEST_ORG.id, userId) ?? null;
          },
        },
        sessionLive: (org, userId) => liveSession(w.d1, org, userId, w.now()),
        teams: (org, userId) => memberTeams(w.d1, org, userId),
        inboundEvent: async () =>
          createEvent({
            source: "adm://accounts",
            type: ACCOUNTS_EVENT_TYPES.agentRevoked,
            subject: accountsUrn("agent", `agt_inbound_${++inbound}x`),
            orgid: TEST_ORG.id,
            actortype: "system",
            actorid: "accounts",
            data: { org: TEST_ORG.id, agentId: `agt_inbound_${inbound}x`, by: "usr_operator" },
          }),
        // A person could not un-revoke an agent; the closest change is the record being cleared.
        undoInbound: async (e) => {
          w.raw.prepare("DELETE FROM revoked_agents WHERE org_id = ? AND agent_id = ?").run(e.orgid, (e.data as { agentId: string }).agentId);
        },
        roundTrip: {
          // A new nda item each time; the call publishes it, its inverse restricts it back.
          async arguments(tool) {
            // A questionnaire in Candor's space each time; the import makes a review, its inverse archives it.
            if (tool === "review_import") {
              const f = w.drive.add({ org: TEST_ORG.id, mediaType: "text/csv", data: "id,section,question,type\nA1,Access,Do you enforce MFA for all staff?,yes/no\n" });
              return { source: w.drive.urn(f) };
            }
            if (tool !== "evidence_set_tier") return undefined;
            const f = w.drive.add({ org: TEST_ORG.id });
            const admin = await w.personToken("usr_conformance_admin", "admin", TEST_ORG.id);
            const r = await w.call("POST", "/v1/evidence", admin, { driveUrn: w.drive.urn(f), title: "Report", tier: "nda" });
            return { evidence: r.body.evidence.urn, tier: "public" };
          },
          // Through the gateway, with Govern's receipt as the gateway sends it. Candor holds every agent call to the floor
          // whatever its receipt (mcp.ts), so the external tool's round trip is a person's: an admin through the gateway.
          async call(tool, args) {
            const t =
              tool === "evidence_set_tier" || tool === "review_import"
                ? await w.personToken("usr_conformance_admin", "admin", TEST_ORG.id)
                : await iss.agentToken({ audience: "urn:admetos:app:candor", agent: { id: TEST_AGENT.id, name: "Test" }, org: TEST_ORG.id, scope: "drive:app" });
            const res = await w.app.request("https://candor.sh/mcp", {
              method: "POST",
              headers: { authorization: `Bearer ${t}`, "content-type": "application/json", [RECEIPT_ID_HEADER]: "rcp_conformance" },
              body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: tool, arguments: args } }),
            });
            return ((await res.json()) as { result: unknown }).result;
          },
        },
        mcpTools: async () => {
          const t = await iss.agentToken({ audience: "urn:admetos:app:candor", agent: { id: TEST_AGENT.id, name: "Test" }, org: TEST_ORG.id, scope: "drive:app" });
          const res = await w.app.request("https://candor.sh/mcp", { method: "POST", headers: { authorization: `Bearer ${t}`, "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }) });
          return ((await res.json()) as { result: unknown }).result;
        },
        // Both charge the workspace's wallet: declared external, in the billing area.
        spendingTools: ["review_import", "review_draft"],
        // One event of each kind Candor publishes about its records, from its own outbox after real calls.
        objectEvents: async () => {
          const admin = await w.personToken("usr_conformance_admin", "admin", TEST_ORG.id);
          const f = w.drive.add({ org: TEST_ORG.id });
          const ev = await w.call("POST", "/v1/evidence", admin, { driveUrn: w.drive.urn(f), title: "Report", tier: "nda" });
          const page = (await w.call("GET", "/v1/trust_page", admin)).body.trustPage;
          const cs = await w.call("POST", "/v1/trust_page/changesets", admin, { baseVersion: page?.currentVersion ?? 0, content: { company: "Conformance Inc", evidence: [ev.body.evidence.id] } });
          await w.call("POST", "/v1/trust_page/changesets", admin, { baseVersion: page?.currentVersion ?? 0, content: { company: "Superseded Inc" } });
          await w.call("POST", "/v1/trust_page/publish", admin, { changeset: cs.body.changeset.id });
          await w.call("POST", "/v1/answers", admin, { question: "Do you encrypt data at rest?", answerType: "yes_no", text: "Yes.", citations: ["urn:admetos:companyos:document:pol_1"] });
          const q = w.drive.add({ org: TEST_ORG.id, mediaType: "text/csv", data: "id,section,question,type\nA1,Access,Do you enforce MFA for all staff?,yes/no\n" });
          const rv = await w.call("POST", "/v1/reviews", admin, { sourceDriveUrn: w.drive.urn(q) });
          await w.call("POST", `/v1/reviews/${rv.body.review.id}/draft`, admin, {});
          const item = (await w.call("GET", `/v1/reviews/${rv.body.review.id}`, admin)).body.items[0];
          await w.call("POST", `/v1/reviews/${rv.body.review.id}/items/${item.id}/approve`, admin, { text: "Yes.", citations: ["urn:admetos:companyos:document:pol_1"] });
          const rows = w.raw.prepare("SELECT type, envelope FROM outbox ORDER BY rowid").all() as { type: string; envelope: string }[];
          const one = new Map<string, unknown>();
          for (const r of rows) if (!one.has(r.type)) one.set(r.type, JSON.parse(r.envelope));
          return [...one.values()];
        },
        // Candor's own calls: the cron's drain of the outbox, through the platform, in the cron's trace.
        publish: async (platform) => {
          const outbound = tracedFetch((i, init) => platform.fetch(i, init));
          const tokens = appTokens({ issuer: platform.issuer, clientId: "candor", clientSecret: "candor-secret", fetch: outbound });
          const bus = httpBusPublisher({ eventsUrl: platform.eventsUrl, tokenFor: (org) => tokens(org, EVENTS_AUDIENCE, ["events:publish"]), fetch: outbound });
          await inTrace("candor", () => drainOutbox(w.d1, bus, w.now()), undefined, { name: "candor.scheduled" });
        },
        // Every rule is accounted for (ADR 0078: conformance in full from M6); each one Candor does not run says why.
        notApplicable: {
          REACTION_RULES:
            "not wired to the kit yet: Candor's reactions (Drive file.blocked, Company OS commits) are derived with deriveEvent and published from the outbox; their cause, hop and key are tested in evidence.test.ts and answers.test.ts, and the outbox's delivery rules in delivery.test.ts",
          CLIENT_PROFILE_RULES: "Candor's MCP endpoint is reached through the gateway only (ADR 0078 decision 8); people connect their clients to the gateway, not to Candor",
        },
      },
      { issuer: iss },
    );

    const failed = results.filter((r) => !r.ok);
    expect(failed, formatResults(failed)).toEqual([]);
    // Full accounting: every rule of the suite left a result, run or not applicable with its reason.
    expect([...new Set(results.map((r) => r.id))].sort()).toEqual([...RULE_IDS].sort());
    const ran = results.filter((r) => r.ok && !r.notApplicable).map((r) => r.id);
    for (const id of [
      "manifest.valid",
      "token.valid-accepted",
      "token.expired-refused",
      "token.wrong-audience-refused",
      "token.wrong-issuer-refused",
      "token.missing-org-refused",
      "token.id-token-refused",
      "token.unsigned-refused",
      "token.missing-scope-refused",
      "token.agent-refused-for-people",
      "token.agent-valid-accepted",
      "token.agent-missing-scope-refused",
      "token.agent-person-token-refused",
      "token.retired-kid-refused",
      "mcp.gateway-token-refused",
      "webhook.signed-accepted",
      "webhook.unsigned-refused",
      "webhook.tampered-refused",
      "webhook.stale-refused",
      "webhook.bad-signature-refused",
      "webhook.replay-outside-window-refused",
      "webhook.redelivery-idempotent",
      "webhook.out-of-order-converges",
      "lifecycle.member-removed-ends-access",
      "lifecycle.role-change-never-widens",
      "lifecycle.role-change-out-of-order",
      "lifecycle.team-footing-out-of-order",
      "lifecycle.person-erased-replaces-names",
      "lifecycle.cross-org-ignored",
      "lifecycle.org-end-declared",
      "lifecycle.agent-revoked-declared",
      "lifecycle.organization-deleted-ends-access",
      "lifecycle.installation-removed-ends-access",
      "lifecycle.other-app-removal-ignored",
      "lifecycle.agent-revoked-ends-access",
      "policy.tools-declared",
      "policy.irreversible-declared",
      "policy.declarations-match-tools",
      "policy.untrusted-output-declared",
      "policy.compensation-round-trip",
      "policy.spend-declared",
      "objects.urls-on-app-hosts",
      "objects.events-name-their-record",
      "trace.self-initiated-traceparent",
      "logout.backchannel-accepted",
      "clients.tool-names",
      "clients.tool-schemas",
      "clients.tool-annotations",
    ])
      expect(ran, id).toContain(id);
  });
});
