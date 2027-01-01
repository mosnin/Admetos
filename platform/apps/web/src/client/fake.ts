// The fake adapter: deterministic fixtures in the platform's own shapes, for tests, previews and the
// surfaces whose backend has not landed (SURFACES in port.ts). Times are relative to a fixed clock so
// tests and screenshots never drift. It keeps state in memory, so a vote, a pause or a revoke changes
// what the next read returns, the way the real service would.
import { type AdmetosClient, type DriveAt, type BulkInput, type ContentOptions, type ReadOptions, type PreferenceAction, ClientError, type Page, type WorkFilter } from "./port";
import { parseSearch } from "../lib/files-search";
import { format, sortItems } from "../pages/files/formats";
import { setupLedger } from "../lib/onboarding/ledger";
import type { Agent, AgentRun, AuditEntry, Home, LiveWork, Approval, Card, ChatMessage, Connection, DriveCopyPlan, DriveItem, DrivePlace, DriveShareView, DriveSpaceChoice, Mandate, Member, Policy, SetupLedgerEntry, SetupState, SlackChannelsPage, Team, Viewer, Wallet, WorkItem } from "./types";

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
  type D = [handle: string, status: Approval["status"], agent: string, app: string, tool: string, summary: string, effect: Approval["effect"], reach: number | null, cost: number | null, undoable: boolean, askedMin: number];
  const decided: D[] = [
    ["apr_01jq8w9a0", "executed", "agt_06atlas", "symbolic", "vercel.promote_deployment", "Deploy northwind/web to production after all 209 checks passed", "external", 1, null, true, 60 * 24 * 2],
    ["apr_01jq8w9a1", "denied", "agt_03relay", "billing", "cards.pay_invoice", "Pay $120 to a new hosting vendor with the operations card", "external", 1, 120, false, 60 * 26],
    ["apr_01jq8w9a2", "expired", "agt_01scout", "scalar", "gmail.send_email", "Send the November newsletter to 1,980 contacts on the main list", "external", 1980, 2.4, false, 60 * 24 * 6],
    ["apr_01jq8w9a3", "executed", "agt_02ledger", "operate", "archive_tasks", "Archive 12 tasks closed more than 90 days ago", "write", 12, null, true, 60 * 24 * 3],
    ["apr_01jq8w9a4", "failed", "agt_07tide", "pipes", "drop_tables", "Drop the staging tables before the nightly data sync", "destructive", 4, null, false, 60 * 24 * 2 + 30],
    ["apr_01jq8w9a5", "approved", "agt_01scout", "scalar", "update_deals", "Move 18 deals to the new pricing", "write", 18, null, true, 60 * 24 * 9],
    ["apr_01jq8w9a6", "executed", "agt_06atlas", "symbolic", "github.merge_pull_request", "Merge pull request 409 into main in northwind/web", "destructive", 1, null, false, 60 * 11],
  ];
  if (scenario === "org")
    decided.push(
      ["apr_01jq8w9a7", "refused", "agt_13sable", "govern", "vendors.add_payees", "Add 3 new payees to the vendor list", "external", 3, null, true, 60 * 50],
      ["apr_01jq8w9a8", "executed", "agt_09close", "billing", "stripe.refund_charge", "Refund $48.00 to a customer charged twice for the November invoice", "external", 1, 48, false, 60 * 24 * 4],
      ["apr_01jq8w9a9", "denied", "agt_08triage", "operate", "gmail.send_email", "Reply to 31 support emails with the holiday hours template", "external", 31, null, false, 60 * 24],
      ["apr_01jq8w9b0", "executed", "agt_04harbor", "podium", "slack.post_message", "Post the planning call notes to #product in Slack", "external", 1, null, true, 60 * 24 * 7],
    );
  const names = new Map(ROSTER.map((r) => [r[0], r[1]]));
  const mine = new Set(agentsFor(scenario).map((a) => a.id));
  for (const [handle, status, agent, app, tool, summary, effect, reach, cost, undoable, askedMin] of decided) {
    if (!mine.has(agent)) continue;
    list.push({ handle, status, agent: { id: agent, name: names.get(agent)! }, app, tool, summary, effect, reach, costMicros: cost === null ? null : usd(cost), undoable, requestedAt: ago(askedMin), expiresAt: ago(askedMin - 60 * 24), votesNeeded: 0, mayVote: false });
  }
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
  list[0]!.grants.push({ kind: "agent", id: "agt_06atlas", name: "Atlas" });
  list.push(
    { id: "con_05linear", provider: "composio", toolkit: "linear", label: "Linear", account: null, owner: "me", status: "pending", grants: [], connectedAt: ago(9) },
    { id: "con_06notion", provider: "composio", toolkit: "notion", label: "Notion", account: "Ada's notes", owner: "me", status: "revoked", grants: [{ kind: "agent", id: "agt_02ledger", name: "Ledger" }], connectedAt: ago(60 * 24 * 40) },
  );
  if (scenario === "org")
    list.push(
      { id: "con_04cf", provider: "cloudflare", toolkit: "cloudflare", label: "Cloudflare", account: "northwind.dev", owner: "workspace", status: "active", grants: [{ kind: "members", id: "members", name: "Everyone in Northwind" }], connectedAt: ago(60 * 24 * 20) },
      {
        id: "con_07slack",
        provider: "composio",
        toolkit: "slack",
        label: "Slack",
        account: "northwind-engineering-and-operations.slack.com",
        owner: "workspace",
        status: "active",
        grants: [
          { kind: "agent", id: "agt_04harbor", name: "Harbor" },
          { kind: "agent", id: "agt_08triage", name: "Inbox triage for support@northwind.dev" },
          { kind: "agent", id: "agt_11beacon", name: "Beacon" },
          { kind: "person", id: "usr_cleo", name: "Cleo Park" },
          { kind: "app", id: "podium", name: "Podium" },
        ],
        connectedAt: ago(60 * 24 * 61),
      },
      { id: "con_08stripe", provider: "composio", toolkit: "stripe", label: "Stripe", account: "acct_1NorthwindLiveMode", owner: "workspace", status: "active", grants: [{ kind: "agent", id: "agt_09close", name: "Quarterly revenue reconciliation and close assistant" }], connectedAt: ago(60 * 24 * 14) },
      { id: "con_09gmail", provider: "composio", toolkit: "gmail", label: "Gmail", account: "support@northwind.dev", owner: "workspace", status: "active", grants: [{ kind: "agent", id: "agt_08triage", name: "Inbox triage for support@northwind.dev" }], connectedAt: ago(60 * 24 * 30) },
      { id: "con_10slack", provider: "composio", toolkit: "slack", label: "Slack", account: "ada@northwind.dev", owner: "me", status: "active", grants: [{ kind: "app", id: "stored", name: "Stored" }], connectedAt: ago(60 * 24 * 5) },
    );
  return list;
}

/** The channels the viewer can read in Slack, for the channel choice (ADR 0069). Ids are Slack's shape. */
const SLACK_CHANNELS: SlackChannelsPage["channels"] = [
  ["C0PRODUCT", "product", false],
  ["C0ROADMAP", "roadmap", false],
  ["C0DESIGNS", "design-reviews", false],
  ["G0LEADERS", "leadership", true],
  ["C0INCIDNT", "incidents", false],
  ["C0RELEASE", "releases-and-deploys-for-the-northwind-web-and-mobile-apps", false],
  ["C0SUPPORT", "support-escalations", false],
  ["G0HIRING1", "hiring-panel", true],
].map(([id, name, priv]) => ({ id: id as string, name: name as string, private: priv as boolean, selected: false }));

function walletFor(scenario: Scenario): Wallet {
  if (scenario === "new") return { balanceMicros: 0, periodSpendMicros: 0, periodStart: ago(60 * 24 * 7), byAgent: [], budgets: [], ledger: [] };
  const agents = agentsFor(scenario);
  const byAgent = agents.filter((a) => a.spendMicros > 0).map((a) => ({ agent: { id: a.id, name: a.name }, spendMicros: a.spendMicros }));
  const spent = byAgent.reduce((n, a) => n + a.spendMicros, 0);
  const budgets: Wallet["budgets"] = [
    { id: "bdg_all", scope: "Every agent", limitMicros: usd(scenario === "org" ? 250 : 100), usedMicros: spent, period: "month" },
    ...agents.filter((a) => a.budgetMicros !== null).map((a) => ({ id: `bdg_${a.id}`, scope: a.name, limitMicros: a.budgetMicros!, usedMicros: a.spendMicros, period: "month" as const })),
    { id: "bdg_day", scope: "Web search, every agent", limitMicros: usd(5), usedMicros: usd(4.2), period: "day" },
  ];
  if (scenario === "org") budgets.push({ id: "bdg_pilot", scope: "The Q4 outreach pilot", limitMicros: usd(500), usedMicros: usd(512.4), period: "total" });
  const memos: [agent: string, what: string, dollars: number][] = [
    ["Scout", "web search", 0.12],
    ["Atlas", "model calls reviewing pull request 412", 1.86],
    ["Tide", "nightly data sync, 12 steps", 0.95],
    ["Ledger", "invoice lookups", 0.22],
    ["Scout", "sending 30 enrichment requests", 0.66],
    ["Harbor", "transcribing the weekly planning call", 0.61],
    ["Inbox triage for support@northwind.dev", "sorting 44 support emails", 0.38],
    ["Quarterly revenue reconciliation and close assistant", "matching 1,240 Stripe payouts", 4.8],
    ["Mercer", "indexing 214 memories", 0.21],
  ];
  const names = new Set(agents.map((a) => a.name));
  const ledger: Wallet["ledger"] = [];
  let n = 0;
  for (let day = 0; day < 9; day++)
    for (const [agent, what, d] of memos) {
      if (!names.has(agent)) continue;
      ledger.push({ id: `led_${++n}`, at: ago(day * 60 * 24 + n * 7), kind: "charge", amountMicros: -usd(d), memo: `${agent}: ${what}` });
    }
  ledger.push(
    { id: "led_t1", at: ago(60 * 26), kind: "topup", amountMicros: usd(scenario === "org" ? 250 : 50), memo: "Added from the card ending 4242" },
    { id: "led_r1", at: ago(60 * 30), kind: "refund", amountMicros: usd(0.3), memo: "Relay: payment reversed by the vendor" },
    { id: "led_t2", at: ago(60 * 24 * 6), kind: "topup", amountMicros: usd(100), memo: "Added from the card ending 0005" },
    { id: "led_r2", at: ago(60 * 24 * 4), kind: "refund", amountMicros: usd(1.12), memo: "Atlas: model call failed and was not billed" },
  );
  ledger.sort((x, y) => Date.parse(y.at) - Date.parse(x.at));
  return {
    balanceMicros: usd(scenario === "org" ? 412.55 : 81.64),
    periodSpendMicros: spent,
    periodStart: ago(60 * 24 * 7 + 60 * 15),
    byAgent,
    budgets,
    ledger,
  };
}

const MANDATES: Mandate[] = [
  { id: "mdt_01", agent: { id: "agt_01scout", name: "Scout" }, tools: ["scalar.update_deal", "gmail.send_email"], limits: "200 calls, 50 recipients", usedShare: 0.62, expiresAt: ahead(60 * 24 * 12), status: "granted", grantedBy: "Ada Okafor" },
  { id: "mdt_02", agent: { id: "agt_01scout", name: "Scout" }, tools: ["exa.search"], limits: "$5 a day", usedShare: 0.18, expiresAt: ahead(60 * 24 * 3), status: "granted", grantedBy: "Ada Okafor" },
  { id: "mdt_03", agent: { id: "agt_02ledger", name: "Ledger" }, tools: ["operate.archive_tasks", "operate.update_task"], limits: "100 records", usedShare: 0.09, expiresAt: ahead(60 * 24 * 27), status: "granted", grantedBy: "Ada Okafor" },
  { id: "mdt_04", agent: { id: "agt_06atlas", name: "Atlas" }, tools: ["github.create_review_comment", "github.request_changes", "vercel.list_deployments", "vercel.get_deployment_logs"], limits: "500 calls a day", usedShare: 0.97, expiresAt: ahead(60 * 20), status: "granted", grantedBy: "Ada Okafor" },
  { id: "mdt_05", agent: { id: "agt_07tide", name: "Tide" }, tools: ["pipes.run_loop"], limits: "12 runs a day", usedShare: 0.5, expiresAt: ahead(60 * 24 * 60), status: "granted", grantedBy: "Ada Okafor" },
  { id: "mdt_06", agent: { id: "agt_03relay", name: "Relay" }, tools: ["cards.pay_invoice"], limits: "$50 a payment, $200 a month", usedShare: 0.6, expiresAt: ahead(60 * 24 * 9), status: "revoked", grantedBy: "Ada Okafor" },
  { id: "mdt_07", agent: { id: "agt_08triage", name: "Inbox triage for support@northwind.dev" }, tools: ["operate.create_task", "operate.update_task", "gmail.label_email"], limits: "1,000 records a day", usedShare: 0.31, expiresAt: ahead(60 * 24 * 21), status: "granted", grantedBy: "Cleo Park" },
  { id: "mdt_08", agent: { id: "agt_04harbor", name: "Harbor" }, tools: ["slack.post_message"], limits: "20 posts a day, #product only", usedShare: 0.1, expiresAt: ahead(60 * 24 * 30), status: "granted", grantedBy: "Ben Ito" },
];

const POLICIES: Policy[] = [
  { id: "pol_1", name: "Sending outside the workspace", reading: "Any agent that sends email or messages to more than 10 people waits for a person.", decision: "hold", updatedAt: ago(60 * 24 * 4) },
  { id: "pol_2", name: "Deleting records", reading: "Deletes that cannot be undone wait for a person; undoable ones run.", decision: "hold", updatedAt: ago(60 * 24 * 11) },
  { id: "pol_3", name: "Reading", reading: "Agents may read anything their mandate names.", decision: "allow", updatedAt: ago(60 * 24 * 30) },
  { id: "pol_4", name: "Payments over $50", reading: "No agent may pay more than $50 at once, with any card.", decision: "deny", updatedAt: ago(60 * 24 * 2) },
  { id: "pol_5", name: "Production deploys", reading: "Promoting a deployment to production waits for one person, and for two outside working hours.", decision: "hold", updatedAt: ago(60 * 24 * 6) },
  { id: "pol_6", name: "Merging into main", reading: "Merging a pull request into a protected branch waits for two people from the Platform team.", decision: "hold", updatedAt: ago(60 * 24 * 6) },
  { id: "pol_7", name: "Searching the web", reading: "Agents may search the web and read public pages within their daily budget.", decision: "allow", updatedAt: ago(60 * 24 * 40) },
  { id: "pol_8", name: "Changing who has access", reading: "No agent may add people, change roles, or grant itself or another agent a connection.", decision: "deny", updatedAt: ago(60 * 24 * 90) },
];

const MEMBERS: Member[] = [
  { id: ME.id, name: ME.name, email: ME.email, role: "admin", teams: ["tm_platform"], online: true, lastSeenAt: ago(0) },
  { id: "usr_ben", name: "Ben Ito", email: "ben@example.com", role: "owner", teams: ["tm_platform", "tm_ops"], online: true, lastSeenAt: ago(1) },
  { id: "usr_cleo", name: "Cleo Park", email: "cleo@example.com", role: "member", teams: ["tm_growth"], online: false, lastSeenAt: ago(60 * 3) },
  { id: "usr_dev", name: "Dev Raman", email: "dev@example.com", role: "member", teams: [], online: false, lastSeenAt: ago(60 * 24 * 2) },
  { id: "usr_eli", name: "Eliana Montgomery-Vasquez de la Fuente", email: "eliana.montgomery-vasquez.delafuente@customer-success.example.com", role: "member", teams: ["tm_cs", "tm_growth", "tm_ops", "tm_platform"], online: true, lastSeenAt: ago(0) },
  { id: "usr_fay", name: "Fay Okafor", email: "fay@example.com", role: "admin", teams: ["tm_ops"], online: false, lastSeenAt: ago(25) },
  { id: "usr_gus", name: "Gus", email: "g@example.com", role: "member", teams: ["tm_growth"], online: false, lastSeenAt: ago(60 * 24 * 41) },
  { id: "usr_hana", name: "Hana Sato", email: "hana@example.com", role: "member", teams: ["tm_cs"], online: false, lastSeenAt: null, invited: true },
  { id: "usr_ivo", name: "ivo.petrov@partner-agency.example.org", email: "ivo.petrov@partner-agency.example.org", role: "member", teams: [], online: false, lastSeenAt: null, invited: true },
  { id: "usr_jun", name: "Jun Wei", email: "jun@example.com", role: "member", teams: ["tm_platform"], online: true, lastSeenAt: ago(0) },
  { id: "usr_kai", name: "Kai Lindqvist", email: "kai@example.com", role: "member", teams: ["tm_cs"], online: false, lastSeenAt: ago(60 * 9) },
  { id: "usr_lea", name: "Léa Dubois", email: "lea@example.com", role: "member", teams: ["tm_growth"], online: false, lastSeenAt: ago(60 * 24 * 6) },
  { id: "usr_mo", name: "Mohammed Al-Rashid", email: "mo@example.com", role: "member", teams: ["tm_ops"], online: false, lastSeenAt: ago(60 * 30) },
  { id: "usr_nia", name: "Nia Brooks", email: "nia@example.com", role: "member", teams: ["tm_platform"], online: false, lastSeenAt: ago(60 * 5) },
];
const TEAMS: Team[] = [
  { id: "tm_platform", name: "Platform", members: 5 },
  { id: "tm_growth", name: "Growth", members: 4 },
  { id: "tm_ops", name: "Ops", members: 4 },
  { id: "tm_cs", name: "Customer success and support operations", members: 3 },
  { id: "tm_design", name: "Design", members: 0 },
];

type F = [id: string, name: string, kind: DriveItem["kind"], size: number | null, app: string, min: number, by: DriveItem["by"]["kind"], who: string | null, folder?: string];
const me = ME.name;
/** Drive: every kind, every product, long names, unknown authors, two folders with files inside. */
const DRIVE_ROWS: F[] = [
  ["fld_reports", "Reports", "folder", null, "drive", 20, "agent", "Ledger"],
  ["fld_calls", "Call notes and transcripts from customer and planning calls", "folder", null, "podium", 60 * 3, "agent", "Harbor"],
  ["fl_q4", "Q4 investor update.md", "document", 18_402, "operate", 60 * 30, "user", me],
  ["fl_leads", "Trade show leads.csv", "data", 241_900, "scalar", 60 * 5, "agent", "Scout"],
  ["fl_notes", "Weekly planning notes.md", "document", 6_120, "podium", 2, "agent", "Harbor"],
  ["fl_logo", "Brand mark.png", "image", 88_311, "drive", 60 * 24 * 14, "user", me],
  ["fl_pr412", "Review of pull request 412, move checkout to the new payments API.md", "document", 31_200, "symbolic", 9, "agent", "Atlas"],
  ["fl_sync", "nightly-sync-2026-12-08.log", "other", 4_812_330, "pipes", 1, "agent", "Tide"],
  ["fl_payouts", "Stripe payouts matched to invoices, November 2026, final.xlsx", "data", 1_204_118, "billing", 60 * 3, "agent", "Quarterly revenue reconciliation and close assistant"],
  ["fl_survey", "Onboarding survey summary.md", "document", 9_877, "tellme", 60 * 24 * 7, "agent", "Juniper"],
  ["fl_release", "December release notes.md", "document", 12_004, "everest", 60 * 9, "agent", "Beacon"],
  ["fl_hero", "january-sale-hero-variant-b.png", "image", 2_318_442, "marketer", 60 * 24 * 6, "agent", "Quill"],
  ["fl_mig", "0042_rename_billing_tables.sql", "code", 2_840, "symbolic", 60 * 11, "agent", "Atlas"],
  ["fl_memo", "Acme memories, merged.json", "data", 77_310, "stored", 60 * 24 * 4, "agent", "Mercer"],
  ["fl_contract", "Acme master services agreement, signed.pdf", "document", 512_400, "drive", 60 * 24 * 12, "user", null],
  ["fl_triage", "support-triage-rules.yaml", "code", 1_904, "operate", 60 * 24 * 3, "agent", "Inbox triage for support@northwind.dev"],
  ["fl_board", "Board prep deck.key", "other", 24_400_000, "drive", 60 * 24 * 8, "user", "Ben Ito"],
  ["fl_vendors", "Vendor list review.csv", "data", 18_220, "govern", 60 * 50, "agent", "Sable"],
  ["fl_empty", "Untitled.md", "document", 0, "drive", 60 * 24 * 2, "app", null],
  ["fl_r1", "November close.md", "document", 14_002, "billing", 60 * 24 * 5, "agent", "Ledger", "fld_reports"],
  ["fl_r2", "October close.md", "document", 13_118, "billing", 60 * 24 * 35, "agent", "Ledger", "fld_reports"],
  ["fl_r3", "Card spend by agent, Q4.csv", "data", 7_700, "billing", 60 * 24 * 2, "agent", "Ledger", "fld_reports"],
  ["fl_c1", "Customer call with Acme, transcript.txt", "document", 88_100, "podium", 60 * 26, "agent", "Harbor", "fld_calls"],
  ["fl_c2", "Weekly planning call, recording.mp4", "other", 412_000_000, "podium", 60 * 3, "agent", "Harbor", "fld_calls"],
];
const ORG_ONLY = new Set(["Ben Ito", "Harbor", "Quarterly revenue reconciliation and close assistant", "Inbox triage for support@northwind.dev", "Sable", "Beacon", "Quill", "Mercer", "Juniper"]);
interface DriveNode {
  item: DriveItem;
  parent: string | null;
  space: DriveSpaceChoice;
  trashedAt: string | null;
  versions: { id: string; version: number; bytes: number; at: string; retained?:{at:string;canRelease:boolean} }[];
  current: string | null;
  shares: DriveShareView[];
  /** Set on a copy, so its activity row says copied the way Drive's audit does. */
  copied?: boolean;
}

const MEDIA: Record<DriveItem["kind"], string> = { folder: "", document: "text/markdown", image: "image/png", data: "text/csv", code: "text/plain", other: "application/octet-stream" };
const kindOf = (name: string, type: string): DriveItem["kind"] => {
  const t = `${type} ${name}`.toLowerCase();
  if (/image\/|\.(png|jpe?g|gif|webp|svg)$/.test(t)) return "image";
  if (/csv|json|spreadsheet|excel|\.(xlsx|tsv|parquet)$/.test(t)) return "data";
  if (/javascript|typescript|\.(ts|tsx|js|py|sh|sql|ya?ml|toml|rs|go)$/.test(t)) return "code";
  if (/text\/|pdf|word|\.(md|txt|pdf|docx?)$/.test(t)) return "document";
  return "other";
};

/** The file request a preview opens at /r/<token>, on the Reports folder. */
export const PREVIEW_REQUEST = `dfr_${"preview".padEnd(40, "0")}`;

/**
 * Drive in memory: the fixture rows as a tree that uploads, folders, renames, moves, the trash, versions and
 * shares change, so previews and tests drive the page the way Drive would answer it.
 */
function fakeDrive(scenario: Scenario, wait: <T>(value: () => T) => Promise<T>) {
  const positions=new Map<string,import("@admetos/contracts").ReaderPosition>();
  const tracks=new Map<string,import("@admetos/contracts").CaptionTrack[]>();
  const drafts=new Map<string,import("@admetos/contracts").DraftReplies["readDraft"]>();
  const personalFiles:import("@admetos/contracts").FilesProfile={settings:{start:"overview",density:"comfortable",suggestions:true,rail:true},collections:[],labels:[]};
  const refs=new Map<string,{id:string;target:string;location:string;shared?:true;revision?:number;label?:string}>();
  const hiddenHome=new Set<string>();
  const descriptions=new Map<string,string>();
  let filesDisplay: import("@admetos/contracts").FilesDisplay = { layout: "list", sort: "name", ascending: true };
  const nodes = new Map<string, DriveNode>();
  const reviews = new Map<string, string>();
  let seq = 0;
  const id = (prefix: string) => `${prefix}${String(++seq).padStart(4, "0")}`;
  if (scenario !== "new")
    for (const [rid, name, kind, sizeBytes, app, min, by, who, folder] of DRIVE_ROWS) {
      if (scenario !== "org" && who && ORG_ONLY.has(who)) continue;
      const at = ago(min);
      nodes.set(rid, {
        item: { id: rid, urn: `urn:admetos:drive:${kind === "folder" ? "folder" : "file"}:${rid}` as DriveItem["urn"], name, kind, sizeBytes, app, updatedAt: at, by: { kind: by, name: who } },
        parent: folder ?? null,
        space: "workspace",
        trashedAt: null,
        versions: kind === "folder" ? [] : [{ id: `ver_${rid}1`, version: 1, bytes: sizeBytes ?? 0, at }],
        current: kind === "folder" ? null : `ver_${rid}1`,
        shares: rid === "fl_q4" ? [{ id: "shr_q4team", kind: "workspace", ref: "org_northwind", name: "Northwind", role: "viewer", expiresAt: null }] : [],
      });
    }
  const content = new Map<string, Blob>();
  const blobUrls = new Map<string, string>();
  const uploads = new Map<string, { chunks: Map<number, Blob>; input: { name: string; bytes: number; mediaType?: string; folder: string | null; space?: DriveSpaceChoice; replace?: string; baseVersionId?: string }; parts: number; received: Set<number>; done: boolean; file?: string; version?: string }>();
  /** File requests by token: the folder they send into and what the holder may read. One is seeded so a preview can open /r/<token>. */
  const views = new Map<string, { share: string; folder: string; expiresAt: string }>();
  type RequestRecord = {share:string;folder:string;note:string|null;expiresAt:string;maxFiles?:number;maxBytes?:number;created?:string};
  const requests = new Map<string, RequestRecord>();
  const closedRequests = new Map<string,RequestRecord>();
  if (scenario !== "new") requests.set(PREVIEW_REQUEST, { share: "shr_request", folder: "fld_reports", note: "November receipts, please", expiresAt: new Date(FAKE_NOW + 7 * 86_400_000).toISOString() });
  const copyPlans = new Map<string, { folder: string; to: DrivePlace }>();
  let editLinks = false;
  const maxQuota = (scenario === "org" ? 100 : 10) * 1024 ** 3;
  let storageQuota = maxQuota;
  const occupied = () => [...nodes.values()].reduce((s, n) => s + n.versions.reduce((v, x) => v + x.bytes, 0), 0)
    + [...uploads.values()].reduce((s, u) => u.done ? s : s + u.input.bytes, 0);
  // A copy's undo trashes the folder it made, with what is in it.
  const undoPlans = new Map<string, string>();
  const sent = new Map<string, { token: string; name: string; bytes: number; parts: number; received: Set<number>; done: boolean; file?:string; at?:string }>();
  const receiptsFor = (token:string,r:RequestRecord) => {
    const all=[...sent.values()].filter(row=>row.token===token);
    const items=all.filter(row=>row.done).reverse().map(row=>{
      const f=row.file?nodes.get(row.file):undefined;
      return {at:row.at,bytes:row.bytes,...(f&&f.parent===r.folder&&!hidden(f)?{result:"delivered",file:{id:f.item.id,name:f.item.name}}:{result:"unavailable"})};
    });
    const maxFiles=r.maxFiles??100,maxBytes=r.maxBytes??1024**3;
    const remainingFiles=maxFiles-all.length,remainingBytes=maxBytes-all.reduce((sum,e)=>sum+e.bytes,0);
    const closed=closedRequests.has(token);
    return {request:{
      id:r.share,mine:true,state:closed?"closed":remainingBytes&&remainingFiles?"open":"full",created:r.created??new Date(FAKE_NOW).toISOString(),
      expires:r.expiresAt,...(!closed&&r.note?{note:r.note}:{}),maxFiles,maxBytes,remainingFiles,remainingBytes,received:items.length,
      reservedFiles:all.length-items.length,reservedBytes:all.reduce((sum,e)=>sum+(e.done?0:e.bytes),0),
      receivedBytes:items.reduce((n,item)=>n+item.bytes,0),blocked:0
    }, items};
  };
  const need = (nid: string) => {
    const n = nodes.get(nid);
    if (!n) throw new ClientError("not_found");
    return n;
  };
  /** Gone from view: in the trash itself, or inside a folder that is. */
  const hidden = (n: DriveNode): boolean => Boolean(n.trashedAt) || (n.parent !== null && hidden(need(n.parent)));
  const view = (n: DriveNode): DriveItem => ({ ...n.item, ...(n.current ? { versionId: n.current } : {}), ...(n.trashedAt ? { trashedAt: n.trashedAt } : {}), space: n.space, folder: n.parent });
  const newest = (a: DriveItem, b: DriveItem) => (a.kind === "folder") !== (b.kind === "folder") ? (a.kind === "folder" ? -1 : 1) : (b.trashedAt ?? b.updatedAt).localeCompare(a.trashedAt ?? a.updatedAt);
  const valid = (name: string) => {
    if (!name.trim() || name.length > 255 || /[/\\]/.test(name)) throw new ClientError("invalid");
    return name.trim();
  };
  const clock = () => new Date(FAKE_NOW + seq * 1000).toISOString();
  const trashPlans=new Map<string,{selected:Map<string,string|null>;review:import("@admetos/contracts").TrashReview}>();
  const trashReceipts:import("@admetos/contracts").TrashProgress[]=[];
  const bulk = new Map<string, { id: string; parent: string | null; trashedAt: string | null }[]>();
  const contentOf = (fid: string, version?: string) => {
    const n = need(fid);
    const v = version ?? n.current ?? "";
    if (!n.versions.some((ver) => ver.id === v)) throw new ClientError("not_found");
    return content.get(v) ?? new Blob([n.item.kind === "data" ? "Month,Total\\nOctober,1320\\nNovember,1450" : n.item.name], { type: MEDIA[n.item.kind] });
  };
  return {
    driveContentUrl: (fid: string, opts: ContentOptions = {}) => {
      if (typeof window === "undefined") return "";
      const key = fid + (opts.version ?? nodes.get(fid)?.current ?? "");
      if (!blobUrls.has(key)) blobUrls.set(key, URL.createObjectURL(contentOf(fid, opts.version)));
      return blobUrls.get(key)!;
    },
    fileMeetings: async () => { throw new ClientError("unavailable"); },
    filePush:async()=>({available:false}),
    fileDesktop:async()=>({available:false,allowed:false,enabled:false,manager:false,revision:0,connections:[]}),
    driveScan: async ():Promise<never>=>{throw new ClientError("unavailable")},
    driveStream:async(fid:string,version:string)=>contentOf(fid,version).stream(),
    driveRead: async (fid: string, opts: ReadOptions) => {
      const value=contentOf(fid,opts.version),r=opts.range;
      if(r && (!opts.version || r.total!==value.size || r.offset<0 || r.length<=0 || r.offset+r.length>r.total))throw new ClientError("invalid");
      const blob=r?value.slice(r.offset,r.offset+r.length):value;
      if (blob.size > opts.limit) throw new ClientError("too_large");
      return blob.arrayBuffer();
    },
    // Fixture accounts have no installed third-party recipients.
    files: async (input:import("@admetos/contracts").FilesCommand):Promise<never>=>{
      if(input.op==="trashProgress")return trashReceipts.filter(r=>r.space===input.space).slice(0,5) as never;
      if(input.op==="trashReview"){
        const {space}=input;
        const roots=[...nodes.values()].filter(n=>n.trashedAt&&(space==="apps"?n.item.app!=="drive":n.item.app==="drive"&&n.space===space));
        const selected=new Map(roots.map(n=>[n.item.id,n.trashedAt]));
        let files=0,folders=0,versions=0,bytes=0;
        for(const [fid] of selected){
          const n=need(fid);
          if(n.item.kind==="folder")folders++;else files++;
          versions+=n.versions.length;
          for(const version of n.versions)bytes+=version.bytes;
          for(const child of nodes.values())if(child.parent===fid&&!child.trashedAt)selected.set(child.item.id,null);
        }
        const review={space,id:"del_"+crypto.randomUUID().replaceAll("-","").slice(0,24),roots:roots.length,files,folders,versions,bytes,skipped:0,expiresAt:new Date(Date.now()+600000).toISOString()};
        trashPlans.set(review.id,{review,selected});
        return review as never;
      }
      if(input.op==="trashConfirm"){
        const plan=trashPlans.get(input.id);
        if(!plan||plan.review.space!==input.space||input.items!==plan.selected.size||Date.now()>=Date.parse(plan.review.expiresAt)
          ||[...plan.selected].some(([fid,stamp])=>nodes.get(fid)?.trashedAt!==stamp))throw new ClientError("conflict");
        for(const [fid] of plan.selected)nodes.delete(fid);
        for(const n of nodes.values())if(n.parent&&plan.selected.has(n.parent))n.parent=null;
        trashPlans.delete(input.id);
        const receipt={...plan.review,remaining:0,startedAt:new Date().toISOString()};
        trashReceipts.unshift(receipt);
        return receipt as never;
      }
      if(input.op==="deliveryFlags")return {} as never;
      if(input.op==="dataRules")return {items:[],exceptions:[]} as never;
      if(input.op==="handoffs")return {items:[],incoming:0} as never;
      if(input.op==="exitReview")return {items:[]} as never;
      if(input.op==="register"||input.op==="audit")return {items:[],cursor:null} as never;
      if(input.op==="exposure")return {} as never;
      if(input.op==="seen"){
        const n=need(input.id);
        if(n.item.versionId!==input.version)throw new ClientError("not_found");
        n.item.openedAt=clock();
        return {ok:true} as never;
      }
      if(input.op==="catchUp")return {items:[]} as never;
      if(input.op==="sourceCheck")return {checked:0,unavailable:[]} as never;
      if(input.op==="approvalQueue")return {items:[]} as never;
      if(input.op==="operations")return {items:[]} as never;
      if(input.op==="storageHistory")return {personal:scenario!=="org",today:new Date().toISOString().slice(0,10),peak:0,micros:0,reservedDrafts:0,rows:[]} as never;
      if(input.op==="rendition")return {state:"unavailable"} as never;
      if(input.op==="position"){
        if(input.position===null)positions.delete(input.version);
        else if(input.position)positions.set(input.version,input.position);
        return (positions.get(input.version)??null) as never;
      }
      if(input.op==="captions")return (tracks.get(input.version)??[]) as never;
      if(input.op==="updateTrack"){
        const key=input.version,language=input.language,all=tracks.get(key)??[];
        const prev=all.find(t=>t.language===language);
        if((prev?.revision??0)!==input.revision || prev?.stamp!==input.stamp)throw new ClientError("conflict");
        const row=input.track?{...input.track,language,revision:input.revision+1,stamp:crypto.randomUUID().replaceAll("-","")}:null;
        tracks.set(key,[...all.filter(t=>t.language!==language),...(row?[row]:[])]);
        return row as never;
      }
      if (input.op==="drafts")return [...drafts.values()].map(({text,...meta})=>{ void text; return meta; }) as never;
      if(input.op==="saveDraft"){
        const {draft,text}=input;
        if((drafts.get(draft.id)?.revision??0)!==draft.revision)throw new ClientError("conflict");
        const row={...draft,text,bytes:new TextEncoder().encode(text).length,changed:false,updated:new Date().toISOString(),expires:new Date(Date.now()+7*86400000).toISOString(),revision:draft.revision+1};
        drafts.set(row.id,row);
        return row as never;
      }
      if(input.op==="readDraft"||input.op==="discardDraft"){
        const row=drafts.get(input.id);
        if(!row||row.revision!==input.revision)throw new ClientError("conflict");
        if(input.op==="readDraft")return row as never;
        drafts.delete(input.id);
        return null as never;
      }
      if(input.op==="uploadLinks"||input.op==="uploadReceipts"){
        const folder=need(input.folder);
        if(folder.item.kind!=="folder"||hidden(folder))throw new ClientError("not_found");
        const all=[...requests,...closedRequests].filter(([,r])=>r.folder===input.folder).map(([t,r])=>receiptsFor(t,r)).reverse();
        if(input.op==="uploadLinks")return {items:all.map(q=>q.request)} as never;
        const current=all.find(q=>q.request.id===input.request);
        if(!current)throw new ClientError("not_found");
        return current as never;
      }
      if(input.op==="spamInvitations")return {items:[]} as never;
      if(input.op==="policy")return (input.value??{external:false,links:true,externalEdits:false,privateStart:false}) as never;
      if(input.op==="apps")return [] as never;
      if(input.op==="sharing")return {manager:false,canShare:true,locked:false,inherited:false,limited:false} as never;
      if(input.op==="inbox")return {verified:false,incoming:[],outgoing:[],decisions:[],blocked:[],conversations:[],notices:[],requests:[]} as never;
      if(input.op==="invitations")return [] as never;
      if (input.op==="profile") {if(input.settings)personalFiles.settings=input.settings;return structuredClone(personalFiles) as never;}
      if(input.op==="setStars"){for(const id of input.ids)need(id).item.starred=input.starred;return {updated:input.ids.length,skipped:0} as never;}
      if(input.op==="dismiss"){if(input.id)hiddenHome.add(input.id);else hiddenHome.clear();return null as never;}
      if(input.op==="collection"){
        const id=input.id??"col_"+crypto.randomUUID().replaceAll("-","");
        personalFiles.collections=personalFiles.collections.filter(c=>c.id!==id);
        if(input.name)personalFiles.collections.push({id,name:input.name,count:[...refs.values()].filter(r=>r.location===id).length});
        return {id} as never;
      }
      if(input.op==="bookmark"){
        for(const target of input.ids){
          const key=input.location+":"+target;
          if(input.remove)refs.delete(key);else refs.set(key,{id:key,location:input.location,target});
        }
        const c=personalFiles.collections.find(g=>g.id===input.location);
        if(c)c.count=[...refs.values()].filter(r=>r.location===c.id).length;
        return {changed:input.ids.length} as never;
      }
      if(input.op==="publishShortcut"){
        need(input.target);
        if([...refs.values()].some(r=>r.shared&&r.location===input.location&&r.target===input.target))return {changed:0} as never;
        const id="ref_"+crypto.randomUUID().replaceAll("-","");
        refs.set(id,{id,location:input.location,target:input.target,shared:true});
        return {id,changed:1} as never;
      }
      if(input.op==="changeShortcut"||input.op==="openShortcut"){
        const r=refs.get(input.id);
        if(!r||r.location!==input.location)throw new ClientError("not_found");
        if(input.op==="openShortcut"){
          const node=need(r.target);
          if(hidden(node))throw new ClientError("not_found");
          return {id:node.item.id,name:node.item.name,folder:node.item.kind==="folder"} as never;
        }
        if(input.revision!==(r.revision??0))throw new ClientError("conflict");
        if(input.change==="remove")refs.delete(input.id);
        else {r.label=input.label??undefined;r.revision=input.revision+1}
        return null as never;
      }
      if(input.op==="shortcuts")return [...refs.values()].filter(r=>r.location===input.location).map(r=>{
        const node=nodes.get(r.target);
        return {id:r.id,revision:r.revision,shared:r.shared,manage:true,label:node&&!hidden(node)?r.label:undefined,target:node&&!hidden(node)?{id:node.item.id,name:node.item.name,folder:node.item.kind==="folder"}:undefined};
      }) as never;
      if(input.op==="unlink"){refs.delete(input.id);return null as never;}
      if(input.op==="metadata"){
        const item=need(input.id).item;
        if(input.description!==undefined)descriptions.set(item.id,input.description);
        return {writable:true,description:descriptions.get(item.id)??"",labels:Object.fromEntries((item.labels??[]).map(l=>[l.id,l.value])),collections:personalFiles.collections.filter(c=>refs.has(c.id+":"+item.id)).map(c=>c.id)} as never;
      }
      if(input.op==="defineLabel"){
        const label={id:"lbl_"+crypto.randomUUID().replaceAll("-",""),name:input.name,choices:input.choices};
        personalFiles.labels.push(label);return label as never;
      }
      if(input.op==="deleteLabel"){
        personalFiles.labels=personalFiles.labels.filter(l=>l.id!==input.id);
        for (const n of nodes.values())n.item.labels=n.item.labels?.filter(l=>l.id!==input.id);
        return null as never;
      }
      if(input.op==="label"){
        const label=personalFiles.labels.find(l=>l.id===input.id)!;
        for(const id of input.ids) {
          const item=need(id).item;
          item.labels=(item.labels??[]).filter(l=>l.id!==input.id);
          if(input.value)item.labels.push({id:label.id,name:label.name,value:input.value});
        }
        return {changed:input.ids.length,skipped:[]} as never;
      }
      if (input.op==="recognizedText") return [] as never;
      if (input.op==="recognition") return {available:false,automatic:false,revision:0} as never;
      if (input.op==="index") return {inspection:"basic",bytes:0,status:"name",max:524288,ocr:false} as never;
      if (input.op==="folderTransfers") return [] as never;
      if (input.op==="quarantine") return {engine:"basic",items:[]} as never;
      if (input.op === "reviewMove" || input.op === "applyMove") {
        const request = input.op === "reviewMove" ? input : input.receipt;
        const {id, space, name, version, from, folder} = request;
        const undo = input.op === "applyMove" && input.receipt.undo;
        const target = undo ? from : folder;
        const node = need(id);
        if (hidden(node) || node.parent !== (undo ? folder : from) || node.current !== version || node.item.name !== name || node.space !== space)
          throw new ClientError("conflict");
        const path = (dir: string|null) => {
          const trail: DriveNode[] = [];
          for (let at=dir; at; at=need(at).parent) {
            const p=need(at);
            if(at===id || hidden(p) || p.space!==space || p.item.kind!=="folder") throw new ClientError("invalid");
            trail.push(p);
          }
          return trail;
        };
        const before=path(from), after=path(folder);
        const differences = (a:DriveNode[],b:DriveNode[]) => a.filter(x=>!b.includes(x)).flatMap(x=>x.shares.filter(g=>g.role!=="upload").map(g=>({kind:g.kind,role:g.role,count:1})));
        const state = (ticket: unknown) => JSON.stringify([ticket,...[...before,...after].map(x=>[x.item.name,x.shares])]);
        const issue = (undo:boolean) => {
          const proof = (crypto.randomUUID()+crypto.randomUUID()).replaceAll("-","");
          const receipt = {id,space,name,version,from,folder,undo,expires:Date.now()+1800000,proof};
          reviews.set(proof,state(receipt));
          return receipt;
        };
        if (input.op==="reviewMove")
          return {receipt:issue(false),name:after[0]?.item.name,add:differences(after,before),remove:differences(before,after)} as never;
        if (input.receipt.expires<=Date.now() || state(input.receipt)!==reviews.get(input.receipt.proof)) throw new ClientError("conflict");
        reviews.delete(input.receipt.proof);
        node.parent=target;
        return {moved:true,...(!undo&&{undo:issue(true)})} as never;
      }
      if (input.op==="reviewDrop"){
        const n=input.folder?need(input.folder):undefined;
        const space=n?.space??input.space;
        const approval={root:input.folder,nonce:crypto.randomUUID(),expires:Date.now()+3600000,proof:"a".repeat(64)};
        const audience=space==="private"?"self":space==="workspace"?(scenario==="org"?"workspace":"account"):"team";
        const access=(n?.shares??[]).filter(g=>g.role!=="upload").map(g=>({kind:g.kind,role:g.role,count:1}));
        let depth=0;
        for(let dir=n;dir&&depth<31;dir=dir.parent?nodes.get(dir.parent):undefined)depth++;
        return {approval,audience,access,levels:31-depth,rootLevels:31,...(n?{name:n.item.name}:{})} as never;
      }
      if (input.op==="preflight") return [...nodes.values()].filter(n=>!hidden(n)&&n.parent===input.folder&&n.space===input.space&&input.names.includes(n.item.name))
        .map(n=>({id:n.item.id,name:n.item.name,versionId:n.current,bytes:n.item.sizeBytes,updatedAt:n.item.updatedAt,matches:1,
          ...(input.reviewReplacement?{audience:{proof:"b".repeat(64),direct:n.shares.length,external:0,apps:0}}:{})})) as never;
      if(input.op==="agentAccess"){
        const n=need(input.id);
        const direct=n.shares.find(s=>s.kind==="agent"&&s.ref===input.agent&&(!s.expiresAt||Date.parse(s.expiresAt)>Date.now()));
        if(hidden(n)||n.item.limited)throw new ClientError("not_found");
        return {role:n.space==="workspace"?"editor":direct?.role??"none",versionId:n.current,canPin:true,canShare:true,canCopy:true} as never;
      }
      if (input.op==="access") {
        const n=need(input.id);
        const subject=input.user??input.agent;
        const sources:import("@admetos/contracts").FileAccessSource[]=[];
        const locations:Record<number,{id:string;name:string}>={};
        if (n.space==="workspace"||!subject) sources.push({via:n.space==="workspace"?"workspace":"private",role:"editor"});
        for(let current:DriveNode|undefined=n;current;current=current.parent?nodes.get(current.parent):undefined) {
          for(const grant of current.shares) {
            if(grant.role==="upload"||(grant.expiresAt&&Date.parse(grant.expiresAt)<=Date.now()))continue;
            if(grant.kind!==(input.agent?"agent":"person")||grant.ref!==subject)continue;
            if(current!==n && input.explain)locations[sources.length]={id:current.item.id,name:current.item.name};
            sources.push({role:grant.role,via:current===n?"direct":"folder",...(current===n?{grant:grant.id}:{}),...(grant.expiresAt?{expiresAt:grant.expiresAt}:{})});
          }
        }
        const rank={editor:3,commenter:2,viewer:1};
        const effective=(omit?:string)=>sources.filter(s=>!omit||s.grant!==omit).sort((a,b)=>rank[b.role]-rank[a.role])[0]?.role??"none";
        const without=Object.fromEntries(sources.flatMap(s=>s.grant?[[s.grant,effective(s.grant)]]:[]));
        return {role:effective(),manager:!subject,sources,without,locations} as never;
      }
      if (input.op==="updateShare") {
        const grant=[...nodes.values()].flatMap(n=>n.shares).find(s=>s.id===input.id);
        if (!grant) throw new ClientError("not_found");
        if(input.expected&&(grant.role!==input.expected.role||grant.expiresAt!==input.expected.expiresAt))throw new ClientError("conflict");
        grant.role=input.role; grant.expiresAt=input.expiresAt;
        return null as never;
      }
      throw new ClientError("unavailable");
    },
    drivePicker: async (): Promise<never> => { throw new ClientError("forbidden"); },
    driveDisplay: (settings?: import("@admetos/contracts").FilesDisplay) => wait(() => filesDisplay = settings ?? filesDisplay),
    drivePreference: (fid: string, action: PreferenceAction) => wait(() => {
      const n = need(fid);
      if (typeof action === "object") n.item.color = action.color ?? undefined;
      else if (action === "star" || action === "unstar") n.item.starred = action === "star";
      else n.item.openedAt = action === "forget" ? undefined : clock();
    }),
    drivePlanBulk: (input: BulkInput) => wait(() => {
      const plan = id("bpl_");
      const entries = input.files.map((fid) => ({
        id: fid,
        parent: input.op === "move" ? input.folder ?? null : need(fid).parent,
        trashedAt: input.op === "trash" ? clock() : null,
      }));
      bulk.set(plan, entries);
      return { plan, digest: "0".repeat(64), count: entries.length, refused: 0, unchanged: 0 };
    }),
    drive: ({ folder, space = "workspace", trash = false, view: collection, collection:group,highlights,query,browse }: DriveAt = {}) =>
      wait(() => {
        const visible = (): {items:DriveItem[];folder:{id:string;name:string;space?:DriveSpaceChoice}|null;path:{id:string;name:string}[]} => {
        if (collection === "apps" && trash) return { folder: null, items: [...nodes.values()].filter(n => n.trashedAt && n.item.app !== "drive" && (n.parent === null || !hidden(need(n.parent)))).map(view).sort(newest), path: [] };
        if (collection) {
          const { query: term, filters } = parseSearch(query ?? "");
          const match = ({ item, space, shares }: DriveNode) => {
            if (term && !(item.name+" "+(descriptions.get(item.id)??"")).toLowerCase().includes(term.toLowerCase())) return false;
            if (!filters) return !!term;
            const { type, by, after, before, minimumBytes, starred, extension } = filters;
            const actor = item.by.kind !== "user" ? item.by.kind : item.by.name === ME.name ? "me" : "others";
            const location = item.app !== "drive" ? "apps" : space.startsWith("team:") ? "team" : space;
            const day = item.updatedAt.slice(0, 10);
            return (!type || format(item).kind === type) && (!by || by === actor) && (!starred || item.starred)
              && (!extension || item.name.toLowerCase().endsWith("." + extension))
              && (!after || day >= after) && (!before || day <= before) && (!minimumBytes || (item.sizeBytes ?? 0) >= minimumBytes)
              && (!filters.in || (filters.in === "shared" ? shares.some(s => s.kind === "workspace") : location === filters.in));
          };
          const items = [...nodes.values()].filter((n) => !hidden(n) && (
            collection==="collection" ? refs.has(group+":"+n.item.id) :
              highlights ? !hiddenHome.has(n.item.id) && (highlights==="folders")===(n.item.kind==="folder") :
              collection === "recent" ? n.item.openedAt :
              collection === "starred" ? n.item.starred :
                collection === "storage" ? n.item.kind !== "folder" :
                  collection === "shared" ? n.shares.some((s) => s.kind === "workspace") :
                    collection === "apps" ? !n.parent && n.item.app !== "drive" :
                      match(n)
          )).map(view);
          return { folder: null, items: items.sort(collection === "storage" ? (a, b) => (b.sizeBytes ?? 0) - (a.sizeBytes ?? 0) : !highlights && collection === "recent" ? (a, b) => b.openedAt!.localeCompare(a.openedAt!) : newest), path: [] };
        }
        if (trash) return { folder: null, items: [...nodes.values()].filter((n) => n.trashedAt && n.space === space && (n.parent === null || !hidden(need(n.parent)))).map(view).sort(newest), path: [] };
        if (folder && (hidden(need(folder)) || need(folder).item.kind !== "folder")) throw new ClientError("not_found");
        const items = [...nodes.values()].filter((n) => n.parent === (folder ?? null) && n.space === (folder ? need(folder).space : space) && !n.trashedAt).map(view).sort(newest);
        const path: { id: string; name: string }[] = [];
        for (let at = folder ? need(folder).parent : null; at; at = need(at).parent) path.unshift({ id: at, name: need(at).item.name });
        return { folder: folder ? { id: folder, name: need(folder).item.name, space: need(folder).space } : null, items, path };
        };
        const result = visible();
        if(highlights)result.items=result.items.slice(0,highlights==="folders"?4:6);
        for(const item of result.items)if(item.folder)item.parentName=nodes.get(item.folder)?.item.name;
        if (!browse) return result;
        const f=browse.filters;
        const items = result.items.filter(d=>(!f?.label||d.labels?.some(l=>l.id===f.label&&(!f.value||l.value===f.value)))&&(!f?.type || format(d).kind===f.type)
          && (!f?.modifiedSince || Date.parse(d.trashedAt ?? d.updatedAt)>=f.modifiedSince)
          && (!f?.product || d.app===f.product)
          && (!f?.by || (d.by.kind==="user" ? d.by.name===ME.name?"me":"others" : d.by.kind)===f.by)
          && (!f?.creator || d.by.name===MEMBERS.find(m=>m.id===f.creator)?.name));
        return {...result,items:sortItems(items,browse.sort,browse.ascending,browse.mixed), total:items.length};
      }),
    driveSearch: (q: string) =>
      wait(() => {
        const t = q.trim().toLowerCase();
        return t ? [...nodes.values()].filter((n) => n.item.kind !== "folder" && !hidden(n) && n.item.name.toLowerCase().includes(t)).map(view).sort(newest) : [];
      }),
    driveArchive: async (ids: string[]) => "/api/drive/archive?" + new URLSearchParams(ids.map(id => [id.startsWith("fld_") ? "folder" : "file", id])),
    driveStorage: () => wait(() => {
      const data = { current: 0, history: 0, trash: 0, maxQuota };
      for (const n of nodes.values()) for (const v of n.versions)
        data[hidden(n) ? "trash" : v.id === n.current ? "current" : "history"] += v.bytes;
      return data;
    }),
    driveSetQuota: (bytes: number) => wait(() => {
      if (!Number.isSafeInteger(bytes) || bytes < 0 || bytes > maxQuota) throw new ClientError("invalid");
      if (bytes < occupied()) throw new ClientError("conflict");
      storageQuota = bytes;
    }),
    driveUsage: () => wait(() => ({ bytes: [...nodes.values()].reduce((s, n) => s + n.versions.reduce((v, x) => v + x.bytes, 0), 0), quota: storageQuota, reservedBytes: [...uploads.values()].reduce((s, u) => u.done ? s : s + u.input.bytes, 0), maxFileBytes: 5 * 1024 ** 3, freeBytes: 1024 ** 3, microsPerGiBMonth: 20_000, editLinks, editLinkCount: [...nodes.values()].reduce((n, x) => n + x.shares.filter((s) => s.kind === "link" && s.role === "editor").length, 0) })),
    driveFile: (fid: string) =>
      wait(() => {
        const n = need(fid);
        if (n.item.kind === "folder") throw new ClientError("not_found");
        const cur = n.versions.find((v) => v.id === n.current)!;
        return { item: view(n), mediaType: n.item.mediaType ?? MEDIA[n.item.kind], version: cur.version, excerpt: null, versions: [...n.versions].reverse().map((v) => ({ ...v, current: v.id === n.current })), shares: n.shares };
      }),
    driveFolderShares: (fid: string) =>
      wait(() => {
        const n = need(fid);
        if (n.item.kind !== "folder") throw new ClientError("not_found");
        return n.shares;
      }),
    driveNewFolder: (input: { name: string; parent: string | null; space?: DriveSpaceChoice }) =>
      wait(() => {
        const name = valid(input.name);
        if (input.parent) need(input.parent);
        const fid = id("fld_new");
        const n: DriveNode = { item: { id: fid, urn: `urn:admetos:drive:folder:${fid}` as DriveItem["urn"], name, kind: "folder", sizeBytes: null, app: "drive", updatedAt: clock(), by: { kind: "user", name: ME.name } }, parent: input.parent, space: input.parent ? need(input.parent).space : (input.space ?? "workspace"), trashedAt: null, versions: [], current: null, shares: [] };
        nodes.set(fid, n);
        return view(n);
      }),
    driveStartUpload: (input: { name: string; bytes: number; mediaType?: string; folder: string | null; space?: DriveSpaceChoice; replace?: string; baseVersionId?: string }) =>
      wait(() => {
        valid(input.name);
        if (input.bytes > 5 * 1024 ** 3) throw new ClientError("too_large");
        if (occupied() + input.bytes > storageQuota) throw new ClientError("full");
        if (input.replace) need(input.replace);
        const partBytes = 8 * 1024 * 1024;
        const parts = Math.max(1, Math.ceil(input.bytes / partBytes));
        const handle = id("upl_");
        uploads.set(handle, { chunks: new Map(), input, parts, received: new Set(), done: false });
        return { handle, parts, partBytes };
      }),
    driveSendPart: (handle: string, n: number, bytes: Blob) =>
      wait(() => {
        const u = uploads.get(handle);
        if (!u || u.done) throw new ClientError("not_found");
        if (n < 1 || n > u.parts) throw new ClientError("invalid");
        u.received.add(n);
        u.chunks.set(n, bytes);
      }),
    driveUploadStatus: (handle: string) =>
      wait(() => {
        const u = uploads.get(handle);
        if (!u) throw new ClientError("not_found");
        // Finishing clears the parts, as Drive does: a finished upload says so, with its version.
        if (u.done) return { state: "completed" as const, received: [], versionId: u.version! };
        return { state: "open" as const, received: [...u.received].sort((a, b) => a - b) };
      }),
    driveFinishUpload: (handle: string) =>
      wait(() => {
        const u = uploads.get(handle);
        if (!u) throw new ClientError("not_found");
        // Finishing again answers the same file, as Drive does.
        if (u.done) return view(need(u.file!));
        if (u.received.size !== u.parts) throw new ClientError("conflict");
        const { input } = u;
        if (input.replace && input.baseVersionId && need(input.replace).current !== input.baseVersionId) throw new ClientError("conflict");
        const blob = new Blob(Array.from({ length: u.parts }, (_, i) => u.chunks.get(i + 1)!), { type: input.mediaType ?? "application/octet-stream" });
        u.chunks.clear();
        u.done = true;
        const at = clock();
        if (input.replace) {
          const n = need(input.replace);
          const v = { id: id("ver_new"), version: Math.max(...n.versions.map((x) => x.version)) + 1, bytes: input.bytes, at };
          n.versions.push(v);
          n.current = v.id;
          u.file = n.item.id;
          u.version = v.id;
          content.set(v.id, blob);
          n.item = { ...n.item, sizeBytes: input.bytes, mediaType: blob.type, updatedAt: at };
          return view(n);
        }
        const fid = id("fl_new");
        const vid = id("ver_new");
        const n: DriveNode = {
          item: { id: fid, urn: `urn:admetos:drive:file:${fid}` as DriveItem["urn"], name: input.name.trim(), kind: kindOf(input.name, input.mediaType ?? ""), sizeBytes: input.bytes, app: "drive", updatedAt: at, by: { kind: "user", name: ME.name } },
          parent: input.folder,
          space: input.folder ? need(input.folder).space : (input.space ?? "workspace"),
          trashedAt: null,
          versions: [{ id: vid, version: 1, bytes: input.bytes, at }],
          current: vid,
          shares: [],
        };
        nodes.set(fid, n);
        content.set(vid, blob);
        n.item.mediaType = blob.type;
        u.file = fid;
        u.version = vid;
        return view(n);
      }),
    drivePendingTransfers: () => wait(() => ({ items: [], more: false })),
    driveResumeTransfer: () => wait(() => { throw new ClientError("not_found"); }),
    driveDiscardTransfer: () => wait(() => { throw new ClientError("not_found"); }),
    driveAbortUpload: (handle: string) =>
      wait(() => {
        uploads.delete(handle);
      }),
    driveRename: (fid: string, name: string) =>
      wait(() => {
        const n = need(fid);
        n.item = { ...n.item, name: valid(name), updatedAt: clock() };
      }),
    driveMove: (fid: string, folder: string | null) =>
      wait(() => {
        const n = need(fid);
        if (folder && need(folder).item.kind !== "folder") throw new ClientError("not_found");
        for (let at = folder; at; at = need(at).parent) if (at === fid) throw new ClientError("invalid");
        n.parent = folder;
        if (folder) n.space = need(folder).space;
      }),
    driveTrash: (fid: string) =>
      wait(() => {
        need(fid).trashedAt = clock();
      }),
    driveRestore: (fid: string) =>
      wait(() => {
        const n = need(fid);
        n.trashedAt = null;
        // Back where it was, or at the top when that folder is gone.
        if (n.parent && hidden(need(n.parent))) n.parent = null;
      }),
    driveDeleteTrash: (items: { id: string; trashedAt: string }[]) =>
      wait(() => {
        const discard = new Set<string>();
        for (const item of items) {
          const n = need(item.id);
          if (!n.trashedAt || n.trashedAt !== item.trashedAt) throw new ClientError("conflict");
          discard.add(item.id);
        }
        for (const id of discard) {
          for (const child of nodes.values()) if (child.parent === id) {
            if (child.trashedAt) child.parent = null;
            else discard.add(child.item.id);
          }
          nodes.delete(id);
        }
        return { items: discard.size, pending: false };
      }),
    drivePurge: (fid: string) =>
      wait(() => {
        const n = need(fid);
        if (!n.trashedAt || n.item.kind === "folder") throw new ClientError("conflict");
        nodes.delete(fid);
      }),
    drivePurgeCheck: (fid: string) =>
      wait(() => {
        const n = need(fid);
        if (!n.trashedAt || n.item.kind === "folder") throw new ClientError("conflict");
        return { lastCopy: true };
      }),
    driveCopy: (fid: string, to: DrivePlace) =>
      wait(() => {
        const n = need(fid);
        if (n.item.kind === "folder" || hidden(n)) throw new ClientError("not_found");
        const cid = id("fil_copy");
        const space = to.folder ? need(to.folder).space : to.space;
        const beside = to.folder === n.parent && space === n.space;
        nodes.set(cid, { ...n, item: { ...n.item, id: cid, urn: `urn:admetos:drive:file:${cid}` as DriveItem["urn"], name: beside ? `Copy of ${n.item.name}` : n.item.name, updatedAt: clock(), by: { kind: "user", name: ME.name } }, parent: to.folder, space, shares: [], copied: true });
        return { id: cid };
      }),
    drivePlanCopy: (fid: string, to: DrivePlace) =>
      wait((): DriveCopyPlan => {
        const n = need(fid);
        if (n.item.kind !== "folder" || hidden(n)) throw new ClientError("not_found");
        const kids = [...nodes.values()].filter((k) => k.parent === fid && !k.trashedAt);
        const plan = id("bpl_");
        copyPlans.set(plan, { folder: fid, to });
        const folders = 1 + kids.filter((k) => k.item.kind === "folder").length;
        const files = kids.length - (folders - 1);
        return { plan, digest: "0".repeat(64), count: folders + files, folders, files, left: 0 };
      }),
    driveApplyPlan: (p: { plan: string; digest: string; count: number }) =>
      wait(() => {
        const entries = bulk.get(p.plan);
        if (entries) {
          const undo = id("bpl_");
          bulk.set(undo, entries.map(({ id }) => ({ id, parent: need(id).parent, trashedAt: need(id).trashedAt })));
          for (const e of entries) Object.assign(need(e.id), { parent: e.parent, trashedAt: e.trashedAt });
          bulk.delete(p.plan);
          return { applied: entries.length, skipped: 0, reasons: [], undo: { plan: undo, digest: "0".repeat(64), count: entries.length } };
        }
        const made = undoPlans.get(p.plan);
        if (made) {
          undoPlans.delete(p.plan);
          need(made).trashedAt = clock();
          return { applied: 1, skipped: 0, reasons: [], undo: { plan: id("bpl_"), digest: "0".repeat(64), count: 1 } };
        }
        const c = copyPlans.get(p.plan);
        if (!c) throw new ClientError("not_found");
        copyPlans.delete(p.plan);
        const n = need(c.folder);
        const fid = id("fld_copy");
        const space = c.to.folder ? need(c.to.folder).space : c.to.space;
        nodes.set(fid, { ...n, item: { ...n.item, id: fid, urn: `urn:admetos:drive:folder:${fid}` as DriveItem["urn"], name: c.to.folder === n.parent ? `Copy of ${n.item.name}` : n.item.name, updatedAt: clock() }, parent: c.to.folder, space, shares: [], copied: true });
        let applied = 1;
        for (const k of [...nodes.values()].filter((x) => x.parent === c.folder && !x.trashedAt && x.item.kind !== "folder")) {
          const cid = id("fil_copy");
          nodes.set(cid, { ...k, item: { ...k.item, id: cid, urn: `urn:admetos:drive:file:${cid}` as DriveItem["urn"] }, parent: fid, space, shares: [] });
          applied++;
        }
        const undo = id("bpl_");
        undoPlans.set(undo, fid);
        return { applied, skipped: 0, reasons: [], undo: { plan: undo, digest: "0".repeat(64), count: 1 } };
      }),
    driveActivity: (target: string | null) =>
      wait(() => {
        const n = target ? need(target) : null;
        if (n && hidden(n)) throw new ClientError("not_found");
        // Newest first, as Drive answers it.
        const rows = (n ? [n] : [...nodes.values()].filter((x) => !hidden(x))).sort((a, b) => b.item.updatedAt.localeCompare(a.item.updatedAt)).slice(0, 20);
        return {
          items: rows.map((x) => ({ id: `aud_${x.item.id}`, at: x.item.updatedAt, action: `${x.item.kind === "folder" ? "folder" : "file"}.${x.copied ? "copied" : "created"}`, by: { kind: x.item.by.kind, name: x.item.by.name }, target: x.item.id, targetName: x.item.name })),
          cursor: null,
        };
      }),
    driveSetEditLinks: (on: boolean) =>
      wait(() => {
        editLinks = on;
        // Turning them off ends every edit link, as Drive does.
        if (!on) for (const n of nodes.values()) n.shares = n.shares.filter((x) => !(x.kind === "link" && x.role === "editor"));
      }),
    driveOpenWith: (fid: string) =>
      wait(() => {
        const n = need(fid);
        return n.item.kind === "document" || n.item.kind === "code" ? [{ app: "operate", label: "Operate", url: `https://operate.example.com/open?file=${encodeURIComponent(n.item.urn)}` }] : [];
      }),
    driveVersionAction:(fid:string,vid:string,action:import("@admetos/contracts").VersionAction)=>wait(()=>{
      const n=need(fid), v=n.versions.find(x=>x.id===vid);
      if (!v) throw new ClientError("not_found");
      if (action==="delete") {
        if (n.current===vid || v.retained) throw new ClientError("conflict");
        n.versions=n.versions.filter(x=>x.id!==vid);
      } else v.retained=action==="keep"?{at:clock(),canRelease:true}:undefined;
    }),
    driveRestoreVersion: (fid: string, vid: string) =>
      wait(() => {
        const n = need(fid);
        const v = n.versions.find((x) => x.id === vid);
        if (!v) throw new ClientError("not_found");
        const copy = { id: id("ver_new"), version: Math.max(...n.versions.map((x) => x.version)) + 1, bytes: v.bytes, at: clock() };
        if (content.has(vid)) content.set(copy.id, content.get(vid)!);
        n.versions.push(copy);
        n.current = copy.id;
        n.item = { ...n.item, sizeBytes: v.bytes, updatedAt: copy.at };
      }),
    driveShare: (fid: string, to: {kind:"team";id:string} | { kind: "person"; id: string } | { kind: "agent"; id: string } | { kind: "workspace" } | { kind: "link"; days: number }, role: "viewer" | "commenter" | "editor", options?:{message?:string;expiresAt?:string}) =>
      wait(() => {
        const n = need(fid);
        if (to.kind === "link" && n.item.kind === "folder" && (role === "editor" || hidden(n))) throw new ClientError("invalid");
        // An edit link (ADR 0053 decision 24): only while the workspace allows them, for 7 days at most.
        if (to.kind === "link" && role === "editor" && (!editLinks || to.days > 7)) throw new ClientError(editLinks ? "invalid" : "forbidden");
        const share: DriveShareView = {
          id: id("shr_new"),
          kind: to.kind,
          ref: to.kind === "team" || to.kind === "person" || to.kind === "agent" ? to.id : to.kind === "workspace" ? "org_northwind" : null,
          // A person is named from the members list, as the worker names them (toDriveShare in worker/shapes.ts).
          name: to.kind === "workspace" ? (scenario === "org" ? "Northwind" : "Personal") : to.kind === "person" ? (MEMBERS.find((m) => m.id === to.id)?.name ?? "Former member") : null,
          role,
          expiresAt: to.kind === "link" ? new Date(FAKE_NOW + to.days * 86_400_000).toISOString() : options?.expiresAt??null,
        };
        n.shares = [...n.shares, share];
        if (to.kind === "link" && n.item.kind === "folder") {
          const token = "dfv_" + share.id.slice(4).padEnd(32, "0");
          views.set(token, { share: share.id, folder: fid, expiresAt: share.expiresAt! });
          return { share, linkUrl: "https://app.example.com/r/" + token };
        }
        return { share, linkUrl: to.kind === "link" ? (role === "editor" ? `https://app.example.com/r/dle_${share.id.slice(4).padEnd(32, "0")}` : `https://drive.example.com/l/dlk_${share.id.slice(4)}`) : null };
      }),
    driveUnshare: (sid: string) =>
      wait(() => {
        for (const n of nodes.values()) n.shares = n.shares.filter((x) => x.id !== sid);
        for (const [t, r] of requests) if (r.share === sid) {
          closedRequests.set(t,r);
          requests.delete(t);
          for(const [id,row] of sent)if(row.token===t&&!row.done)sent.delete(id);
        }
        for (const [t, r] of views) if (r.share === sid) views.delete(t);
      }),
    driveRequestFiles: (fid: string, input: { days: number; note?: string; maxFiles?:number; maxBytes?:number }) =>
      wait(() => {
        const n = need(fid);
        if (n.item.kind !== "folder" || ![1, 7, 30].includes(input.days) || (input.note?.length ?? 0) > 200) throw new ClientError("invalid");
        const expiresAt = new Date(FAKE_NOW + input.days * 86_400_000).toISOString();
        const share: DriveShareView = { id: id("shr_req"), kind: "link", ref: null, name: null, role: "upload", expiresAt };
        const token = `dfr_${share.id.slice(4).padEnd(32, "0")}`;
        const maxFiles=input.maxFiles??100,maxBytes=input.maxBytes??1024**3;
        if(!Number.isSafeInteger(maxFiles)||!Number.isSafeInteger(maxBytes)||maxFiles<1||maxBytes<1||maxFiles>1000||maxBytes>10*1024**3)throw new ClientError("invalid");
        requests.set(token, { share: share.id, folder: fid, note: input.note?.trim() || null, expiresAt,maxFiles,maxBytes,created:clock() });
        n.shares = [...n.shares, share];
        return { share, linkUrl: `https://app.example.com/r/${token}` };
      }),
    folderLink: (token: string, folder?: string) => wait(() => {
      const view = views.get(token);
      if (!view) throw new ClientError("not_found");
      const current = need(folder ?? view.folder);
      if (current.item.kind !== "folder" || hidden(current)) throw new ClientError("not_found");
      const path = [];
      for (let row = current; ;) {
        path.unshift({ id: row.item.id, name: row.item.name });
        if (row.item.id === view.folder) break;
        if (!row.parent) throw new ClientError("not_found");
        row = need(row.parent);
      }
      const items = [...nodes.values()].filter(n => n.parent === current.item.id && !hidden(n)).map(({ item, current }) => item.kind === "folder"
        ? { id: item.id, name: item.name, kind: "folder" as const }
        : { id: item.id, name: item.name, kind: "file" as const, bytes: item.sizeBytes ?? 0, versionId: current ?? "", mediaType: item.mediaType ?? MEDIA[item.kind] });
      return { path, items, expiresAt: view.expiresAt };
    }),
    fileRequest: (token: string) =>
      wait(() => {
        const r = requests.get(token);
        const folder = r ? nodes.get(r.folder) : undefined;
        if (!r || !folder || hidden(folder)) throw new ClientError("not_found");
        return { folder: folder.item.name, note: r.note, expiresAt: r.expiresAt };
      }),
    requestStartUpload: (token: string, input: { name: string; bytes: number; mediaType?: string }) =>
      wait(() => {
        const r=requests.get(token);
        if(!r||hidden(need(r.folder)))throw new ClientError("not_found");
        if (!Number.isSafeInteger(input.bytes)||input.bytes<0) throw new ClientError("invalid");
        if (input.bytes > 5 * 1024 ** 3) throw new ClientError("too_large");
        const {request}=receiptsFor(token,r);
        if(!request.remainingFiles||request.remainingBytes<input.bytes)throw new ClientError("full");
        const name = valid(input.name);
        const partBytes = 8 * 1024 * 1024;
        const parts = Math.max(1, Math.ceil(input.bytes / partBytes));
        const handle = id("req_");
        sent.set(handle, { token, name, bytes: input.bytes, parts, received: new Set(), done: false });
        return { handle, parts, partBytes };
      }),
    requestSendPart: (token: string, handle: string, n: number) =>
      wait(() => {
        const u = sent.get(handle);
        if (!u || u.token !== token || u.done || !requests.has(token)) throw new ClientError("not_found");
        if (n < 1 || n > u.parts) throw new ClientError("invalid");
        u.received.add(n);
      }),
    requestUploadStatus: (token: string, handle: string) =>
      wait(() => {
        const u = sent.get(handle);
        if (!u || u.token !== token || !requests.has(token)) throw new ClientError("not_found");
        return { state: u.done ? ("completed" as const) : ("open" as const), received: u.done ? [] : [...u.received].sort((a, b) => a - b) };
      }),
    requestFinishUpload: (token: string, handle: string) =>
      wait(() => {
        const u = sent.get(handle);
        const r = requests.get(token);
        if (!u || u.token !== token || !r) throw new ClientError("not_found");
        if (!u.done) {
          if (u.received.size !== u.parts) throw new ClientError("conflict");
          u.done = true;
          const at = clock();
          const fid = id("fl_req");
          u.at=at;u.file=fid;
          const vid = id("ver_req");
          nodes.set(fid, {
            item: { id: fid, urn: `urn:admetos:drive:file:${fid}` as DriveItem["urn"], name: u.name, kind: kindOf(u.name, ""), sizeBytes: u.bytes, app: "drive", updatedAt: at, by: { kind: "link", name: null } },
            parent: r.folder,
            space: need(r.folder).space,
            trashedAt: null,
            versions: [{ id: vid, version: 1, bytes: u.bytes, at }],
            current: vid,
            shares: [],
          });
        }
        return { name: u.name, bytes: u.bytes, blocked: false };
      }),
    requestAbortUpload: (token: string, handle: string) =>
      wait(() => {
        if (sent.get(handle)?.token === token && !sent.get(handle)?.done) sent.delete(handle);
      }),
  };
}

type A = [min: number, action: string, kind: AuditEntry["actor"]["kind"], name: string | null, target: string | null, ok: boolean, trace: string | null];
/** The audit trail: sign-ins, grants, held and refused calls, connections, budget changes, many pages of it. */
function auditFor(scenario: Scenario): AuditEntry[] {
  const base: A[] = [
    [3, "call.held", "agent", "Harbor", "apr_01jq8x2m4n6p8r0t2v4x6z8b0e", true, "7d1e3b9a2c4f4e8d9a0b1c2d3e4f5a6b"],
    [6, "call.held", "agent", "Scout", "apr_01jq8x2m4n6p8r0t2v4x6z8b0c", true, "0af7651916cd43dd8448eb211c80319c"],
    [18, "call.held", "agent", "Atlas", "apr_01jq8x2m4n6p8r0t2v4x6z8b0f", true, "a1b2c3d4e5f60718293a4b5c6d7e8f90"],
    [33, "connection.connected", "user", ME.name, "con_01github", true, null],
    [41, "call.held", "agent", "Ledger", "apr_01jq8x2m4n6p8r0t2v4x6z8b0d", true, null],
    [60 * 2, "budget.changed", "user", "Ben Ito", "bdg_close_dec", true, null],
    [60 * 3 - 20, "call.held", "agent", "Quarterly revenue reconciliation and close assistant", "apr_01jq8x2m4n6p8r0t2v4x6z8b0g", true, null],
    [60 * 3, "budget.exceeded", "system", null, "agt_09close", false, null],
    [60 * 11, "call.executed", "agent", "Atlas", "apr_01jq8w9a6", true, "9f8e7d6c5b4a39281706f5e4d3c2b1a0"],
    [60 * 26, "call.denied", "agent", "Relay", "pay_118", false, "5c2a9d3e81f04b7a9e1d6c4b3a2f1e0d"],
    [60 * 26 - 1, "agent.paused", "system", null, "agt_03relay", true, null],
    [60 * 27, "sign_in", "user", ME.name, null, true, null],
    [60 * 48, "mandate.granted", "user", ME.name, "mdt_02", true, null],
    [60 * 50, "call.refused", "operator", "Govern", "apr_01jq8w9a7", false, null],
    [60 * 50 - 2, "agent.paused", "user", "Ben Ito", "agt_13sable", true, null],
    [60 * 24 * 2, "connection.failed", "system", null, "con_04vercel", false, null],
    [60 * 24 * 2 + 30, "call.failed", "agent", "Tide", "apr_01jq8w9a4", false, "c0ffee00c0ffee00c0ffee00c0ffee00"],
    [60 * 24 * 3, "mandate.revoked", "user", ME.name, "mdt_06", true, null],
    [60 * 24 * 4, "member.invited", "user", "Ben Ito", "dev@example.com", true, null],
    [60 * 24 * 4 + 5, "sign_in", "anonymous", null, null, false, null],
  ];
  const out: A[] = [...base];
  for (let i = 0; i < 40; i++) out.push([60 * 24 * 5 + i * 97, i % 3 ? "call.allowed" : "sign_in", i % 3 ? "agent" : "user", i % 3 ? ["Scout", "Atlas", "Ledger", "Tide"][i % 4]! : ME.name, i % 3 ? `run_${900 - i}` : null, true, null]);
  const people = new Set(scenario === "org" ? ["Ben Ito", "Cleo Park", "Dev Raman", ME.name] : [ME.name]);
  const mine = new Set(agentsFor(scenario).map((a) => a.name));
  return out
    .filter(([, , kind, name]) => (kind === "user" ? people.has(name!) : kind === "agent" ? mine.has(name!) : true))
    .sort((x, y) => x[0] - y[0])
    .map(([min, action, kind, name, target, ok, trace], i) => ({ seq: 1100 - i, at: ago(min), action, actor: { kind, name }, target, ok, traceId: trace }));
}

const RUNS: AgentRun[] = [
  { id: "run_5", title: "Reply to new leads", startedAt: ago(4), endedAt: null, outcome: "running", app: "scalar", traceId: "4bf92f3577b34da6a3ce929d0e0e4736" },
  { id: "run_4", title: "Send Q4 follow-ups", startedAt: ago(7), endedAt: null, outcome: "held", app: "scalar", traceId: "0af7651916cd43dd8448eb211c80319c" },
  { id: "run_3", title: "Enrich 30 contacts", startedAt: ago(60 * 5), endedAt: ago(60 * 5 - 12), outcome: "succeeded", app: "scalar", traceId: null },
  { id: "run_2", title: "Book demo with Acme", startedAt: ago(60 * 24), endedAt: ago(60 * 24 - 3), outcome: "failed", app: "scalar", traceId: "5c2a9d3e81f04b7a9e1d6c4b3a2f1e0d" },
];

/** `fail`: every call refuses. A function is asked at each call, so a preview can arm failures after its first screen loads. */
export function fakeClient(scenario: Scenario = "solo", opts: { latencyMs?: number; fail?: boolean | (() => boolean) } = {}): AdmetosClient {
  let agents = agentsFor(scenario);
  let approvals = approvalsFor(scenario);
  const roster = new Set(agentsFor(scenario).map((a) => a.id));
  let mandates = scenario === "new" ? [] : MANDATES.filter((m) => roster.has(m.agent.id)).map((m) => ({ ...m }));
  const chats = new Map<string, ChatMessage[]>();
  // C0OLDTEAM was chosen, then left: still selected, no longer readable, and listed by no page.
  let slackChoice = { selected: ["C0PRODUCT", "C0INCIDNT", "C0OLDTEAM"], readable: ["C0PRODUCT", "C0INCIDNT"], revision: 3 };
  const wait = <T>(value: () => T): Promise<T> =>
    new Promise((resolve, reject) => {
      const run = () => {
        if (typeof opts.fail === "function" ? opts.fail() : opts.fail) return reject(new ClientError("unavailable"));
        try {
          resolve(value());
        } catch (e) {
          reject(e);
        }
      };
      if (opts.latencyMs) setTimeout(run, opts.latencyMs);
      else queueMicrotask(run);
    });
  const here = scenario === "org" ? team : personal;
  let setupState: SetupState =
    scenario === "new"
      ? { done: false, workspaceName: here.name, products: [], agent: null, client: null, invited: 0, mcpUrl: `https://mcp.admetos.org/${here.slug}` }
      : { done: true, workspaceName: here.name, products: scenario === "org" ? ["operate", "podium", "govern", "symbolic", "pipes", "stored", "scalar"] : ["operate", "govern", "symbolic", "pipes"], agent: { id: "agt_01scout", name: "Scout", orb: 0 }, client: "claude", invited: scenario === "org" ? 3 : 0, mcpUrl: `https://mcp.admetos.org/${here.slug}` };
  const setups = new Map<string, { state: SetupState; ledger: SetupLedgerEntry[] }>();
  const viewer = (): Viewer => {
    const workspace = { ...here, name: setupState.workspaceName };
    return { person: ME, workspace, workspaces: scenario === "org" ? [workspace, personal] : [workspace] };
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
    fileWorkspaces: (linked = true) => wait(() => {
      const { workspace, workspaces } = viewer();
      return { workspace, workspaces: linked ? workspaces : [workspace] };
    }),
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
    setAgentColor: (id, orb) =>
      wait(() => {
        if (!agents.some((a) => a.id === id)) throw new ClientError("not_found");
        agents = agents.map((a) => {
          if (a.id !== id) return a;
          const { orb: _was, ...rest } = a;
          return orb === null ? rest : { ...rest, orb };
        });
        return { orb };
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
    slackChannels: (id, cursor) =>
      wait(() => {
        if (!connectionsFor(scenario).some((c) => c.id === id && c.toolkit === "slack" && c.owner === "me" && c.status === "active")) throw new ClientError("not_found");
        const start = cursor ? Number(cursor) : 0;
        const end = start + 5;
        const chosen = new Set(slackChoice.selected);
        return { ...slackChoice, channels: SLACK_CHANNELS.slice(start, end).map((c) => ({ ...c, selected: chosen.has(c.id) })), next: end < SLACK_CHANNELS.length ? String(end) : null };
      }),
    chooseSlackChannels: (id, channels, revision) =>
      wait(() => {
        if (!connectionsFor(scenario).some((c) => c.id === id && c.toolkit === "slack" && c.owner === "me" && c.status === "active")) throw new ClientError("not_found");
        if (revision !== slackChoice.revision) throw new ClientError("conflict");
        // Dropping is always allowed and a kept channel stays as it was; only an added one must be readable now.
        const added = channels.filter((ch) => !slackChoice.selected.includes(ch));
        if (channels.length > 200 || added.some((ch) => !SLACK_CHANNELS.some((c) => c.id === ch))) throw new ClientError("invalid");
        const selected = [...new Set(channels)];
        slackChoice = { selected, readable: selected.filter((ch) => slackChoice.readable.includes(ch) || added.includes(ch)), revision: revision + 1 };
        return { ...slackChoice };
      }),
    cards: () =>
      wait((): Card[] =>
        scenario === "new"
          ? []
          : [
              { id: "card_1", brand: "Visa", last4: "4242", expires: "08/29", grants: [{ agent: { id: "agt_01scout", name: "Scout" }, perPaymentMicros: usd(20), perPeriodMicros: usd(100), usedMicros: usd(36), period: "month" }] },
              { id: "card_2", brand: "Mastercard", last4: "0005", expires: "02/28", grants: [] },
              ...(scenario === "org"
                ? [
                    {
                      id: "card_3",
                      brand: "American Express",
                      last4: "1009",
                      expires: "01/27",
                      grants: [
                        { agent: { id: "agt_09close", name: "Quarterly revenue reconciliation and close assistant" }, perPaymentMicros: usd(50), perPeriodMicros: usd(2000), usedMicros: usd(1964.2), period: "month" as const },
                        { agent: { id: "agt_03relay", name: "Relay" }, perPaymentMicros: usd(50), perPeriodMicros: usd(200), usedMicros: usd(0), period: "week" as const },
                      ],
                    },
                  ]
                : []),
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
    audit: (cursor) => wait(() => page(scenario === "new" ? auditFor(scenario).slice(-1) : auditFor(scenario), cursor, 25)),
    members: () => wait(() => (scenario === "org" ? { members: MEMBERS, teams: TEAMS } : { members: [{ ...MEMBERS[0]!, role: "owner" as const, teams: [] }], teams: [] })),
    ...fakeDrive(scenario, wait),
    chat: (agentId) => wait(() => chats.get(agentId) ?? seedFor(agentId, scenario)),
    setup: () => wait(() => setupState),
    saveSetup: (input, key) =>
      wait(() => {
        const seen = setups.get(key);
        if (seen) return seen;
        let agent = setupState.agent;
        if (input.agent && !agent) {
          const id = `agt_01${input.agent.name.toLowerCase().replace(/[^a-z0-9]/g, "").slice(0, 16) || "agent"}`;
          agent = { id, name: input.agent.name, orb: input.agent.orb };
          agents = [{ id, name: input.agent.name, home: { kind: "govern", app: "govern", label: "Govern" }, mode: "always_on", state: "idle", doing: null, focus: null, lastActiveAt: null, owner: { id: ME.id, name: ME.name }, spendMicros: 0, budgetMicros: null, callsToday: 0, asked30d: 0, scorecard: null, mandates: 0, orb: input.agent.orb }, ...agents];
        }
        setupState = { ...setupState, done: true, workspaceName: input.workspaceName, products: [...new Set([...setupState.products, ...input.products])], agent, client: input.client ?? setupState.client, invited: setupState.invited + input.invites.length };
        const out = { state: setupState, ledger: setupLedger(input, setupState) };
        setups.set(key, out);
        return out;
      }),
    send: (agentId, text) =>
      wait(() => {
        const before = chats.get(agentId) ?? seedFor(agentId, scenario);
        const n = before.length;
        const next = [...before, { id: `m${n}`, from: "person" as const, text, at: new Date(FAKE_NOW).toISOString() }, { id: `m${n + 1}`, from: "agent" as const, text: "On it. I will post what I find here.", at: new Date(FAKE_NOW).toISOString() }];
        chats.set(agentId, next);
        return next;
      }),
  };
}

function seedFor(agentId: string, scenario: Scenario): ChatMessage[] {
  if (scenario === "new") return [];
  if (agentId === "agt_01scout") return seedChat();
  if (agentId === "agt_09close" && scenario === "org") return longChat();
  return [];
}

/** Worst case: a long thread, a long unbroken string, a decided ask, and an ask this app cannot draw. */
function longChat(): ChatMessage[] {
  const t: [ChatMessage["from"], string, number, ChatMessage["ui"]?][] = [
    ["person", "Can you reconcile the November Stripe payouts against open invoices before Friday?", 60 * 26],
    ["agent", "Yes. I will match each payout to its invoices by amount, date and customer, and list anything I cannot match.", 60 * 26 - 1],
    ["agent", "Done with the first pass. 1,204 of 1,240 payouts match exactly. 31 match within a cent of rounding. 5 do not match anything.", 60 * 4],
    ["person", "What are the five?", 60 * 3 + 30],
    [
      "agent",
      "Two are refunds booked against the wrong month, one is a duplicate payout Stripe already reversed, and two belong to a customer whose invoices are in another workspace. Details are in the export: https://drive.example.com/northwind/billing/reconciliation/2026-11/unmatched-payouts-with-candidate-invoices-and-notes.csv",
      60 * 3 + 20,
    ],
    ["person", "Book the refunds in October and leave the other workspace alone.", 60 * 3 + 5],
    ["agent", "I can move the two refunds, but closing November needs a person: it locks the month for everyone.", 60 * 3, { type: "genui", v: 1, program: 'root = Card([a])\na = Approval("apr_01jq8x2m4n6p8r0t2v4x6z8b0g")' }],
    ["agent", "Earlier I also asked to export the ledger to the accountant's portal. That ask has since closed.", 60 * 2, { type: "genui", v: 1, program: 'root = Card([a])\na = Approval("apr_missing_or_closed")' }],
    ["agent", "Supercalifragilisticexpialidocious_reconciliation_identifier_without_any_spaces_0123456789", 30],
  ];
  return t.map(([from, text, min, ui], i) => ({ id: `lc${i}`, from, text, at: ago(min), ...(ui ? { ui } : {}) }));
}

function seedChat(): ChatMessage[] {
  return [
    { id: "m0", from: "person", text: "Which leads from the trade show have not replied?", at: ago(20) },
    { id: "m1", from: "agent", text: "Twelve have not replied in five days. Nine opened the first email. I drafted a short follow-up for all twelve and need your approval to send.", at: ago(19), ui: { type: "genui", v: 1, program: 'root = Card([a])\na = Approval("apr_01jq8x2m4n6p8r0t2v4x6z8b0c")' } },
  ];
}
