// The fake adapter: deterministic fixtures in the platform's own shapes, for tests, previews and the
// surfaces whose backend has not landed (SURFACES in port.ts). Times are relative to a fixed clock so
// tests and screenshots never drift. It keeps state in memory, so a vote, a pause or a revoke changes
// what the next read returns, the way the real service would.
import { type AdmetosClient, ClientError, type Page, type WorkFilter } from "./port";
import type { Agent, AgentRun, Approval, Card, ChatMessage, Connection, DriveItem, Mandate, Member, Policy, Team, Viewer, Wallet, WorkItem } from "./types";

export type Scenario = "new" | "solo" | "org";

/** Every fixture time is minutes before this instant. */
export const FAKE_NOW = Date.parse("2026-12-08T15:00:00Z");
const ago = (minutes: number) => new Date(FAKE_NOW - minutes * 60_000).toISOString();
const ahead = (minutes: number) => new Date(FAKE_NOW + minutes * 60_000).toISOString();
const usd = (dollars: number) => Math.round(dollars * 1_000_000);

const ME = { id: "usr_ada", name: "Ada Okafor", email: "ada@example.com" };

const personal = { id: "org_p_ada", slug: "p-8k2m4q7xw1za", name: "Ada's workspace", personal: true, role: "owner" as const };
const team = { id: "org_northwind", slug: "northwind", name: "Northwind", personal: false, role: "admin" as const };

function agentsFor(scenario: Scenario): Agent[] {
  if (scenario === "new") return [];
  const base: Agent[] = [
    {
      id: "agt_01scout",
      name: "Scout",
      home: { kind: "govern", app: "govern", label: "Govern" },
      mode: "always_on",
      state: "working",
      doing: "Drafting replies to 12 new leads in Scalar",
      focus: "urn:admetos:scalar:deal:dl_4821",
      lastActiveAt: ago(0),
      owner: { id: ME.id, name: ME.name },
      spendMicros: usd(18.4),
      callsToday: 214,
      asked30d: 9,
      scorecard: { met: 41, missed: 4, refuted: 1, trend: [0.78, 0.81, 0.86, 0.89, 0.9, 0.93] },
      mandates: 2,
    },
    {
      id: "agt_02ledger",
      name: "Ledger",
      home: { kind: "product", app: "operate", label: "Operate" },
      mode: "always_on",
      state: "idle",
      doing: "Closed 6 overdue invoices",
      focus: null,
      lastActiveAt: ago(38),
      owner: { id: ME.id, name: ME.name },
      spendMicros: usd(3.12),
      callsToday: 48,
      asked30d: 2,
      scorecard: { met: 18, missed: 1, refuted: 0, trend: [null, 0.9, 0.92, 0.95, 0.95, 0.96] },
      mandates: 1,
    },
    {
      id: "agt_03relay",
      name: "Relay",
      home: { kind: "federated", app: "openai", label: "From another platform" },
      mode: "on_demand",
      state: "paused",
      doing: "Paused after a denied payment",
      focus: null,
      lastActiveAt: ago(60 * 26),
      owner: { id: ME.id, name: ME.name },
      spendMicros: usd(0.84),
      callsToday: 0,
      asked30d: 3,
      scorecard: { met: 3, missed: 2, refuted: 0, trend: [null, null, 0.5, 0.6, 0.6, 0.6] },
      mandates: 0,
    },
  ];
  if (scenario === "solo") return base;
  return [
    ...base,
    {
      id: "agt_04harbor",
      name: "Harbor",
      home: { kind: "product", app: "podium", label: "Podium" },
      mode: "always_on",
      state: "working",
      doing: "Taking notes in the weekly planning call",
      focus: "urn:admetos:podium:call:cl_77",
      lastActiveAt: ago(0),
      owner: { id: "usr_ben", name: "Ben Ito" },
      spendMicros: usd(9.9),
      callsToday: 77,
      asked30d: 1,
      scorecard: { met: 22, missed: 0, refuted: 0, trend: [0.9, 0.95, 1, 1, 1, 1] },
      mandates: 1,
    },
    {
      id: "agt_05quill",
      name: "Quill",
      home: { kind: "product", app: "marketer", label: "Marketer" },
      mode: "on_demand",
      state: "offline",
      doing: null,
      focus: null,
      lastActiveAt: ago(60 * 24 * 6),
      owner: { id: "usr_cleo", name: "Cleo Park" },
      spendMicros: 0,
      callsToday: 0,
      asked30d: 0,
      scorecard: null,
      mandates: 0,
    },
  ];
}

function approvalsFor(scenario: Scenario): Approval[] {
  if (scenario === "new") return [];
  const list: Approval[] = [
    {
      handle: "apr_01jq8x2m4n6p8r0t2v4x6z8b0c",
      status: "pending",
      agent: { id: "agt_01scout", name: "Scout" },
      app: "scalar",
      tool: "send_emails",
      summary: "Send 40 follow-up emails to the Q4 trade show list",
      effect: "external",
      reach: 40,
      costMicros: usd(0.4),
      undoable: false,
      requestedAt: ago(6),
      expiresAt: ahead(60 * 23),
      votesNeeded: 1,
      mayVote: true,
    },
    {
      handle: "apr_01jq8x2m4n6p8r0t2v4x6z8b0d",
      status: "pending",
      agent: { id: "agt_02ledger", name: "Ledger" },
      app: "operate",
      tool: "archive_tasks",
      summary: "Archive 6 invoices marked paid in the Finance project",
      effect: "write",
      reach: 6,
      costMicros: null,
      undoable: true,
      requestedAt: ago(41),
      expiresAt: ahead(60 * 22),
      votesNeeded: 1,
      mayVote: true,
    },
  ];
  if (scenario === "org")
    list.push({
      handle: "apr_01jq8x2m4n6p8r0t2v4x6z8b0e",
      status: "pending",
      agent: { id: "agt_04harbor", name: "Harbor" },
      app: "connections",
      tool: "github.merge_pull_request",
      summary: "Merge pull request 412 into main in northwind/web",
      effect: "destructive",
      reach: 1,
      costMicros: null,
      undoable: false,
      requestedAt: ago(3),
      expiresAt: ahead(60 * 2),
      votesNeeded: 2,
      mayVote: true,
    });
  return list;
}

function workFor(scenario: Scenario): WorkItem[] {
  if (scenario === "new") return [];
  const rows: [number, string, string, string | null, string | null, "user" | "agent" | "system", string | null][] = [
    [2, "scalar", "deal.updated", "urn:admetos:scalar:deal:dl_4821", "Acme renewal", "agent", "Scout"],
    [9, "operate", "task.completed", "urn:admetos:operate:task:tk_9912", "Reconcile November card spend", "agent", "Ledger"],
    [14, "podium", "call.started", "urn:admetos:podium:call:cl_77", "Weekly planning", "user", "Ben Ito"],
    [33, "connections", "connection.connected", "urn:admetos:connections:connection:con_github", "GitHub", "user", "Ada Okafor"],
    [58, "operate", "task.created", "urn:admetos:operate:task:tk_9920", "Draft the January budget", "user", "Ada Okafor"],
    [95, "govern", "call_approval.decided", "urn:admetos:govern:call_approval:apr_01jq8x2m4n6p8r0t2v4x6z8b0a", "Pay the hosting invoice", "user", "Ada Okafor"],
    [60 * 5, "scalar", "contact.created", "urn:admetos:scalar:contact:ct_118", "Mira Holt", "agent", "Scout"],
    [60 * 26, "billing", "wallet.topped_up", null, null, "system", null],
    [60 * 30, "operate", "task.completed", "urn:admetos:operate:task:tk_9874", "Send the Q4 investor update", "user", "Ada Okafor"],
  ];
  return rows.map(([m, app, type, subject, title, kind, name], i) => ({
    id: `evt_${String(i).padStart(4, "0")}`,
    time: ago(m),
    app,
    type,
    subject: subject as WorkItem["subject"],
    title,
    actor: { kind, name },
    traceId: i % 3 === 0 ? `4bf92f3577b34da6a3ce929d0e0e47${String(i).padStart(2, "0")}` : null,
  }));
}

function connectionsFor(scenario: Scenario): Connection[] {
  if (scenario === "new") return [];
  const list: Connection[] = [
    { id: "con_01github", provider: "github", toolkit: "github", label: "GitHub", account: scenario === "org" ? "northwind" : "ada-okafor", owner: scenario === "org" ? "workspace" : "me", status: "active", grants: [{ kind: "agent", id: "agt_01scout", name: "Scout" }], connectedAt: ago(33) },
    { id: "con_02gmail", provider: "composio", toolkit: "gmail", label: "Gmail", account: ME.email, owner: "me", status: "active", grants: [{ kind: "agent", id: "agt_01scout", name: "Scout" }, { kind: "app", id: "scalar", name: "Scalar" }], connectedAt: ago(60 * 24 * 9) },
    { id: "con_03vercel", provider: "vercel", toolkit: "vercel", label: "Vercel", account: "ada-okafor", owner: "me", status: "failed", grants: [], connectedAt: ago(60 * 24 * 2) },
  ];
  if (scenario === "org") list.push({ id: "con_04cf", provider: "cloudflare", toolkit: "cloudflare", label: "Cloudflare", account: "northwind.dev", owner: "workspace", status: "active", grants: [{ kind: "members", id: "members", name: "Everyone in Northwind" }], connectedAt: ago(60 * 24 * 20) });
  return list;
}

function walletFor(scenario: Scenario): Wallet {
  if (scenario === "new") return { balanceMicros: 0, periodSpendMicros: 0, periodStart: ago(60 * 24 * 7), byAgent: [], budgets: [], ledger: [] };
  return {
    balanceMicros: usd(scenario === "org" ? 412.55 : 81.64),
    periodSpendMicros: usd(scenario === "org" ? 32.26 : 22.36),
    periodStart: ago(60 * 24 * 7),
    byAgent: [
      { agent: { id: "agt_01scout", name: "Scout" }, spendMicros: usd(18.4) },
      ...(scenario === "org" ? [{ agent: { id: "agt_04harbor", name: "Harbor" }, spendMicros: usd(9.9) }] : []),
      { agent: { id: "agt_02ledger", name: "Ledger" }, spendMicros: usd(3.12) },
      { agent: { id: "agt_03relay", name: "Relay" }, spendMicros: usd(0.84) },
    ],
    budgets: [
      { id: "bdg_1", scope: "Scout", limitMicros: usd(25), usedMicros: usd(18.4), period: "month" },
      { id: "bdg_2", scope: "Every agent", limitMicros: usd(100), usedMicros: usd(22.36), period: "month" },
    ],
    ledger: [
      { id: "led_1", at: ago(12), kind: "charge", amountMicros: -usd(0.12), memo: "Scout: web search" },
      { id: "led_2", at: ago(60 * 26), kind: "topup", amountMicros: usd(50), memo: "Card ending 4242" },
      { id: "led_3", at: ago(60 * 30), kind: "refund", amountMicros: usd(0.3), memo: "Relay: payment reversed" },
    ],
  };
}

const MANDATES: Mandate[] = [
  { id: "mdt_01", agent: { id: "agt_01scout", name: "Scout" }, tools: ["scalar.update_deal", "gmail.send_email"], limits: "200 calls, 50 recipients", usedShare: 0.62, expiresAt: ahead(60 * 24 * 12), status: "granted", grantedBy: "Ada Okafor" },
  { id: "mdt_02", agent: { id: "agt_01scout", name: "Scout" }, tools: ["exa.search"], limits: "$5 a day", usedShare: 0.18, expiresAt: ahead(60 * 24 * 3), status: "granted", grantedBy: "Ada Okafor" },
  { id: "mdt_03", agent: { id: "agt_02ledger", name: "Ledger" }, tools: ["operate.archive_tasks", "operate.update_task"], limits: "100 records", usedShare: 0.09, expiresAt: ahead(60 * 24 * 27), status: "granted", grantedBy: "Ada Okafor" },
];

const POLICIES: Policy[] = [
  { id: "pol_1", name: "Sending outside the workspace", reading: "Any agent that sends email or messages to more than 10 people waits for a person.", decision: "hold", updatedAt: ago(60 * 24 * 4) },
  { id: "pol_2", name: "Deleting records", reading: "Deletes that cannot be undone wait for a person; undoable ones run.", decision: "hold", updatedAt: ago(60 * 24 * 11) },
  { id: "pol_3", name: "Reading", reading: "Agents may read anything their mandate names.", decision: "allow", updatedAt: ago(60 * 24 * 30) },
  { id: "pol_4", name: "Payments over $50", reading: "No agent may pay more than $50 at once, with any card.", decision: "deny", updatedAt: ago(60 * 24 * 2) },
];

const MEMBERS: Member[] = [
  { id: ME.id, name: ME.name, email: ME.email, role: "admin", teams: ["Platform"], online: true, lastSeenAt: ago(0), agents: 3 },
  { id: "usr_ben", name: "Ben Ito", email: "ben@example.com", role: "owner", teams: ["Platform", "Ops"], online: true, lastSeenAt: ago(1), agents: 1 },
  { id: "usr_cleo", name: "Cleo Park", email: "cleo@example.com", role: "member", teams: ["Growth"], online: false, lastSeenAt: ago(60 * 3), agents: 1 },
  { id: "usr_dev", name: "Dev Raman", email: "dev@example.com", role: "member", teams: [], online: false, lastSeenAt: ago(60 * 24 * 2), agents: 0 },
];
const TEAMS: Team[] = [
  { id: "tm_platform", name: "Platform", members: 2 },
  { id: "tm_growth", name: "Growth", members: 1 },
  { id: "tm_ops", name: "Ops", members: 1 },
];

const DRIVE: DriveItem[] = [
  { id: "drv_1", urn: "urn:admetos:drive:folder:fld_reports", name: "Reports", kind: "folder", sizeBytes: null, app: "drive", updatedAt: ago(20), by: { kind: "agent", name: "Ledger" } },
  { id: "drv_2", urn: "urn:admetos:drive:file:fl_q4", name: "Q4 investor update.md", kind: "document", sizeBytes: 18_402, app: "operate", updatedAt: ago(60 * 30), by: { kind: "user", name: ME.name } },
  { id: "drv_3", urn: "urn:admetos:drive:file:fl_leads", name: "Trade show leads.csv", kind: "data", sizeBytes: 241_900, app: "scalar", updatedAt: ago(60 * 5), by: { kind: "agent", name: "Scout" } },
  { id: "drv_4", urn: "urn:admetos:drive:file:fl_notes", name: "Weekly planning notes.md", kind: "document", sizeBytes: 6_120, app: "podium", updatedAt: ago(60 * 24 * 7), by: { kind: "agent", name: "Harbor" } },
  { id: "drv_5", urn: "urn:admetos:drive:file:fl_logo", name: "Brand mark.png", kind: "image", sizeBytes: 88_311, app: "drive", updatedAt: ago(60 * 24 * 14), by: { kind: "user", name: ME.name } },
];

const RUNS: AgentRun[] = [
  { id: "run_5", title: "Reply to new leads", startedAt: ago(4), endedAt: null, outcome: "running", app: "scalar", traceId: "4bf92f3577b34da6a3ce929d0e0e4736" },
  { id: "run_4", title: "Send Q4 follow-ups", startedAt: ago(7), endedAt: null, outcome: "held", app: "scalar", traceId: "0af7651916cd43dd8448eb211c80319c" },
  { id: "run_3", title: "Enrich 30 contacts", startedAt: ago(60 * 5), endedAt: ago(60 * 5 - 12), outcome: "succeeded", app: "scalar", traceId: null },
  { id: "run_2", title: "Book demo with Acme", startedAt: ago(60 * 24), endedAt: ago(60 * 24 - 3), outcome: "failed", app: "scalar", traceId: "5c2a9d3e81f04b7a9e1d6c4b3a2f1e0d" },
];

export function fakeClient(scenario: Scenario = "solo", opts: { latencyMs?: number; fail?: boolean } = {}): AdmetosClient {
  let agents = agentsFor(scenario);
  let approvals = approvalsFor(scenario);
  let mandates = scenario === "new" ? [] : MANDATES.map((m) => ({ ...m }));
  const chats = new Map<string, ChatMessage[]>();
  const wait = <T>(value: () => T): Promise<T> =>
    new Promise((resolve, reject) => {
      const run = () => (opts.fail ? reject(new ClientError("unavailable")) : resolve(value()));
      if (opts.latencyMs) setTimeout(run, opts.latencyMs);
      else queueMicrotask(run);
    });
  const viewer = (): Viewer => {
    const workspace = scenario === "org" ? team : personal;
    return { person: ME, workspace, workspaces: scenario === "org" ? [team, personal] : [personal] };
  };
  const work = workFor(scenario);
  const page = <T>(items: T[], cursor?: string, size = 50): Page<T> => {
    const start = cursor ? Number(cursor) : 0;
    const end = start + size;
    return { items: items.slice(start, end), next: end < items.length ? String(end) : null };
  };

  return {
    viewer: () => wait(viewer),
    home: () =>
      wait(() => ({
        waiting: approvals.filter((a) => a.status === "pending"),
        live: agents.filter((a) => a.state === "working"),
        changes: work.slice(0, 6),
        setup: { agents: agents.length > 0, connections: scenario !== "new", budget: scenario !== "new" },
        exceptions:
          scenario === "org"
            ? [
                { id: "ex1", kind: "denied" as const, text: "Relay was denied a $120 payment to a new vendor", at: ago(60 * 26), href: "/governance/audit" },
                { id: "ex2", kind: "connection_failed" as const, text: "Vercel stopped answering; Scout's deploy checks are failing", at: ago(60 * 24 * 2), href: "/connections" },
              ]
            : [],
      })),
    agents: () => wait(() => agents),
    agent: (id) =>
      wait(() => {
        const agent = agents.find((a) => a.id === id);
        if (!agent) throw new ClientError("not_found");
        return {
          agent,
          runs: agent.id === "agt_01scout" ? RUNS : RUNS.slice(2).map((r) => ({ ...r, app: agent.home.app })),
          mandates: mandates.filter((m) => m.agent.id === id),
          connections: connectionsFor(scenario).filter((c) => c.grants.some((g) => g.id === id)),
        };
      }),
    setAgentPaused: (id, paused) =>
      wait(() => {
        agents = agents.map((a) => (a.id === id ? { ...a, state: paused ? "paused" : "idle", doing: paused ? "Paused by you" : a.doing } : a));
        const agent = agents.find((a) => a.id === id);
        if (!agent) throw new ClientError("not_found");
        return agent;
      }),
    approvals: (which) => wait(() => approvals.filter((a) => (which === "waiting" ? a.status === "pending" : a.status !== "pending"))),
    decide: (handle, vote) =>
      wait(() => {
        const found = approvals.find((a) => a.handle === handle);
        if (!found) throw new ClientError("not_found");
        if (found.status !== "pending") return found; // a repeat vote returns the decided state
        const next: Approval = vote === "deny" ? { ...found, status: "denied", votesNeeded: 0 } : found.votesNeeded > 1 ? { ...found, votesNeeded: found.votesNeeded - 1, mayVote: false } : { ...found, status: "approved", votesNeeded: 0 };
        approvals = approvals.map((a) => (a.handle === handle ? next : a));
        return next;
      }),
    work: (filter: WorkFilter, cursor) =>
      wait(() => page(filter === "everything" ? work : filter === "agents" ? work.filter((w) => w.actor.kind === "agent") : work.filter((w) => w.actor.name === ME.name), cursor)),
    connections: () => wait(() => connectionsFor(scenario)),
    cards: () =>
      wait((): Card[] =>
        scenario === "new"
          ? []
          : [
              { id: "card_1", brand: "Visa", last4: "4242", expires: "08/29", grants: [{ agent: { id: "agt_01scout", name: "Scout" }, perPaymentMicros: usd(20), perPeriodMicros: usd(100), usedMicros: usd(36), period: "month" }] },
              { id: "card_2", brand: "Mastercard", last4: "0005", expires: "02/28", grants: [] },
            ],
      ),
    wallet: () => wait(() => walletFor(scenario)),
    mandates: () => wait(() => mandates),
    revokeMandate: (id) =>
      wait(() => {
        mandates = mandates.map((m) => (m.id === id ? { ...m, status: "revoked" } : m));
        const m = mandates.find((x) => x.id === id);
        if (!m) throw new ClientError("not_found");
        return m;
      }),
    policies: () => wait(() => (scenario === "new" ? POLICIES.slice(1, 3) : POLICIES)),
    audit: (cursor) =>
      wait(() =>
        page(
          [
            { seq: 1042, at: ago(6), action: "call.held", actor: { kind: "agent" as const, name: "Scout" }, target: "apr_01jq8x2m4n6p8r0t2v4x6z8b0c", ok: true, traceId: "0af7651916cd43dd8448eb211c80319c" },
            { seq: 1041, at: ago(33), action: "connection.connected", actor: { kind: "user" as const, name: ME.name }, target: "con_01github", ok: true, traceId: null },
            { seq: 1040, at: ago(60 * 26), action: "call.denied", actor: { kind: "agent" as const, name: "Relay" }, target: "pay_118", ok: false, traceId: "5c2a9d3e81f04b7a9e1d6c4b3a2f1e0d" },
            { seq: 1039, at: ago(60 * 27), action: "sign_in", actor: { kind: "user" as const, name: ME.name }, target: null, ok: true, traceId: null },
            { seq: 1038, at: ago(60 * 48), action: "mandate.granted", actor: { kind: "user" as const, name: ME.name }, target: "mdt_02", ok: true, traceId: null },
          ].slice(0, scenario === "new" ? 1 : 5),
          cursor,
        ),
      ),
    members: () => wait(() => (scenario === "org" ? { members: MEMBERS, teams: TEAMS } : { members: [{ ...MEMBERS[0]!, role: "owner" as const, teams: [] }], teams: [] })),
    drive: () => wait(() => (scenario === "new" ? [] : scenario === "solo" ? DRIVE.filter((d) => d.app !== "podium") : DRIVE)),
    chat: (agentId) => wait(() => chats.get(agentId) ?? (agentId === "agt_01scout" && scenario !== "new" ? seedChat() : [])),
    send: (agentId, text) =>
      wait(() => {
        const before = chats.get(agentId) ?? (agentId === "agt_01scout" ? seedChat() : []);
        const n = before.length;
        const next = [...before, { id: `m${n}`, from: "person" as const, text, at: new Date(FAKE_NOW).toISOString() }, { id: `m${n + 1}`, from: "agent" as const, text: "On it. I will post what I find here.", at: new Date(FAKE_NOW).toISOString() }];
        chats.set(agentId, next);
        return next;
      }),
  };
}

function seedChat(): ChatMessage[] {
  return [
    { id: "m0", from: "person", text: "Which leads from the trade show have not replied?", at: ago(20) },
    { id: "m1", from: "agent", text: "Twelve have not replied in five days. Nine opened the first email. I drafted a short follow-up for all twelve and need your approval to send.", at: ago(19), ui: { type: "genui", v: 1, program: 'root = Card([a])\na = Approval("apr_01jq8x2m4n6p8r0t2v4x6z8b0c")' } },
  ];
}
