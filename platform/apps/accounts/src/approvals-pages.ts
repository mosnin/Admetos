import type { ApprovalState } from "@admetos/contracts";
import { AUTONOMY_PERIODS, type AutonomyReport, type DecisionDetail, type DecisionsRead, type LoggedDecision } from "./autonomy.js";
import { esc, page } from "./pages.js";
import { at, bars, callout, emptyState, facts, group, kpis, row, rows, section, segmented, span, stateWord, timeline, view, type Tone } from "./ui.js";

/**
 * The approvals console and decision detail (specs/console.md, "Approvals"):
 * what the workspace's agents are waiting on a person for, why, and where to
 * answer. Rows come from the gateway's decision log (apps/mcp/src/decisions.ts);
 * the votes so far from Govern, through the gateway. Accounts decides nothing
 * here: a person answers where ADR 0026 counts answers (Govern, and the Inbox
 * task Operate made), and this page links there.
 */

/** Names for what a row only knows by id. */
export interface DecisionNames {
  agents: ReadonlyMap<string, string>;
  people: ReadonlyMap<string, string>;
  apps: ReadonlyMap<string, string>;
}

/** Why the decision point held or refused a call, in a person's words. */
const REASON: Record<string, string> = {
  "floor.agent_production_write": "Agents never write to production",
  "floor.irreversible_two_agents": "It cannot be undone, so two others must agree",
  "floor.sensitive_human_approval": "It touches sign-in, billing or secrets, so a person must agree",
  "taint.untrusted_input": "The agent just read something from outside, so a person must agree",
  "mandate.applied": "A mandate covered it",
  "mandate.unusable": "The mandate it named does not cover it",
  "principal.inactive": "The agent is paused or revoked",
  "principal.unknown": "Govern does not know this agent",
  "policy.denied": "A workspace policy refuses it",
  "policy.requires_approval": "A workspace policy asks for approval",
  "policy.allowed": "Nothing restricts it",
  "policy.unavailable": "No decision could be had, so it was refused",
};
export const reasonText = (code: string) => REASON[code] ?? code;

const EFFECT: Record<string, string> = { read: "Reads", write: "Changes a record", destructive: "Deletes", external: "Reaches outside the workspace" };

/** Why a held call ended without running. */
const ENDED: Record<string, { word: string; tone: Tone }> = {
  denied: { word: "Refused", tone: "bad" },
  expired: { word: "Lapsed", tone: "neutral" },
  unavailable: { word: "Not asked", tone: "warn" },
  policy_denied: { word: "Policy changed", tone: "bad" },
  policy_changed: { word: "Policy changed", tone: "warn" },
  mismatch: { word: "Arguments changed", tone: "bad" },
  unknown: { word: "Not found at Govern", tone: "warn" },
  app_unavailable: { word: "App removed", tone: "warn" },
  interrupted: { word: "Interrupted", tone: "warn" },
};

/** Where a logged decision stands, as one word and a tone. */
export function standing(d: LoggedDecision, now: number): { word: string; tone: Tone } {
  if (d.decision === "deny") return { word: "Denied", tone: "bad" };
  if (d.decision === "unavailable") return { word: "No decision", tone: "warn" };
  if (!d.handle) return { word: "Not held", tone: "warn" };
  switch (d.status) {
    case "running":
      return { word: "Running", tone: "accent" };
    case "ran":
      return { word: "Ran", tone: "good" };
    case "failed":
      return { word: "Failed", tone: "bad" };
    case "ended":
      return ENDED[d.endReason ?? ""] ?? { word: "Not run", tone: "neutral" };
    default:
      return d.expiresAt && Date.parse(d.expiresAt) <= now ? { word: "Lapsed", tone: "neutral" } : { word: "Waiting", tone: "warn" };
  }
}

/** Waiting for a person right now. */
export const isWaiting = (d: LoggedDecision, now: number) => d.decision === "require_approval" && Boolean(d.handle) && (d.status === "held" || d.status === undefined) && (!d.expiresAt || Date.parse(d.expiresAt) > now);

const who = (d: LoggedDecision, n: DecisionNames) =>
  d.principal.kind === "agent" ? (n.agents.get(d.principal.id) ?? "Removed agent") : (n.people.get(d.principal.id) ?? "A person, through an MCP client");
const appName = (id: string, n: DecisionNames) => n.apps.get(id) ?? id;

/** "2 approvals from people, an admin among them, not the requester". */
export function needs(d: Pick<LoggedDecision, "obligations">): string {
  if (!d.obligations.length) return "Nothing";
  return d.obligations
    .map((o) => {
      const whom = o.approvers.includes("agent") ? (o.count === 1 ? "person or agent" : "people or agents") : o.count === 1 ? "person" : "people";
      const parts = [`${o.count} ${whom}`];
      if (o.role === "admin") parts.push("admins");
      if (o.team) parts.push(`in team ${o.team}`);
      return parts.join(", ");
    })
    .join("; ")
    .concat(", not the one who asked");
}

function differentApproval(d: LoggedDecision, state: ApprovalState | null | undefined) {
  return !!state && (state.argumentsHash !== d.argumentsHash || state.handle !== d.handle || state.orgId !== d.orgId);
}

/** What the tool declares, in words. */
function doesWhat(d: LoggedDecision): string {
  const a = d.action;
  return [EFFECT[a.effect] ?? a.effect, a.irreversible ? "cannot be undone" : "", ...a.areas.map((x) => `touches ${x}`), a.environment ? `in ${a.environment}` : "", a.declared ? "" : "the app does not declare this tool"]
    .filter(Boolean)
    .join(", ");
}

/** The record the call named, opened through the shared link resolver. */
const target = (d: LoggedDecision) => (d.action.target ? `<a href="/l/${encodeURIComponent(d.action.target)}"><code>${esc(d.action.target)}</code></a>` : "");

/** The facts every view of one decision shows. */
function decisionFacts(d: LoggedDecision, n: DecisionNames): string {
  const reasons = d.reasons.map((r) => `${esc(reasonText(r.code))}${r.policy ? ` <small>${esc(r.policy)}</small>` : ""}`).join("<br>");
  return facts(
    [
      { label: "Asked by", valueHtml: `${esc(who(d, n))}${d.principal.kind === "agent" ? ` <small>Agent</small>` : ""}` },
      { label: "Tool", valueHtml: `<code>${esc(d.tool)}</code> in ${esc(appName(d.app, n))}` },
      { label: "What it does", valueHtml: esc(doesWhat(d)) },
      ...(d.action.target ? [{ label: "Record", valueHtml: target(d) }] : []),
      { label: d.decision === "deny" ? "Why refused" : d.decision === "unavailable" ? "Why refused" : "Why held", valueHtml: reasons || "No reason given" },
      ...(d.decision === "require_approval" ? [{ label: "Needs", valueHtml: esc(needs(d)) }] : []),
      { label: "Arguments", valueHtml: `<details><summary>Review fingerprint</summary><p>Compare this value in Govern before deciding.</p><code>${esc(d.argumentsHash)}</code></details>` },
      { label: "Trace", valueHtml: `<code class="trace">${esc(d.traceId)}</code>` },
    ],
    "The call",
  );
}

/** The answers so far, from Govern. */
function votes(state: ApprovalState | null | undefined, n: DecisionNames): string {
  if (state === undefined) return `<p>Govern could not be asked who has answered.</p>`;
  if (state === null) return `<p>Govern has no record of this call.</p>`;
  if (!state.votes.length) return `<p>Nobody has answered yet.</p>`;
  return rows(
    state.votes
      .map((v) =>
        row({
          title: v.principal.kind === "agent" ? (n.agents.get(v.principal.id) ?? "An agent") : (n.people.get(v.principal.id) ?? "A person"),
          metaHtml: [esc(v.principal.role), at(v.at)],
          valueHtml: stateWord(v.decision === "approve" ? "Approved" : "Refused", v.decision === "approve" ? "good" : "bad"),
        }),
      )
      .join(""),
    "Answers",
  );
}

/** What happened to the call, in order. */
function story(d: LoggedDecision, state: ApprovalState | null | undefined, now: number, n: DecisionNames): string {
  const s = standing(d, now);
  if (differentApproval(d, state)) state = undefined;
  const steps: Parameters<typeof timeline>[0][number][] = [
    { title: `${who(d, n)} asked to run ${d.tool}`, timeHtml: at(d.at) },
    {
      title: d.decision === "require_approval" ? "Held for approval" : d.decision === "deny" ? "Refused by policy" : "Refused, no decision could be had",
      detailHtml: esc(d.reasons.map((r) => reasonText(r.code)).join(". ")),
      tone: d.decision === "require_approval" ? "warn" : "bad",
      timeHtml: at(d.at),
    },
  ];
  for (const v of state?.votes ?? [])
    steps.push({
      title: `${v.principal.kind === "agent" ? (n.agents.get(v.principal.id) ?? "An agent") : (n.people.get(v.principal.id) ?? "A person")} ${v.decision === "approve" ? "approved" : "refused"}`,
      timeHtml: at(v.at),
      tone: v.decision === "approve" ? "good" : "bad",
    });
  if (state?.status === "approved" && d.status === "held") steps.push({ title: "Approved, waiting for the agent to run it", tone: "good", ...(state.decidedAt ? { timeHtml: at(state.decidedAt) } : {}) });
  if (d.decision === "require_approval" && d.status !== "held" && s.word !== "Waiting")
    steps.push({ title: s.word, tone: s.tone, ...(d.endedAt ? { timeHtml: at(d.endedAt) } : {}) });
  if (isWaiting(d, now) && d.expiresAt) steps.push({ title: `Lapses unless answered`, timeHtml: at(d.expiresAt), detailHtml: `in ${esc(span(Date.parse(d.expiresAt) - now))}` });
  return timeline(steps, "What happened");
}

const URN = (handle: string) => `urn:admetos:govern:call_approval:${handle}`;

/** The decision pane: what answering does, and where. */
function decidePane(d: LoggedDecision | undefined, state: ApprovalState | null | undefined, now: number, n: DecisionNames, report: AutonomyReport | undefined, available: boolean): string {
  if (!d) {
    const a = report?.approvals;
    const body = a
      ? kpis([
          { label: "Median answer", value: a.median ?? "None yet", note: `${report!.days} days` },
          { label: "Lapsed", value: String(a.lapsed), note: `of ${a.answered + a.lapsed} asked`, ...(a.lapsed ? { tone: "warn" as const } : {}) },
        ])
      : "";
    return `<div class="ui-pane ui-pane-decide">${section("Response times", body || `<p>Open a call to answer it.</p>`)}</div>`;
  }
  const s = standing(d, now);
  if (!isWaiting(d, now) || !d.handle) {
    return `<div class="ui-pane ui-pane-decide">${section("Decision", `<div class="ui-decide">${stateWord(s.word, s.tone)}${d.decision === "require_approval" ? "" : `<p>Nothing ran.</p>`}</div>`)}</div>`;
  }
  const mismatch = differentApproval(d, state);
  const approved = !mismatch && state?.status === "approved";
  const finished = state && state.status !== "pending" && !approved;
  const expiry = d.expiresAt || state?.expiresAt;
  const deadline = expiry ? Date.parse(expiry) : 0;
  const remaining = deadline > now ? `Lapses in ${span(deadline - now)}` : "Held";
  const agent = who(d, n);
  const next = mismatch ? callout("The approval details do not match this request. Refresh before taking any action.", "bad")
    : approved ? `${stateWord("Approved", "good")}<p>${esc(agent)} can now request execution. The gateway rechecks access first.</p>`
    : finished ? stateWord("Govern · " + state.status, state.status === "executed" ? "good" : "bad")
    : state === null ? `<p>This request has no active record in Govern.</p>`
    : !available ? `<p>Govern’s review page is unavailable. Ask your workspace administrator to check the Govern registration.</p>`
    : `${stateWord(remaining, "warn")}
       <p>Review the exact inputs in Govern. Approval covers one call to <code>${esc(d.tool)}</code>. Refusing ends the request.</p>
       <a class="ui-btn orbit-button" data-primary href="/l/${encodeURIComponent(URN(d.handle))}">Answer in Govern</a>`;
  return `<div class="ui-pane ui-pane-decide">${section(
    "Decision",
    `<div class="ui-decide">
${next}
</div>`,
  )}${mismatch ? "" : section("Answers so far", votes(state, n))}</div>`;
}

/**
 * The queue: three panes on a wide screen (queue, the call, the decision),
 * one at a time on a phone, where opening a call is its own page.
 */
export function approvalsPage(opts: {
  org: { slug: string; name: string };
  connected: boolean;
  reviewAvailable?: boolean;
  queue: DecisionsRead;
  /** Held calls that ended lately, newest first. */
  recent: LoggedDecision[];
  selected?: DecisionDetail | "unavailable" | "missing";
  report?: AutonomyReport;
  names: DecisionNames;
  now: number;
}): Response {
  const base = `/orgs/${encodeURIComponent(opts.org.slug)}`;
  const { now, names } = opts;
  const waiting = "rows" in opts.queue ? opts.queue.rows.filter((d) => isWaiting(d, now)).sort((a, b) => (a.at < b.at ? -1 : 1)) : [];
  const sel = opts.selected && typeof opts.selected === "object" ? opts.selected : undefined;
  const selId = sel?.record.handle;
  const queueRow = (d: LoggedDecision) => {
    const s = standing(d, now);
    const left = d.expiresAt ? Date.parse(d.expiresAt) - now : undefined;
    const urgent = left !== undefined && left < 2 * 3_600_000 && isWaiting(d, now);
    return row({
      title: `${d.tool} in ${appName(d.app, names)}`,
      href: `${base}/approvals/${encodeURIComponent(d.handle!)}`,
      selected: d.handle === selId,
      metaHtml: [esc(who(d, names)), isWaiting(d, now) ? `waiting ${esc(span(now - Date.parse(d.at)))}` : at(d.endedAt ?? d.at)],
      valueHtml: isWaiting(d, now) ? stateWord(urgent ? `${span(left!)} left` : `${d.obligations.reduce((m, o) => Math.max(m, o.count), 1)} to answer`, urgent ? "bad" : "warn") : stateWord(s.word, s.tone),
    });
  };
  let queue: string;
  if (!opts.connected) queue = emptyState("The gateway is not connected to this console.");
  else if ("notLogged" in opts.queue) queue = emptyState("This gateway keeps no decision log yet.");
  else if ("unavailable" in opts.queue) queue = callout("Held calls are unavailable right now.", "bad");
  else
    queue =
      (waiting.length ? group({ label: "Waiting", count: waiting.length, rowsHtml: waiting.map(queueRow).join(""), tone: "warn" }) : emptyState("Nothing is waiting on a person.")) +
      (opts.recent.length ? group({ label: "Answered lately", count: opts.recent.length, open: !waiting.length || opts.recent.some((r) => r.handle === selId), rowsHtml: opts.recent.map(queueRow).join("") }) : "");

  let middle: string;
  if (opts.selected === "unavailable") middle = callout("This call is unavailable right now.", "bad");
  else if (opts.selected === "missing") middle = emptyState("No held call by that name in this workspace.");
  else if (sel) middle = section("The call", decisionFacts(sel.record, names)) + section("What happened", story(sel.record, sel.approval, now, names));
  else middle = waiting.length ? emptyState("Open a call to see what it asks and why it was held.") : "";

  const oldest = waiting[0];
  const answer = !opts.connected || !("rows" in opts.queue)
    ? undefined
    : waiting.length
      ? `${waiting.length} waiting, the oldest for ${span(now - Date.parse(oldest!.at))}${opts.report?.approvals.median ? `. Median answer ${opts.report.approvals.median}` : ""}`
      : "Nothing is waiting on a person";
  const panes = `<div class="ui-panes"${opts.selected ? " data-selected" : ""}>
<div class="ui-pane ui-pane-queue">${queue}</div>
<div class="ui-pane ui-pane-evidence">${middle}</div>
${decidePane(sel?.record, sel?.approval, now, names, opts.report, opts.reviewAvailable === true)}
</div>`;
  return page(
    sel ? `${sel.record.tool} held for approval` : `${opts.org.name} approvals`,
    view({
      title: "Approvals",
      ...(answer ? { answer } : {}),
      back: opts.selected ? { href: `${base}/approvals`, label: "Approvals" } : { href: base, label: opts.org.name },
      actionHtml: `<div class="account-choices">
        <a href="/mcp-permissions?org=${encodeURIComponent(opts.org.slug)}">Permissions</a>
        <a class="ui-btn orbit-button" href="${esc(base)}/approvals${selId ? "/" + encodeURIComponent(selId) : ""}">Refresh</a>
      </div>`,
      bodyHtml: panes,
      wide: true,
    }),
    opts.selected === "missing" ? 404 : 200,
    { layout: "console" },
  );
}

/** One decision, explained: the request, the policy, the outcome (component 33). */
export function decisionPage(opts: { org: { slug: string; name: string }; detail: DecisionDetail; names: DecisionNames; now: number }): Response {
  const base = `/orgs/${encodeURIComponent(opts.org.slug)}`;
  const d = opts.detail.record;
  const s = standing(d, opts.now);
  const held = d.handle ? `<a class="ui-btn orbit-button" href="${esc(base)}/approvals/${encodeURIComponent(d.handle)}">${isWaiting(d, opts.now) ? "Open in approvals" : "See the approval"}</a>` : "";
  return page(
    `${d.tool} decision`,
    view({
      title: `${d.tool} in ${appName(d.app, opts.names)}`,
      answer: `${s.word}. ${reasonText(d.reasons[0]?.code ?? "")}`,
      back: { href: `${base}/autonomy`, label: "Autonomy" },
      ...(held ? { actionHtml: held } : {}),
      bodyHtml: section("What happened", story(d, opts.detail.approval, opts.now, opts.names)) + section("The call", decisionFacts(d, opts.names)),
    }),
    200,
    { layout: "console" },
  );
}

/** The Autonomy page's recent decisions, grouped by UTC day, newest first. */
export function recentDecisions(list: readonly LoggedDecision[], base: string, names: DecisionNames, now: number): string {
  const byDay = new Map<string, LoggedDecision[]>();
  for (const d of list) {
    const day = d.at.slice(0, 10);
    byDay.set(day, [...(byDay.get(day) ?? []), d]);
  }
  return [...byDay]
    .map(([day, ds], i) =>
      group({
        label: day,
        count: ds.length,
        open: i < 2,
        rowsHtml: ds
          .map((d) => {
            const s = standing(d, now);
            return row({
              title: `${d.tool} in ${appName(d.app, names)}`,
              href: `${base}/autonomy/decisions/${encodeURIComponent(d.id)}`,
              metaHtml: [esc(who(d, names)), esc(reasonText(d.reasons[0]?.code ?? "")), at(d.at)],
              valueHtml: stateWord(s.word, s.tone),
            });
          })
          .join(""),
      }),
    )
    .join("");
}

const count = (n: number) => n.toLocaleString("en-US");
const percent = (share: number | null) => (share === null ? "No calls yet" : `${Math.round(share * 100)}%`);
const plural = (n: number, one: string, many = `${one}s`) => `${count(n)} ${n === 1 ? one : many}`;
const day = (d: string) => `<time datetime="${esc(d)}">${esc(d)}</time>`;

/**
 * What agents asked of the gateway, and of people (specs/console.md,
 * "Autonomy"): the figures first, then the decisions behind them, each one
 * opening on its own page, then the agents.
 */
export function autonomyPage(opts: {
  org: { slug: string; name: string };
  days: number;
  report?: AutonomyReport;
  connected: boolean;
  /** Agent names by agent id; an agent not bound to the org is shown as removed, with its id. */
  names: ReadonlyMap<string, string>;
  /** The decision log, newest first, when the gateway keeps one. */
  decisions?: DecisionsRead;
  decisionNames?: DecisionNames;
  now?: number;
}): Response {
  const base = `/orgs/${encodeURIComponent(opts.org.slug)}`;
  const now = opts.now ?? Date.now();
  const periods = segmented(
    AUTONOMY_PERIODS.slice()
      .sort((a, b) => a - b)
      .map((d) => ({ label: `${d} days`, href: `${base}/autonomy?days=${d}`, current: d === opts.days })),
    "Period",
  );
  const r = opts.report;
  const logged = opts.decisions && "rows" in opts.decisions ? opts.decisions.rows : [];
  const waiting = logged.filter((d) => isWaiting(d, now)).length;
  let body: string;
  if (!opts.connected) body = emptyState("The gateway's meters are not connected to this console.");
  else if (!r) body = callout("The report is unavailable right now", "bad");
  else if (r.calls === 0) body = emptyState(`No agent calls through the gateway in these ${r.days} days.`);
  else {
    const a = r.approvals;
    const agents = r.agents
      .map((g) => {
        // An agent no longer bound to the org has been removed: say so, and keep its id as the secondary line's first fact.
        const bound = opts.names.get(g.agentId);
        const parts = [plural(g.calls, "call"), plural(g.sends, "send"), plural(g.deletes, "delete")];
        if (g.busiestDay) parts.push(`busiest day ${day(g.busiestDay.day)}, ${plural(g.busiestDay.records, "record")}`);
        if (g.daysOverBudget) parts.push(`over a default budget on ${plural(g.daysOverBudget, "day")}`);
        if (bound === undefined) parts.unshift(`<code>${esc(g.agentId)}</code>`);
        return row({
          title: bound ?? "Removed agent",
          metaHtml: parts,
          valueHtml: `<span class="ui-fig">${plural(g.records, "record")} touched</span>`,
          ...(g.daysOverBudget ? { tone: "warn" as const } : {}),
        });
      })
      .join("");
    const n = opts.decisionNames ?? { agents: opts.names, people: new Map(), apps: new Map() };
    const recent = opts.decisions
      ? "rows" in opts.decisions
        ? logged.length
          ? recentDecisions(logged.slice(0, 50), base, n, now)
          : emptyState("No call was held or refused lately.")
        : "unavailable" in opts.decisions
          ? callout("Recent decisions are unavailable right now.", "bad")
          : ""
      : "";
    body =
      kpis([
        { label: "Agent calls", value: count(r.calls), note: plural(r.changes, "change") },
        { label: "Asked of people per 1,000 calls", value: r.askedPer1000 === null ? "No calls yet" : count(r.askedPer1000), note: `${plural(r.asked, "decision")} asked` },
        { label: "Named their record", value: percent(r.targetedShare) },
        { label: "Can be undone", value: r.changes ? percent(r.compensableShare) : "No changes yet" },
        {
          label: "Median answer",
          value: a.median ?? (a.lapsed ? "None answered" : "No approvals asked"),
          ...(a.median || a.lapsed ? { note: [a.median ? `${count(a.answered)} answered` : "", a.lapsed ? `${count(a.lapsed)} lapsed` : ""].filter(Boolean).join(", ") } : {}),
          ...(a.lapsed > a.answered ? { tone: "warn" as const } : {}),
        },
        { label: "A default budget would have held", value: count(r.shadowHolds), ...(r.shadowHolds ? { tone: "warn" as const } : {}) },
      ]) +
      section(
        "Decisions",
        bars(
          [
            { label: "Allowed", value: r.decisions.allowed, display: count(r.decisions.allowed) },
            { label: "Held for approval", value: r.decisions.held, display: count(r.decisions.held) },
            { label: "Denied", value: r.decisions.denied, display: count(r.decisions.denied) },
            { label: "Refused, no decision could be had", value: r.decisions.unavailable, display: count(r.decisions.unavailable) },
          ],
          `Allowed ${count(r.decisions.allowed)}, held ${count(r.decisions.held)}, denied ${count(r.decisions.denied)}, refused without a decision ${count(r.decisions.unavailable)}`,
        ) + recent,
        { id: "decisions" },
      ) +
      section("Agents", agents ? rows(agents, "Agents") : emptyState("None"), {
        id: "agents",
        note: `Default budgets per agent per day, counted and not enforced: ${plural(r.budget.records, "record")}, ${plural(r.budget.sends, "send")}, ${plural(r.budget.deletes, "delete")}.`,
      });
  }
  const notice = waiting ? callout(`${plural(waiting, "call")} ${waiting === 1 ? "is" : "are"} waiting on a person.`, "warn", `<a class="ui-btn orbit-button" href="${esc(base)}/approvals">Open approvals</a>`) : "";
  return page(
    `${opts.org.name} autonomy`,
    view({
      title: "Autonomy",
      ...(r ? { answer: `${r.from} to ${r.to}, UTC` } : {}),
      back: { href: base, label: opts.org.name },
      toolsHtml: periods,
      bodyHtml: notice + body,
    }),
    200,
    { layout: "console" },
  );
}

/** A console page that only has one thing to say: not found, unavailable. */
export function consoleNotice(opts: { title: string; line: string; status: number; back: { href: string; label: string } }): Response {
  return page(opts.title, view({ title: opts.title, back: opts.back, bodyHtml: emptyState(opts.line) }), opts.status, { layout: "console" });
}
