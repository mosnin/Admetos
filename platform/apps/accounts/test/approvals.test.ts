import { describe, expect, it } from "vitest";
import { bindAgent } from "../src/agents.js";
import type { AutonomySource, LoggedDecision } from "../src/autonomy.js";
import { needs, standing } from "../src/approvals-pages.js";
import { org, person, setup } from "./helpers.js";

const HANDLE = "apr_0123456789abcdefghijklmnop";
const HASH = `sha256:${"ab".repeat(32)}`;
const inAnHour = () => new Date(Date.now() + 3_600_000).toISOString();
const ago = (ms: number) => new Date(Date.now() - ms).toISOString();

/** A held call, as the gateway's decision log answers it (apps/mcp/src/decisions.ts). */
function held(orgId: string, over: Partial<LoggedDecision> = {}): LoggedDecision {
  return {
    id: "rcpt_held_1",
    orgId,
    at: ago(25 * 60_000),
    principal: { kind: "agent", id: "agt_live_ledger001" },
    app: "operate",
    tool: "delete_project",
    action: { effect: "destructive", irreversible: true, areas: [], declared: true, target: "urn:admetos:operate:project:p1" },
    decision: "require_approval",
    reasons: [{ code: "floor.irreversible_two_agents" }],
    obligations: [{ count: 2, approvers: ["person"] }],
    argumentsHash: HASH,
    traceId: "0af7651916cd43dd8448eb211c80319c",
    handle: HANDLE,
    expiresAt: inAnHour(),
    status: "held",
    ...over,
  };
}

/** The gateway's entrypoint, answering a decision log, and remembering which org it was asked for. */
function gateway(log: (orgId: string) => LoggedDecision[], opts: { approval?: unknown; down?: boolean } = {}) {
  const asked: string[] = [];
  const source: AutonomySource = {
    async report() {
      return null;
    },
    async decisions(orgId, o) {
      asked.push(orgId);
      if (opts.down) throw new Error("unreachable");
      return log(orgId).filter((d) => !o.waiting || d.status === "held");
    },
    async decision(orgId, id) {
      asked.push(orgId);
      const record = log(orgId).find((d) => d.id === id || d.handle === id);
      return record ? { record, ...(opts.approval !== undefined ? { approval: opts.approval } : {}) } : null;
    },
  };
  return { source, asked };
}

describe("the approvals queue", () => {
  it("shows a member what is waiting, oldest first, and where to answer it", async () => {
    let orgId = "";
    const older = (o: string) => held(o, { id: "rcpt_held_0", handle: "apr_aaaaaaaaaaaaaaaaaaaaaaaaaa", tool: "send_invoice", at: ago(3 * 3_600_000) });
    const g = gateway((o) => (o === orgId ? [held(o), older(o)] : []));
    const env = await setup({ autonomy: g.source });
    const acme = await org(env, "acme");
    orgId = acme.id;
    await bindAgent((await env.auth.$context).adapter, { orgId: acme.id, agentId: "agt_live_ledger001", name: "Ledger bot", appId: "govern" });

    const res = await acme.member.browser.fetch("/orgs/acme/approvals");
    expect(res.status).toBe(200);
    // Signed-in pages run the squircle engine; its Safari path paints through a data: image, and nothing else widens.
    expect(res.headers.get("content-security-policy")).toBe("default-src 'none'; style-src 'self'; font-src 'self'; img-src 'self' data:; script-src 'self'; base-uri 'none'; frame-ancestors 'none'");
    const html = await res.text();
    expect(html).toContain('<script src="/assets/squircles.js" referrerpolicy="no-referrer" defer></script>');
    expect(html).toContain('<h1 class="ui-vt">Approvals</h1>');
    expect(html).toContain("2 waiting, the oldest for 3 h");
    expect(html.indexOf("send_invoice")).toBeLessThan(html.indexOf("delete_project"));
    expect(html).toContain(`href="/orgs/acme/approvals/${HANDLE}"`);
    expect(html).toContain("Ledger bot");

    const one = await (await acme.member.browser.fetch(`/orgs/acme/approvals/${HANDLE}`)).text();
    // The call, in words: what it does, why it was held, what it needs. Never its arguments.
    expect(one).toContain("Deletes, cannot be undone");
    expect(one).toContain("It cannot be undone, so two others must agree");
    expect(one).toContain("2 people, not the one who asked");
    expect(one).toContain("Not shown here.");
    expect(one).toContain(`href="/l/${encodeURIComponent(`urn:admetos:govern:call_approval:${HANDLE}`)}">Answer in Govern</a>`);
    expect(one).toContain('aria-current="true"');
    // Outsiders see nothing and the gateway is not asked for them.
    const before = g.asked.length;
    const outsider = await person(env, "eve@example.com");
    expect((await outsider.browser.fetch("/orgs/acme/approvals")).status).toBe(403);
    expect(g.asked).toHaveLength(before);
  });

  it("says so when nothing waits, when the log is down, and when a call is not in this workspace", async () => {
    const env = await setup({ autonomy: gateway(() => []).source });
    const acme = await org(env, "acme");
    expect(await (await acme.owner.browser.fetch("/orgs/acme/approvals")).text()).toContain("Nothing is waiting on a person.");
    const missing = await acme.owner.browser.fetch(`/orgs/acme/approvals/${HANDLE}`);
    expect(missing.status).toBe(404);
    expect(await missing.text()).toContain("No held call by that name in this workspace.");

    const down = await setup({ autonomy: gateway(() => [], { down: true }).source });
    const acme2 = await org(down, "acme");
    expect(await (await acme2.owner.browser.fetch("/orgs/acme/approvals")).text()).toContain("Held calls are unavailable right now.");

    const none = await setup();
    const acme3 = await org(none, "acme");
    expect(await (await acme3.owner.browser.fetch("/orgs/acme/approvals")).text()).toContain("The gateway is not connected to this console.");
  });

  it("drops rows that belong to another workspace", async () => {
    const g = gateway(() => [held("org_someone_else")]);
    const env = await setup({ autonomy: g.source });
    const acme = await org(env, "acme");
    const html = await (await acme.owner.browser.fetch("/orgs/acme/approvals")).text();
    expect(html).not.toContain("delete_project");
    expect((await acme.owner.browser.fetch(`/orgs/acme/approvals/${HANDLE}`)).status).toBe(404);
  });

  it("shows Govern's answers so far, and an approved call as waiting for its agent", async () => {
    const approval = (o: string) => ({
      handle: HANDLE,
      orgId: o,
      status: "approved",
      obligations: [{ type: "approval", reason: "floor.sensitive_human_approval", count: 1, approvers: ["person"], distinctRoles: false, excludeRequester: true, argumentsHash: HASH }],
      argumentsHash: HASH,
      votes: [{ principal: { kind: "person", id: "u_someone", role: "admin" }, decision: "approve", at: ago(60_000) }],
      expiresAt: inAnHour(),
      decidedAt: ago(60_000),
    });
    const env2 = await setup({
      autonomy: {
        report: async () => null,
        decisions: async () => [],
        decision: async (o) => ({ record: held(o), approval: approval(o) }),
      },
    });
    const acme2 = await org(env2, "acme");
    const html = await (await acme2.owner.browser.fetch(`/orgs/acme/approvals/${HANDLE}`)).text();
    expect(html).toContain("Approved, waiting for the agent to run it");
    expect(html).toContain("It runs the next time");
    expect(html).not.toContain("Answer in Govern");
  });
});

describe("a decision, explained", () => {
  it("opens from Autonomy for owners and admins, and escapes what it shows", async () => {
    let orgId = "";
    const denied = (o: string) => held(o, { id: "rcpt_denied", decision: "deny", reasons: [{ code: "policy.denied", policy: "no <b>prod</b>" }], obligations: [], status: undefined, expiresAt: undefined, handle: undefined, tool: "<script>x</script>" });
    const env = await setup({ autonomy: gateway((o) => (o === orgId ? [denied(o)] : [])).source });
    const acme = await org(env, "acme");
    orgId = acme.id;
    const res = await acme.owner.browser.fetch("/orgs/acme/autonomy/decisions/rcpt_denied");
    expect(res.status).toBe(200);
    const html = await res.text();
    expect(html).toContain("Refused by policy");
    expect(html).toContain("A workspace policy refuses it");
    expect(html).not.toContain("<script>x");
    expect(html).not.toContain("<b>prod");
    expect((await acme.member.browser.fetch("/orgs/acme/autonomy/decisions/rcpt_denied")).status).toBe(403);
    expect((await acme.owner.browser.fetch("/orgs/acme/autonomy/decisions/rcpt_nope")).status).toBe(404);
  });
});

describe("how a decision is said", () => {
  it("names where a call stands in one word", () => {
    const now = Date.now();
    expect(standing(held("o"), now)).toEqual({ word: "Waiting", tone: "warn" });
    expect(standing(held("o", { expiresAt: ago(1000) }), now).word).toBe("Lapsed");
    expect(standing(held("o", { status: "ran" }), now).word).toBe("Ran");
    expect(standing(held("o", { status: "ended", endReason: "denied" }), now).word).toBe("Refused");
    expect(standing(held("o", { decision: "deny" }), now).word).toBe("Denied");
    expect(needs({ obligations: [{ count: 1, approvers: ["person"], role: "admin" }] })).toBe("1 person, admins, not the one who asked");
  });
});
