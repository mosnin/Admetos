import { RowAction, InlineAction } from "../components/actions";
// Screen: an agent's owner asks "are my agents up, and are they doing well?". Primary: add an agent.
// The roster is one table (state tabs with counts, search, where it runs, whose it is); each agent opens its
// own page: what it is doing, what it did, what it may do and what it can use.
import { useMemo, useState } from "react";
import { Link, useParams, useSearchParams } from "react-router";
import type { Agent, AgentRun, AgentState, LiveWork } from "../client/types";
import { AgentStateChip, ColourPicker, metShare, Orb, StateBar, STATE_WORD } from "../components/agent";
import { BrandLogo } from "../components/brand-logo";
import { WorkspaceAiNetwork as Agents, ArrowRight, MessageCircle as Chat, ChevronLeft, Gauge, ShieldCheck as Governance, Pause, Play, Wallet } from "@orbit/core/icons";
import { type Column, DataTable, Facts, FilterMenu, PageHead, RowMenu, SearchField, Section, Sparkbars, StatTile, StatusChip, TableFoot, TickMeter, useListing } from "../components/data";
import { LiveNumber } from "../components/live-number";
import { Load } from "../components/load";
import { Avatar, buttonCls, Empty, Modal, Segmented } from "../components/ui";
import { useClient, useOnline, useRefresh, useResource } from "../lib/data";
import { appName, money, relative, stamp } from "../lib/format";
import { useShell } from "../shell";
import { EmptyNote } from "../components/page";
import { GroupRow } from "../components/group-list";
import { Sheet } from "../components/sheet";

type Tab = "all" | AgentState;
const TABS: Record<Tab, (a: Agent) => boolean> = {
  all: () => true,
  working: (a) => a.state === "working",
  idle: (a) => a.state === "idle",
  paused: (a) => a.state === "paused",
  offline: (a) => a.state === "offline",
};
type Home = "any" | Agent["home"]["kind"];
const HOMES: { value: Home; label: string }[] = [
  { value: "any", label: "Anywhere" },
  { value: "govern", label: "Made in Govern" },
  { value: "product", label: "Run by a product" },
  { value: "federated", label: "Other platforms" },
];

const overBudget = (a: Agent) => a.budgetMicros !== null && a.spendMicros > a.budgetMicros;
const lastSeen = (a: Agent) => (a.state === "working" ? "Active now" : a.lastActiveAt ? `Active ${relative(a.lastActiveAt)}` : "Never active");
/** Under a "Last active" header the word repeats; a phone row has no header, so it keeps it. */
const seenCell = (a: Agent) => (
  <span className="block truncate text-muted-foreground">
    <span className="sm:hidden">{lastSeen(a)}</span>
    <span className="max-sm:hidden">{a.state === "working" ? "Now" : a.lastActiveAt ? relative(a.lastActiveAt) : "Never"}</span>
  </span>
);

/** The line under the title: how many, how many working, what they cost, and what is wrong. */
export function agentsSummary(list: Agent[]): string {
  if (!list.length) return "No agents yet";
  const by = (s: AgentState) => list.filter((a) => a.state === s).length;
  const spent = list.reduce((n, a) => n + a.spendMicros, 0);
  const over = list.filter(overBudget).length;
  return [
    `${list.length} ${list.length === 1 ? "agent" : "agents"}`,
    by("working") ? `${by("working")} working` : null,
    by("paused") ? `${by("paused")} paused` : null,
    `${money(spent)} spent this month`,
    over ? `${over} over budget` : null,
  ]
    .filter(Boolean)
    .join(" · ");
}

export function AgentsPage() {
  const { viewer } = useShell();
  const client = useClient();
  const agents = useResource("agents", (c) => c.agents());
  const [params, setParams] = useSearchParams();
  const [error, setError] = useState<string | null>(null);
  const adding = params.has("add");
  const solo = viewer?.workspace.personal ?? true;
  const add = () => setParams({ add: "1" });
  const pause = async (a: Agent) => {
    if (agents.status !== "ready") return;
    setError(null);
    try {
      const next = await client.setAgentPaused(a.id, a.state !== "paused");
      agents.set(agents.data.map((x) => (x.id === next.id ? next : x)));
    } catch {
      setError(`${a.name} did not ${a.state === "paused" ? "resume" : "pause"}. Try again.`);
    }
  };
  return (
    <div className="panel-scroll">
      <div className="page">
        <PageHead
          title="Agents"
          sub={agents.status === "ready" && agents.data.length ? agentsSummary(agents.data) : " "}
          actions={
            agents.status === "ready" && !agents.data.length ? null : (
              <RowAction type="button" className={buttonCls("primary", "sm")} onClick={add}>
                Add agent
              </RowAction>
            )
          }
        />
        {error ? (
          <p role="alert" className="t-meta text-destructive">
            {error}
          </p>
        ) : null}
        <Load r={agents} rows={8}>
          {(list) =>
            list.length ? (
              <>
                <RosterKpis list={list} />
                <Roster list={list} solo={solo} onPause={pause} />
              </>
            ) : (
              <Empty
                title="No agents yet"
                action={
                  <RowAction type="button" className={buttonCls("primary")} onClick={add}>
                    Add agent
                  </RowAction>
                }>Agents you own or may use show up here, wherever they run.</Empty>
            )
          }
        </Load>
      </div>
      <AddAgentSheet open={adding} onClose={() => setParams({}, { replace: true })} />
    </div>
  );
}

function RosterKpis({ list }: { list: Agent[] }) {
  const by = (s: AgentState) => list.filter((a) => a.state === s).length;
  const spent = list.reduce((n, a) => n + a.spendMicros, 0);
  const budgeted = list.filter((a) => a.budgetMicros !== null);
  const cap = budgeted.reduce((n, a) => n + (a.budgetMicros ?? 0), 0);
  const over = list.filter(overBudget);
  const graded = list.map((a) => a.scorecard).filter((c): c is NonNullable<Agent["scorecard"]> => c !== null);
  const met = graded.reduce((n, c) => n + c.met, 0);
  const all = graded.reduce((n, c) => n + c.met + c.missed + c.refuted, 0);
  const weeks = Math.max(0, ...graded.map((c) => c.trend.length));
  const trend = Array.from({ length: weeks }, (_, i) => {
    const xs = graded.map((c) => c.trend[i]).filter((x): x is number => x !== null && x !== undefined);
    return xs.length ? xs.reduce((n, x) => n + x, 0) / xs.length : null;
  });
  const asked = list.reduce((n, a) => n + a.asked30d, 0);
  const askers = [...list].filter((a) => a.asked30d).sort((a, b) => b.asked30d - a.asked30d);
  return (
    <div className="kpis">
      <StatTile
        icon={Agents}
        label="Working now"
        value={
          <>
            <LiveNumber value={by("working")} />
            <span className="st-of"> of {list.length}</span>
          </>
        }
        meter={<StateBar agents={list} />}
        foot={[by("idle") && `${by("idle")} idle`, by("paused") && `${by("paused")} paused`, by("offline") && `${by("offline")} offline`].filter(Boolean).join(", ") || "All of them"}
      />
      <StatTile
        icon={Wallet}
        label="Spent this month"
        tone={over.length ? "danger" : undefined}
        value={<LiveNumber value={spent / 1_000_000} format={{ style: "currency", currency: "USD" }} />}
        meter={cap ? <TickMeter value={budgeted.reduce((n, a) => n + a.spendMicros, 0)} max={cap} label="Spend against agent budgets" tone="ink" /> : null}
        foot={over.length ? `${over.map((a) => a.name).join(", ")} over budget` : cap ? `${budgeted.length} with their own budget, ${money(cap, { cents: false })} in all` : "No agent has its own budget"}
      />
      <StatTile
        icon={Gauge}
        label="Claims met, 30 days"
        value={all ? <LiveNumber value={met / all} format={{ style: "percent" }} /> : "None yet"}
        meter={trend.length ? <Sparkbars values={trend} label="Share of claims met, by week" /> : null}
        foot={all ? `${met} of ${all} graded claims` : "Nothing graded yet"}
      />
      <StatTile
        icon={Governance}
        label="Asked people, 30 days"
        value={<LiveNumber value={asked} />}
        foot={askers.length ? `Most from ${askers[0]!.name}` : "No agent asked anyone"}
      />
    </div>
  );
}

function Roster({ list, solo, onPause }: { list: Agent[]; solo: boolean; onPause: (a: Agent) => void }) {
  const [home, setHome] = useState<Home>("any");
  const [owner, setOwner] = useState<string>("anyone");
  const owners = useMemo(() => [...new Map(list.flatMap((a) => (a.owner ? [[a.owner.id, a.owner.name] as const] : []))).entries()], [list]);
  const narrowed = useMemo(() => list.filter((a) => (home === "any" || a.home.kind === home) && (owner === "anyone" || a.owner?.id === owner)), [list, home, owner]);
  const l = useListing(narrowed, { tabs: TABS, initial: "all" as Tab, text: (a) => `${a.name} ${a.home.label} ${a.owner?.name ?? ""} ${a.doing ?? ""}`, size: 10 });
  const columns: Column<Agent>[] = [
    {
      key: "agent",
      header: "Agent",
      width: solo ? "40%" : "32%",
      phone: "title",
      cell: (a) => (
        <Link to={`/agents/${a.id}`} className="cell-link">
          <Orb agent={a} size={32} />
          <span className="min-w-0">
            <span className="cell-t">{a.name}</span>
            <span className="cell-s">{a.state === "working" ? <span className="t-shimmer">{a.doing}</span> : (a.doing ?? lastSeen(a))}</span>
          </span>
        </Link>
      ),
    },
    {
      key: "home",
      header: "Runs in",
      width: "14%",
      hide: "md",
      cell: (a) => (
        <span className="inline-flex max-w-full min-w-0 items-center gap-2">
          <BrandLogo brand={a.home.app} size={20} />
          <span className="truncate">{a.home.label}</span>
        </span>
      ),
    },
    { key: "state", header: "Status", width: "12%", phone: "meta-end", cell: (a) => <AgentStateChip state={a.state} /> },
    { key: "seen", header: "Last active", width: "12%", hide: "md", phone: "meta", cell: seenCell },
    ...(solo
      ? []
      : [
          {
            key: "owner",
            header: "Owner",
            width: "12%",
            hide: "lg",
            cell: (a: Agent) =>
              a.owner ? (
                <span className="inline-flex max-w-full min-w-0 items-center gap-2">
                  <Avatar actor={{ type: "user", name: a.owner.name }} size={20} />
                  <span className="truncate">{a.owner.name}</span>
                </span>
              ) : (
                <span className="text-faint">No one</span>
              ),
          } satisfies Column<Agent>,
        ]),
    {
      key: "claims",
      header: "Claims met",
      width: "11%",
      hide: "lg",
      cell: (a) => {
        const met = metShare(a);
        return met === null ? (
          <span className="text-faint">None graded</span>
        ) : (
          <span className="inline-flex items-center gap-2">
            <Sparkbars values={a.scorecard!.trend} label={`${a.name}: share of claims met, by week`} />
            <span className="tabular">{Math.round(met * 100)}%</span>
          </span>
        );
      },
    },
    {
      key: "spend",
      header: "Spend",
      width: "11%",
      align: "end",
      phone: "end",
      cell: (a) => (
        <span className="inline-flex flex-col items-end">
          <span className={`font-[560] ${overBudget(a) ? "text-destructive" : ""}`}>{money(a.spendMicros)}</span>
          {a.budgetMicros !== null ? <span className="t-meta text-faint">of {money(a.budgetMicros, { cents: false })}</span> : null}
        </span>
      ),
    },
    {
      key: "menu",
      header: <span className="sr-only">Actions</span>,
      width: "44px",
      phone: "menu",
      cell: (a) => (
        <RowMenu
          label={`Actions for ${a.name}`}
          items={[
            { label: "Open", href: `/agents/${a.id}` },
            { label: "Chat", href: `/chat/${a.id}` },
            ...(a.state === "offline" ? [] : [{ label: a.state === "paused" ? "Resume" : "Pause", onSelect: () => onPause(a) }]),
            { label: "Copy agent id", onSelect: () => void navigator.clipboard?.writeText(a.id) },
          ]}
        />
      ),
    },
  ];
  const tabLabel = (t: Tab) => (t === "all" ? "All" : STATE_WORD[t]);
  const filtered = home !== "any" || owner !== "anyone";
  return (
    <Section title="Roster" meta={`Busiest first · showing ${l.shown.length} of ${l.rows.length}`} flush>
      <div className="tbar">
        <Segmented label="Agents by state" value={l.tab} onChange={l.setTab} options={(Object.keys(TABS) as Tab[]).map((t) => ({ value: t, label: tabLabel(t), count: l.count(t) }))} />
        <div className="tbar-r">
          <SearchField label="Search agents" value={l.q} onChange={l.setQ} className="w-44 max-md:w-full" />
          <FilterMenu
            label="Where it runs"
            value={home}
            options={HOMES}
            onChange={(v) => {
              setHome(v);
              l.reset();
            }}
          />
          {solo ? null : (
            <FilterMenu
              label="Owner"
              value={owner}
              options={[{ value: "anyone", label: "Any owner" }, ...owners.map(([id, name]) => ({ value: id, label: name }))]}
              onChange={(v) => {
                setOwner(v);
                l.reset();
              }}
            />
          )}
        </div>
      </div>
      {l.shown.length ? (
        <DataTable label="Agents" columns={columns} rows={l.shown} rowKey={(a) => a.id} rowState={(a) => a.state} lead={42} />
      ) : (
        <EmptyNote>{l.q ? `No agent matches “${l.q}”.` : filtered ? "No agent here with these filters." : `No ${tabLabel(l.tab).toLowerCase()} agents.`}</EmptyNote>
      )}
      <TableFoot shown={l.shown.length} total={l.rows.length} note={`${narrowed.filter((a) => a.mode === "always_on").length} always on`} page={l.page} pages={l.pages} onPage={l.setPage} />
    </Section>
  );
}

/** Three ways an agent arrives. Each is a platform flow; the app starts it and shows the agent when it lands. */
function AddAgentSheet({ open, onClose }: { open: boolean; onClose: () => void }) {
  const ways = [
    { title: "Make one in Govern", sub: "An agent with its own identity, rules and budget", href: "https://govern.sh/dashboard/agents/new" },
    { title: "From a product", sub: "Operate, Podium, Scalar and others: install the product, its agents appear here" },
    { title: "From another platform", sub: "Bring an agent that runs elsewhere, by its endpoint or MCP server" },
  ];
  return (
    <Modal open={open} onClose={onClose} title="Add an agent">
      <div className="-mx-2 grid gap-1">
        {ways.map((w) => {
          const body = (
            <>
              <span className="min-w-0 flex-1">
                <span className="block text-[14px] font-medium">{w.title}</span>
                <span className="block text-[13px] text-muted-foreground">{w.sub}</span>
              </span>
              {w.href ? <ArrowRight size={16} className="shrink-0 text-faint" /> : <span className="shrink-0 text-xs text-faint">Coming</span>}
            </>
          );
          return w.href ? (
            <a key={w.title} href={w.href} className="press flex items-center gap-3 rounded-[14px] px-3 py-2.5 transition-colors duration-(--orbit-duration-fast) hover:bg-row-hover">
              {body}
            </a>
          ) : (
            <div key={w.title} className="flex items-center gap-3 rounded-[14px] px-3 py-2.5">
              {body}
            </div>
          );
        })}
      </div>
    </Modal>
  );
}

// Screen: an agent's owner asks "is this agent up, what did it do, what may it do?". Primary: pause or resume.

const RUN_STATE: Record<AgentRun["outcome"], LiveWork["state"]> = { running: "running", held: "waiting", succeeded: "succeeded", failed: "failed" };
type RunTab = "all" | "running" | "waiting" | "done" | "failed";
const RUN_TABS: Record<RunTab, (r: AgentRun) => boolean> = {
  all: () => true,
  running: (r) => r.outcome === "running",
  waiting: (r) => r.outcome === "held",
  done: (r) => r.outcome === "succeeded",
  failed: (r) => r.outcome === "failed",
};
const RUN_TAB_LABEL: Record<RunTab, string> = { all: "All", running: "Running", waiting: "Waiting", done: "Done", failed: "Failed" };
const took = (r: AgentRun) => {
  if (!r.endedAt) return null;
  const min = Math.max(1, Math.round((Date.parse(r.endedAt) - Date.parse(r.startedAt)) / 60_000));
  return min < 60 ? `${min} min` : `${Math.floor(min / 60)} h ${min % 60} min`;
};

export function AgentPage() {
  const { id = "" } = useParams();
  const client = useClient();
  const online = useOnline();
  const r = useResource(`agent:${id}`, (c) => c.agent(id));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const a = r.status === "ready" ? r.data.agent : null;
  const { viewer } = useShell();
  const refresh = useRefresh();
  // Owners and admins choose an agent's colour; Accounts holds it, so every product draws the same one.
  const mayRecolour = viewer ? viewer.workspace.role === "owner" || viewer.workspace.role === "admin" : false;
  const recolour = async (orb: number) => {
    if (!a || r.status !== "ready") return;
    const before = r.data;
    r.set({ ...before, agent: { ...before.agent, orb } });
    setError(null);
    try {
      await client.setAgentColor(a.id, orb);
      refresh();
    } catch {
      r.set(before);
      setError("The colour was not saved. Try again.");
    }
  };
  const toggle = async () => {
    if (!a || r.status !== "ready") return;
    setBusy(true);
    setError(null);
    try {
      const next = await client.setAgentPaused(a.id, a.state !== "paused");
      r.set({ ...r.data, agent: next });
    } catch {
      setError("That did not go through. Try again.");
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="panel-scroll">
      <div className="page">
        <PageHead
          crumb={a?.name ?? "Agent"}
          back={
            <Link to="/agents">
              <ChevronLeft size={14} />
              Agents
            </Link>
          }
          title={
            <span className="min-w-0 truncate">{a?.name ?? "Agent"}</span>
          }
          sub={a ? [STATE_WORD[a.state], `runs in ${a.home.label}`, a.mode === "always_on" ? "always on" : "runs when asked", a.owner ? `owned by ${a.owner.name}` : null].filter(Boolean).join(" · ") : " "}
          actions={
            a ? (
              <>
                <Link to={`/chat/${a.id}`} className={buttonCls("secondary", "sm")}>
                  <Chat size={16} />
                  Chat
                </Link>
                {a.state === "offline" ? null : (
                  <RowAction type="button" className={buttonCls(a.state === "paused" ? "primary" : "secondary")} disabled={busy || !online} onClick={toggle}>
                    {a.state === "paused" ? <Play size={16} /> : <Pause size={16} />}
                    {a.state === "paused" ? "Resume" : "Pause"}
                  </RowAction>
                )}
              </>
            ) : null
          }
        />
        {error ? (
          <p role="alert" className="t-meta text-destructive">
            {error}
          </p>
        ) : null}
        <Load r={r} rows={8}>
          {({ agent, runs, mandates, connections }) => (
            <>
              <div className="flex items-center gap-5 max-sm:gap-4">
                <Orb agent={agent} size={96} label={agent.name} />
                <div className="min-w-0 flex-1">
                  {agent.doing ? (
                    <Section title={agent.state === "working" ? "Doing now" : "Last did"} meta={lastSeen(agent)}>
                      <p className="text-[0.9375rem]">{agent.state === "working" ? <span className="t-shimmer">{agent.doing}</span> : agent.doing}</p>
                      {agent.focus ? (
                        <a href={`/l/${agent.focus}`} className="t-meta mt-1 inline-flex items-center gap-1 text-muted-foreground hover:text-foreground">
                          Open the record
                          <ArrowRight size={12} />
                        </a>
                      ) : null}
                    </Section>
                  ) : null}
                </div>
              </div>
              <AgentKpis agent={agent} />
              <Runs runs={runs} agent={agent} />
              <div className="two">
                <Section title="May do" meta={mandates.length ? `${mandates.length} standing ${mandates.length === 1 ? "mandate" : "mandates"}` : "Asks before each change"} flush>
                  {mandates.length ? (
                    <ul className="list">
                      {mandates.map((m) => (
                        <li key={m.id}>
                          <Link to={`/governance/mandates?mandate=${m.id}`} className="list-r rounded-lg">
                            <span className="min-w-0 flex-1">
                              <span className="cell-t">{m.tools.join(", ")}</span>
                              <span className="cell-s">
                                {m.limits} · until {new Date(m.expiresAt).toLocaleDateString("en-US", { month: "short", day: "numeric" })}
                                {m.status === "revoked" ? " · revoked" : ""}
                              </span>
                            </span>
                            <TickMeter value={m.usedShare} max={1} ticks={12} label={`${Math.round(m.usedShare * 100)}% used`} tone={m.usedShare > 0.9 ? "warning" : "ink"} />
                            <span className="t-meta tabular w-14 text-right text-muted-foreground">{Math.round(m.usedShare * 100)}% used</span>
                          </Link>
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <EmptyNote>No standing mandates. Each change it makes asks first.</EmptyNote>
                  )}
                </Section>
                <Section title="Can use" meta={connections.length ? `${connections.length} ${connections.length === 1 ? "connection" : "connections"}` : "Nothing granted"} flush>
                  {connections.length ? (
                    <ul className="list">
                      {connections.map((c) => (
                        <li key={c.id}>
                          <Link to={`/connections?connection=${c.id}`} className="list-r rounded-lg">
                            <BrandLogo brand={c.toolkit} size={28} />
                            <span className="min-w-0 flex-1">
                              <span className="cell-t">{c.label}</span>
                              <span className="cell-s">{c.account ?? (c.owner === "me" ? "Yours" : "The workspace's")}</span>
                            </span>
                            {c.status === "active" ? null : <span className="t-meta text-destructive">{c.status === "failed" ? "Not answering" : c.status === "pending" ? "Not finished" : "Revoked"}</span>}
                          </Link>
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <EmptyNote>No connections granted to {agent.name}.</EmptyNote>
                  )}
                </Section>
              </div>
              {mayRecolour ? (
                <Section title="Colour">
                  <ColourPicker agent={agent} label={`${agent.name}'s colour`} disabled={!online} onPick={(orb) => void recolour(orb)} />
                </Section>
              ) : null}
            </>
          )}
        </Load>
      </div>
    </div>
  );
}

function AgentKpis({ agent }: { agent: Agent }) {
  const met = metShare(agent);
  const card = agent.scorecard;
  const over = overBudget(agent);
  return (
    <div className="kpis">
      <StatTile
        icon={Wallet}
        label="Spent this month"
        tone={over ? "danger" : undefined}
        value={
          <>
            <LiveNumber value={agent.spendMicros / 1_000_000} format={{ style: "currency", currency: "USD" }} />
            {agent.budgetMicros !== null ? <span className="st-of"> of {money(agent.budgetMicros, { cents: false })}</span> : null}
          </>
        }
        meter={agent.budgetMicros !== null ? <TickMeter value={agent.spendMicros} max={agent.budgetMicros} label="Spend against its budget" tone="ink" /> : null}
        foot={agent.budgetMicros === null ? "Only the workspace budget caps it" : over ? `${money(agent.spendMicros - agent.budgetMicros)} over its budget` : `${money(agent.budgetMicros - agent.spendMicros)} left`}
      />
      <StatTile icon={Agents} label="Calls today" value={<LiveNumber value={agent.callsToday} />} foot={agent.state === "offline" ? lastSeen(agent) : agent.mode === "always_on" ? "Always on" : "Runs when asked"} />
      <StatTile icon={Governance} label="Asked people, 30 days" value={<LiveNumber value={agent.asked30d} />} foot={agent.mandates ? `${agent.mandates} standing ${agent.mandates === 1 ? "mandate" : "mandates"}` : "Asks before each change"} />
      <StatTile
        icon={Gauge}
        label="Claims met"
        value={met !== null ? <LiveNumber value={met} format={{ style: "percent" }} /> : "None yet"}
        meter={card ? <Sparkbars values={card.trend} label="Share of claims met, by week" /> : null}
        foot={card ? `${card.met} met, ${card.missed} missed, ${card.refuted} refuted` : "Nothing graded yet"}
      />
    </div>
  );
}

function Runs({ runs, agent }: { runs: AgentRun[]; agent: Agent }) {
  const [open, setOpen] = useState<AgentRun | null>(null);
  const l = useListing(runs, { tabs: RUN_TABS, initial: "all" as RunTab, text: (r) => `${r.title} ${appName(r.app)}`, size: 8 });
  const columns: Column<AgentRun>[] = [
    {
      key: "run",
      header: "Run",
      width: "46%",
      phone: "title",
      cell: (r) => (
        <InlineAction type="button" className="cell-link w-full text-left" onClick={() => setOpen(r)}>
          <BrandLogo brand={r.app} size={28} />
          <span className="min-w-0">
            <span className="cell-t">{r.title}</span>
            <span className="cell-s">{appName(r.app)}</span>
          </span>
        </InlineAction>
      ),
    },
    { key: "state", header: "Status", width: "18%", phone: "meta-end", cell: (r) => <StatusChip state={RUN_STATE[r.outcome]} /> },
    { key: "started", header: "Started", width: "16%", phone: "meta", cell: (r) => <span className="tabular text-muted-foreground">{stamp(r.startedAt)}</span> },
    { key: "took", header: "Took", width: "14%", hide: "md", cell: (r) => <span className="tabular text-muted-foreground">{took(r) ?? "Still going"}</span> },
    {
      key: "menu",
      header: <span className="sr-only">Actions</span>,
      width: "44px",
      phone: "menu",
      cell: (r) => (
        <RowMenu
          label={`Actions for ${r.title}`}
          items={[
            { label: "Details", onSelect: () => setOpen(r) },
            ...(r.traceId ? [{ label: "Copy trace id", onSelect: () => void navigator.clipboard?.writeText(r.traceId!) }] : []),
          ]}
        />
      ),
    },
  ];
  return (
    <Section title="Runs" meta={runs.length ? `Newest first · showing ${l.shown.length} of ${l.rows.length}` : "None yet"} flush>
      {runs.length ? (
        <>
          <div className="tbar">
            <Segmented label="Runs by state" value={l.tab} onChange={l.setTab} options={(Object.keys(RUN_TABS) as RunTab[]).map((t) => ({ value: t, label: RUN_TAB_LABEL[t], count: l.count(t) }))} />
            <div className="tbar-r">
              <SearchField label="Search runs" value={l.q} onChange={l.setQ} className="w-44 max-md:w-full" />
            </div>
          </div>
          {l.shown.length ? <DataTable label={`Runs by ${agent.name}`} columns={columns} rows={l.shown} rowKey={(r) => r.id} /> : <EmptyNote>{l.q ? `No run matches “${l.q}”.` : `No ${RUN_TAB_LABEL[l.tab].toLowerCase()} runs.`}</EmptyNote>}
          <TableFoot shown={l.shown.length} total={l.rows.length} page={l.page} pages={l.pages} onPage={l.setPage} />
        </>
      ) : (
        <EmptyNote>{agent.name} has not run yet. Its runs show up here as they start.</EmptyNote>
      )}
      <Sheet open={open !== null} onClose={() => setOpen(null)} title="Run">
        {open ? (
          <>
            <p className="px-5 pt-4 pb-1 text-[15px]">{open.title}</p>
            <Facts
              rows={[
                ["Status", <StatusChip key="s" state={RUN_STATE[open.outcome]} />],
                [
                  "Product",
                  <span key="p" className="inline-flex items-center gap-2">
                    <BrandLogo brand={open.app} size={20} />
                    {appName(open.app)}
                  </span>,
                ],
                ["Started", stamp(open.startedAt)],
                ["Ended", open.endedAt ? stamp(open.endedAt) : "Still going"],
                ["Took", took(open) ?? "Still going"],
                ["Trace", open.traceId ? <code key="t" className="t-meta text-muted-foreground">{open.traceId}</code> : <span key="t" className="text-faint">None recorded</span>],
              ]}
            />
          </>
        ) : null}
      </Sheet>
    </Section>
  );
}
