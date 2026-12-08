// The fake adapter: deterministic fixtures in the platform's own shapes, for tests, previews and the
// surfaces whose backend has not landed (SURFACES in port.ts). Times are relative to a fixed clock so
// tests and screenshots never drift. It keeps state in memory, so a vote, a pause or a revoke changes
// what the next read returns, the way the real service would.
import { type AdmetosClient, ClientError, type Page, type WorkFilter } from "./port";
import type { Agent, AgentRun, Home, LiveWork, Approval, Card, ChatMessage, Connection, DriveItem, Mandate, Member, Policy, Team, Viewer, Wallet, WorkItem } from "./types";

export type Scenario = "new" | "solo" | "org";

/** Every fixture time is minutes before this instant. */
export const FAKE_NOW = Date.parse("2026-12-08T15:00:00Z");
const ago = (minutes: number) => new Date(FAKE_NOW - minutes * 60_000).toISOString();
const ahead = (minutes: number) => new Date(FAKE_NOW + minutes * 60_000).toISOString();
const usd = (dollars: number) => Math.round(dollars * 1_000_000);

const ME = { id: "usr_ada", name: "Ada Okafor", email: "ada@example.com" };

const personal = { id: "org_p_ada", slug: "p-8k2m4q7xw1za", name: "Ada's workspace", personal: true, role: "owner" as const };
const team = { id: "org_northwind", slug: "northwind", name: "Northwind", personal: false, role: "admin" as const };

type Row = [id: string, name: string, home: [Agent["home"]["kind"], string, string], mode: Agent["mode"], state: Agent["state"], doing: string | null, focus: string | null, lastMin: number | null, owner: "ada" | "ben" | "cleo" | "dev", spend: number, budget: number | null, calls: number, asked: number, card: [number, number, number, (number | null)[]] | null, mandates: number];

const PEOPLE = { ada: { id: ME.id, name: ME.name }, ben: { id: "usr_ben", name: "Ben Ito" }, cleo: { id: "usr_cleo", name: "Cleo Park" }, dev: { id: "usr_dev", name: "Dev Raman" } };

/** The roster: every state, every home, long names, a budget overrun, so screens are drawn against real shapes. */
const ROSTER: Row[] = [
  ["agt_01scout", "Scout", ["govern", "govern", "Govern"], "always_on", "working", "Drafting replies to 12 new leads in Scalar", "urn:admetos:scalar:deal:dl_4821", 0, "ada", 18.4, 25, 214, 9, [41, 4, 1, [0.78, 0.81, 0.86, 0.89, 0.9, 0.93]], 2],
  ["agt_06atlas", "Atlas", ["product", "symbolic", "Symbolic"], "always_on", "working", "Reviewing pull request 412 in northwind/web", "urn:admetos:symbolic:run:rn_412", 0, "ada", 41.2, 60, 388, 6, [52, 3, 0, [0.88, 0.9, 0.9, 0.93, 0.95, 0.94]], 3],
  ["agt_02ledger", "Ledger", ["product", "operate", "Operate"], "always_on", "idle", "Closed 6 overdue invoices", null, 38, "ada", 3.12, 10, 48, 2, [18, 1, 0, [null, 0.9, 0.92, 0.95, 0.95, 0.96]], 1],
  ["agt_07tide", "Tide", ["product", "pipes", "Pipes"], "on_demand", "working", "Running the nightly data sync loop, step 7 of 12", "urn:admetos:pipes:run:rn_9003", 1, "ada", 12.75, null, 96, 1, [30, 2, 0, [0.9, 0.92, 0.93, 0.93, 0.94, 0.94]], 1],
  ["agt_03relay", "Relay", ["federated", "openai", "OpenAI"], "on_demand", "paused", "Paused after a denied payment", null, 60 * 26, "ada", 0.84, null, 0, 3, [3, 2, 0, [null, null, 0.5, 0.6, 0.6, 0.6]], 0],
  ["agt_04harbor", "Harbor", ["product", "podium", "Podium"], "always_on", "working", "Taking notes in the weekly planning call", "urn:admetos:podium:call:cl_77", 0, "ben", 9.9, 20, 77, 1, [22, 0, 0, [0.9, 0.95, 1, 1, 1, 1]], 1],
  ["agt_08triage", "Inbox triage for support@northwind.dev", ["product", "operate", "Operate"], "always_on", "working", "Sorting 31 new support emails into tasks", "urn:admetos:operate:project:pj_support", 0, "cleo", 6.4, 15, 152, 4, [64, 6, 2, [0.84, 0.86, 0.85, 0.88, 0.9, 0.89]], 2],
  ["agt_09close", "Quarterly revenue reconciliation and close assistant", ["federated", "anthropic", "Anthropic"], "on_demand", "idle", "Matched 1,204 of 1,240 Stripe payouts to invoices", null, 60 * 3, "ben", 22.9, 20, 0, 7, [11, 3, 1, [null, 0.7, 0.72, 0.75, 0.74, 0.73]], 1],
  ["agt_10mercer", "Mercer", ["product", "stored", "stored"], "always_on", "working", "Indexing 214 new memories from Podium calls", "urn:admetos:stored:memory:mm_88", 0, "dev", 2.1, 5, 610, 0, [9, 0, 0, [null, null, 1, 1, 1, 1]], 1],
  ["agt_12juniper", "Juniper", ["product", "tellme", "TellMe"], "on_demand", "working", "Summarising 38 survey responses", "urn:admetos:tellme:survey:sv_31", 2, "cleo", 1.8, null, 41, 0, null, 0],
  ["agt_11beacon", "Beacon", ["product", "everest", "Everest"], "on_demand", "idle", "Published the December release notes", null, 60 * 9, "dev", 0.6, null, 12, 1, [6, 1, 0, [null, null, null, 0.8, 0.85, 0.86]], 1],
  ["agt_13sable", "Sable", ["govern", "govern", "Govern"], "always_on", "paused", "Paused by Ben Ito while the vendor list is reviewed", null, 60 * 50, "ben", 4.4, 10, 0, 2, [14, 2, 0, [0.8, 0.82, 0.86, 0.85, 0.87, 0.87]], 1],
  ["agt_05quill", "Quill", ["product", "marketer", "Marketer"], "on_demand", "offline", null, null, 60 * 24 * 6, "cleo", 0, null, 0, 0, null, 0],
  ["agt_14wren", "Wren", ["product", "scalar", "Scalar"], "on_demand", "offline", "Last enriched 30 contacts", null, 60 * 24 * 11, "dev", 0, 5, 0, 0, [4, 1, 0, [null, null, null, null, 0.8, 0.8]], 0],
];
const SOLO = new Set(["agt_01scout", "agt_06atlas", "agt_02ledger", "agt_07tide", "agt_03relay"]);

function agentsFor(scenario: Scenario): Agent[] {
  if (scenario === "new") return [];
  return ROSTER.filter((r) => scenario === "org" || SOLO.has(r[0])).map(([id, name, [kind, app, label], mode, state, doing, focus, lastMin, owner, spend, budget, calls, asked, card, mandates]) => ({
    id,
    name,
    home: { kind, app, label },
    mode,
    state,
    doing,
    focus: focus as Agent["focus"],
    lastActiveAt: lastMin === null ? null : ago(lastMin),
    owner: PEOPLE[owner],
    spendMicros: usd(spend),
    budgetMicros: budget === null ? null : usd(budget),
    callsToday: calls,
    asked30d: asked,
    scorecard: card ? { met: card[0], missed: card[1], refuted: card[2], trend: card[3] } : null,
    mandates,
  }));
}

type WorkRow = [agent: string, app: string, kind: string, id: string, title: string, state: LiveWork["state"], startedMin: number, updatedMin: number, steps: [number, number] | null, spend: number];

/** Work across products, newest first: every state, long titles, records in every product. */
const WORK: WorkRow[] = [
  ["agt_01scout", "scalar", "deal", "dl_4821", "Draft replies to 12 new leads from the Q4 trade show", "running", 4, 0, [5, 12], 0.42],
  ["agt_06atlas", "symbolic", "run", "rn_412", "Review pull request 412: move checkout to the new payments API", "running", 9, 1, [3, 5], 1.86],
  ["agt_07tide", "pipes", "run", "rn_9003", "Nightly data sync loop", "running", 22, 1, [7, 12], 0.95],
  ["agt_01scout", "scalar", "campaign", "cp_q4", "Send 40 follow-up emails to the Q4 trade show list", "waiting", 7, 6, [2, 3], 0.12],
  ["agt_06atlas", "symbolic", "deploy", "dp_207", "Deploy web to production after checks pass", "waiting", 31, 18, [4, 5], 0.3],
  ["agt_02ledger", "operate", "task", "tk_9931", "Archive 6 invoices marked paid in the Finance project", "waiting", 44, 41, [1, 2], 0.04],
  ["agt_04harbor", "podium", "call", "cl_77", "Take notes in the weekly planning call", "running", 14, 0, null, 0.61],
  ["agt_08triage", "operate", "project", "pj_support", "Sort new support email into tasks for the Ops team", "running", 16, 0, [31, 44], 0.38],
  ["agt_10mercer", "stored", "memory", "mm_88", "Index 214 new memories from this week's Podium calls", "running", 26, 2, [140, 214], 0.21],
  ["agt_12juniper", "tellme", "survey", "sv_31", "Summarise 38 responses to the onboarding survey", "running", 3, 2, [12, 38], 0.09],
  ["agt_09close", "billing", "reconciliation", "rc_q4", "Reconcile November Stripe payouts against open invoices", "waiting", 60 * 3, 60 * 3 - 20, [3, 4], 4.8],
  ["agt_02ledger", "operate", "task", "tk_9912", "Reconcile November card spend", "succeeded", 60 + 38, 38, [4, 4], 0.22],
  ["agt_01scout", "scalar", "contact", "ct_118", "Enrich 30 contacts from the partner list", "succeeded", 60 * 5, 60 * 5 - 12, [30, 30], 0.66],
  ["agt_11beacon", "everest", "post", "ps_12", "Publish the December release notes", "succeeded", 60 * 9 + 30, 60 * 9, [3, 3], 0.18],
  ["agt_06atlas", "symbolic", "run", "rn_409", "Review pull request 409: rename the billing tables", "succeeded", 60 * 11, 60 * 10, [5, 5], 1.12],
  ["agt_03relay", "billing", "payment", "pay_118", "Pay $120 to a new hosting vendor", "failed", 60 * 26, 60 * 26, [1, 2], 0],
  ["agt_07tide", "pipes", "run", "rn_8990", "Nightly data sync loop", "succeeded", 60 * 24, 60 * 24 - 40, [12, 12], 0.93],
  ["agt_04harbor", "podium", "call", "cl_74", "Take notes in the customer call with Acme", "succeeded", 60 * 27, 60 * 26, null, 0.74],
  ["agt_01scout", "scalar", "deal", "dl_4790", "Book a demo with the Globex buying team", "failed", 60 * 24, 60 * 24 - 3, [2, 3], 0.08],
  ["agt_08triage", "operate", "project", "pj_support", "Sort weekend support email into tasks", "succeeded", 60 * 30, 60 * 29, [57, 57], 0.52],
  ["agt_09close", "billing", "reconciliation", "rc_oct", "Reconcile October Stripe payouts against open invoices", "succeeded", 60 * 24 * 3, 60 * 24 * 3 - 90, [4, 4], 6.1],
  ["agt_13sable", "govern", "review", "rv_vendors", "Review the vendor list for duplicate payees", "canceled", 60 * 50, 60 * 50, [1, 6], 0.4],
  ["agt_10mercer", "stored", "memory", "mm_80", "Index notes from last week's calls", "succeeded", 60 * 24 * 4, 60 * 24 * 4 - 30, [96, 96], 0.12],
  ["agt_06atlas", "symbolic", "deploy", "dp_201", "Deploy web to production", "succeeded", 60 * 24 * 2, 60 * 24 * 2 - 9, [5, 5], 0.3],
  ["agt_14wren", "scalar", "contact", "ct_090", "Enrich 30 contacts from the webinar list", "succeeded", 60 * 24 * 11, 60 * 24 * 11 - 20, [30, 30], 0.44],
  ["agt_02ledger", "operate", "task", "tk_9850", "Chase 4 invoices more than 30 days overdue", "succeeded", 60 * 24 * 5, 60 * 24 * 5 - 15, [4, 4], 0.1],
  ["agt_12juniper", "tellme", "survey", "sv_29", "Summarise responses to the pricing survey", "succeeded", 60 * 24 * 6, 60 * 24 * 6 - 8, [21, 21], 0.07],
  ["agt_01scout", "scalar", "campaign", "cp_nov", "Send the November newsletter to 1,980 contacts", "succeeded", 60 * 24 * 6, 60 * 24 * 6 - 50, [3, 3], 2.4],
  ["agt_07tide", "pipes", "run", "rn_8971", "Nightly data sync loop", "failed", 60 * 24 * 2, 60 * 24 * 2 - 7, [3, 12], 0.21],
  ["agt_05quill", "marketer", "ad", "ad_55", "Draft 3 ad variants for the January sale", "canceled", 60 * 24 * 6, 60 * 24 * 6, [0, 3], 0],
  ["agt_04harbor", "podium", "call", "cl_70", "Take notes in the board prep call", "succeeded", 60 * 24 * 7, 60 * 24 * 7 - 60, null, 1.02],
  ["agt_08triage", "operate", "project", "pj_support", "Sort Friday support email into tasks", "succeeded", 60 * 24 * 3, 60 * 24 * 3 - 30, [38, 38], 0.33],
  ["agt_11beacon", "everest", "post", "ps_11", "Draft the November release notes", "succeeded", 60 * 24 * 8, 60 * 24 * 8 - 40, [3, 3], 0.2],
  ["agt_06atlas", "symbolic", "run", "rn_401", "Review pull request 401: add rate limits to the public API", "failed", 60 * 24 * 4, 60 * 24 * 4 - 12, [2, 5], 0.9],
  ["agt_10mercer", "stored", "memory", "mm_77", "Merge duplicate memories about Acme", "queued", 1, 1, [0, 18], 0],
  ["agt_01scout", "scalar", "deal", "dl_4766", "Update 18 deals with the new pricing", "succeeded", 60 * 24 * 9, 60 * 24 * 9 - 25, [18, 18], 0.36],
  ["agt_02ledger", "operate", "task", "tk_9811", "File the October expense report", "succeeded", 60 * 24 * 10, 60 * 24 * 10 - 18, [6, 6], 0.15],
];

function workTableFor(scenario: Scenario): LiveWork[] {
  if (scenario === "new") return [];
  const mine = new Set(agentsFor(scenario).map((a) => a.id));
  const names = new Map(ROSTER.map((r) => [r[0], r[1]]));
  return WORK.filter((w) => mine.has(w[0])).map(([agent, app, kind, id, title, state, startedMin, updatedMin, steps, spend]) => ({
    urn: `urn:admetos:${app}:${kind}:${id}` as LiveWork["urn"],
    app,
    kind,
    title,
    state,
    agent: { id: agent, name: names.get(agent)! },
    startedAt: ago(startedMin),
    updatedAt: ago(updatedMin),
    steps: steps ? { done: steps[0], total: steps[1] } : null,
    spendMicros: usd(spend),
  }));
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
  list.splice(1, 0, {
    handle: "apr_01jq8x2m4n6p8r0t2v4x6z8b0f",
    status: "pending",
    agent: { id: "agt_06atlas", name: "Atlas" },
    app: "symbolic",
    tool: "vercel.promote_deployment",
    summary: "Deploy northwind/web to production after all 214 checks passed",
    effect: "external",
    reach: 1,
    costMicros: null,
    undoable: true,
    requestedAt: ago(18),
    expiresAt: ahead(42),
    votesNeeded: 1,
    mayVote: true,
  });
  if (scenario === "org")
    list.push(
      {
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
      },
      {
        handle: "apr_01jq8x2m4n6p8r0t2v4x6z8b0g",
        status: "pending",
        agent: { id: "agt_09close", name: "Quarterly revenue reconciliation and close assistant" },
        app: "billing",
        tool: "cards.pay_invoice",
        summary: "Pay invoice INV-20931 from Acme Supplies with the operations card",
        effect: "external",
        reach: 1,
        costMicros: usd(1240),
        undoable: false,
        requestedAt: ago(60 * 3 - 20),
        expiresAt: ahead(60 * 5),
        votesNeeded: 2,
        mayVote: true,
      },
    );
  return list;
}

function workFor(scenario: Scenario): WorkItem[] {
  if (scenario === "new") return [];
  const rows: [number, string, string, string | null, string | null, "user" | "agent" | "system", string | null][] = [
    [1, "symbolic", "run.started", "urn:admetos:symbolic:run:rn_412", "Review pull request 412", "agent", "Atlas"],
    [2, "scalar", "deal.updated", "urn:admetos:scalar:deal:dl_4821", "Acme renewal", "agent", "Scout"],
    [3, "govern", "call_approval.requested", "urn:admetos:govern:call_approval:apr_01jq8x2m4n6p8r0t2v4x6z8b0e", "Merge pull request 412", "agent", "Harbor"],
    [6, "pipes", "run.step_completed", "urn:admetos:pipes:run:rn_9003", "Nightly data sync loop", "agent", "Tide"],
    [9, "operate", "task.completed", "urn:admetos:operate:task:tk_9912", "Reconcile November card spend", "agent", "Ledger"],
    [14, "podium", "call.started", "urn:admetos:podium:call:cl_77", "Weekly planning", "user", "Ben Ito"],
    [33, "connections", "connection.connected", "urn:admetos:connections:connection:con_github", "GitHub", "user", "Ada Okafor"],
    [58, "operate", "task.created", "urn:admetos:operate:task:tk_9920", "Draft the January budget", "user", "Ada Okafor"],
    [95, "govern", "call_approval.decided", "urn:admetos:govern:call_approval:apr_01jq8x2m4n6p8r0t2v4x6z8b0a", "Pay the hosting invoice", "user", "Ada Okafor"],
    [60 * 5, "scalar", "contact.created", "urn:admetos:scalar:contact:ct_118", "Mira Holt", "agent", "Scout"],
    [60 * 26, "billing", "wallet.topped_up", null, null, "system", null],
    [60 * 30, "operate", "task.completed", "urn:admetos:operate:task:tk_9874", "Send the Q4 investor update", "user", "Ada Okafor"],
  ];
  const orgOnly = new Set(["Harbor", "Ben Ito"]);
  return rows.filter((r) => scenario === "org" || !orgOnly.has(r[6] ?? "")).map(([m, app, type, subject, title, kind, name], i) => ({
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
  const workTable = workTableFor(scenario);
  const page = <T>(items: T[], cursor?: string, size = 50): Page<T> => {
    const start = cursor ? Number(cursor) : 0;
    const end = start + size;
    return { items: items.slice(start, end), next: end < items.length ? String(end) : null };
  };

  return {
    viewer: () => wait(viewer),
    home: () =>
      wait((): Home => {
        const spent = agents.reduce((n, a) => n + a.spendMicros, 0);
        const graded = agents.map((a) => a.scorecard).filter((c): c is NonNullable<typeof c> => c !== null);
        const weeks = graded[0]?.trend.length ?? 0;
        return {
          waiting: approvals.filter((a) => a.status === "pending"),
          agents,
          work: workTable,
          changes: work.slice(0, 8),
          spend: {
            periodStart: ago(60 * 24 * 7),
            periodSpendMicros: spent,
            lastPeriodSpendMicros: scenario === "new" ? 0 : Math.round(spent * 0.84),
            budgetMicros: scenario === "new" ? null : usd(scenario === "org" ? 300 : 120),
            balanceMicros: walletFor(scenario).balanceMicros,
          },
          claims: {
            met: graded.reduce((n, c) => n + c.met, 0),
            missed: graded.reduce((n, c) => n + c.missed, 0),
            refuted: graded.reduce((n, c) => n + c.refuted, 0),
            trend: Array.from({ length: weeks }, (_, i) => {
              const xs = graded.map((c) => c.trend[i]).filter((x): x is number => x !== null && x !== undefined);
              return xs.length ? xs.reduce((n, x) => n + x, 0) / xs.length : null;
            }),
          },
          setup: { agents: agents.length > 0, connections: scenario !== "new", budget: scenario !== "new" },
          exceptions:
            scenario === "org"
              ? [
                  { id: "ex1", kind: "denied", text: "Relay was denied a $120 payment to a new vendor", at: ago(60 * 26), href: "/governance/audit" },
                  { id: "ex3", kind: "over_budget", text: "The close assistant passed its $20 budget for December", at: ago(60 * 3), href: "/agents/agt_09close" },
                  { id: "ex2", kind: "connection_failed", text: "Vercel stopped answering, so Atlas cannot check deploys", at: ago(60 * 24 * 2), href: "/connections" },
                ]
              : [],
        };
      }),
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
    records: () => wait(() => workTableFor(scenario)),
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
