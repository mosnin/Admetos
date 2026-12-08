// Screen: anyone asks "what needs me, and is my agents' work going right?". Primary: answer the oldest
// waiting decision (Approve, inline). Behind a disclosure: the full queue (Approvals), every work item
// (Work), every agent's spend (Billing).
// Anatomy from the owner's reference dashboard: a header with one line of state, a KPI row, an "up next"
// strip (here: what needs you), a dense table with tabs, search, a date filter, chips, inline meters,
// row menus and pagination, then two side-by-side sections.
import { useMemo, useState } from "react";
import { Link, useSearchParams } from "react-router";
import type { Agent, Approval, Home as HomeData, LiveWork, WorkItem } from "../client/types";
import { Orb, STATE_WORD } from "../components/agent";
import { ApprovalCard, ApprovalSheet } from "../components/approval";
import { BrandLogo } from "../components/brand-logo";
import { Agents, ArrowRight, Billing, Bot, Calendar, CheckCircle, ChevronDown, Connections, Governance, TrendDown, TrendUp, Wallet, Warning } from "../components/icons";
import { Chip, Menu, Pager, PageHead, RowMenu, SearchField, Section, Sparkbars, StatTile, StatusChip, TickMeter, Tabs } from "../components/kit";
import { LiveNumber } from "../components/live-number";
import { Load } from "../components/load";
import { Avatar, Button, EmptyLine } from "../components/ui";
import { useResource } from "../lib/data";
import { appName, money, now, sentence, short, stamp } from "../lib/format";
import { accountsUrl } from "../lib/links";
import { useShell } from "../shell";

export function subtitle(h: HomeData): string {
  const waiting = h.waiting.filter((a) => a.mayVote).length;
  const working = h.agents.filter((a) => a.state === "working").length;
  const parts: string[] = [];
  if (waiting) parts.push(`${waiting} ${waiting === 1 ? "decision waits" : "decisions wait"} on you`);
  if (working) parts.push(`${working} ${working === 1 ? "agent" : "agents"} working`);
  if (h.spend.budgetMicros) parts.push(`${money(h.spend.periodSpendMicros)} of ${money(h.spend.budgetMicros)} spent this month`);
  return parts.join(", ") || "Nothing needs you";
}

export function HomePage() {
  const { viewer } = useShell();
  const home = useResource("home", (c) => c.home());
  const [params, setParams] = useSearchParams();
  const [open, setOpen] = useState<Approval | null>(null);
  const resolve = (a: Approval) => home.status === "ready" && home.set({ ...home.data, waiting: home.data.waiting.map((w) => (w.handle === a.handle ? a : w)).filter((w) => w.status === "pending") });
  const deep = params.get("approval");
  const shown = open ?? (deep && home.status === "ready" ? (home.data.waiting.find((a) => a.handle === deep) ?? null) : null);

  return (
    <div className="panel-scroll">
      <div className="page">
        <PageHead
          title="Home"
          sub={home.status === "ready" ? subtitle(home.data) : " "}
          actions={
            <>
              <Link to="/chat" className="btn btn-secondary press rounded-full max-sm:hidden">
                Ask an agent
              </Link>
              <Link to="/agents?add=1" className="btn btn-primary press rounded-full">
                Add agent
              </Link>
            </>
          }
        />
        <Load r={home} rows={8}>
          {(h) =>
            !h.setup.agents ? (
              <FirstRun setup={h.setup} />
            ) : (
              <>
                {!h.setup.connections || !h.setup.budget ? <FirstRun setup={h.setup} /> : null}
                <Kpis h={h} />
                <NeedsYou h={h} onOpen={setOpen} onDone={resolve} />
                <WorkTable work={h.work} />
                <div className="two">
                  <SpendByAgent agents={h.agents} budgetMicros={h.spend.budgetMicros} />
                  <Activity changes={h.changes} agents={h.agents} />
                </div>
              </>
            )
          }
        </Load>
      </div>
      <ApprovalSheet
        a={shown}
        onClose={() => {
          setOpen(null);
          if (deep) setParams({}, { replace: true });
        }}
        onDone={resolve}
        queueHref={viewer ? accountsUrl(viewer.workspace, "approvals") : "#"}
      />
    </div>
  );
}

/** Four numbers, and whether they are moving the right way. */
function Kpis({ h }: { h: HomeData }) {
  const by = (s: Agent["state"]) => h.agents.filter((a) => a.state === s).length;
  const waiting = h.waiting.filter((a) => a.mayVote);
  const soonest = [...waiting].sort((a, b) => Date.parse(a.expiresAt) - Date.parse(b.expiresAt))[0];
  const oldest = [...waiting].sort((a, b) => Date.parse(a.requestedAt) - Date.parse(b.requestedAt))[0];
  const { periodSpendMicros: spent, lastPeriodSpendMicros: last, budgetMicros: budget } = h.spend;
  const delta = last > 0 ? (spent - last) / last : null;
  const graded = h.claims.met + h.claims.missed + h.claims.refuted;
  const metShare = graded ? h.claims.met / graded : 0;
  return (
    <div className="kpis">
      <StatTile
        icon={Agents}
        label="Agents working"
        value={
          <>
            <LiveNumber value={by("working")} />
            <span className="st-of"> of {h.agents.length}</span>
          </>
        }
        meter={<StateBar agents={h.agents} />}
        foot={[by("idle") && `${by("idle")} idle`, by("paused") && `${by("paused")} paused`, by("offline") && `${by("offline")} offline`].filter(Boolean).join(", ") || "All of them"}
      />
      <StatTile
        icon={Governance}
        label="Waiting on you"
        tone={waiting.length ? "attention" : undefined}
        value={<LiveNumber value={waiting.length} />}
        meter={
          waiting.length ? (
            <span className="orbs" aria-label={`From ${[...new Set(waiting.map((a) => a.agent.name))].join(", ")}`}>
              {[...new Map(waiting.map((a) => [a.agent.id, a.agent])).values()].slice(0, 6).map((ag) => (
                <Orb key={ag.id} agent={{ id: ag.id, state: "working" }} size={20} />
              ))}
            </span>
          ) : null
        }
        foot={soonest ? `Next expires ${short(soonest.expiresAt) === "now" ? "now" : `in ${short(soonest.expiresAt)}`}, oldest asked ${short(oldest!.requestedAt)} ago` : "Nothing is held"}
      />
      <StatTile
        icon={Wallet}
        label="Spent this month"
        tone={budget && spent > budget ? "danger" : undefined}
        value={
          <>
            <LiveNumber value={spent / 1_000_000} format={{ style: "currency", currency: "USD" }} />
            {budget ? <span className="st-of"> of {money(budget, { cents: false })}</span> : null}
          </>
        }
        meter={budget ? <TickMeter value={spent} max={budget} ticks={32} label="Spend against the monthly budget" tone="ink" /> : null}
        foot={
          delta === null ? (
            "No spend last month"
          ) : (
            <span className="inline-flex items-center gap-1">
              {delta >= 0 ? <TrendUp size={14} /> : <TrendDown size={14} />}
              <span className="tabular">
                {delta >= 0 ? "+" : ""}
                {Math.round(delta * 100)}%
              </span>
              <span>vs last month</span>
            </span>
          )
        }
      />
      <StatTile
        icon={CheckCircle}
        label="Claims met"
        value={graded ? <LiveNumber value={metShare} format={{ style: "percent" }} /> : "None yet"}
        meter={graded ? <Sparkbars values={h.claims.trend} label="Share of claims met, week by week" /> : null}
        foot={graded ? `${graded} graded, ${h.claims.missed} missed in 30 days` : "Claims are graded as agents make them"}
      />
    </div>
  );
}

/** Every agent as a slice of one bar, by state; the legend swatches are squares (no dots). */
function StateBar({ agents }: { agents: Agent[] }) {
  const order: Agent["state"][] = ["working", "idle", "paused", "offline"];
  return (
    <span className="stbar" role="img" aria-label={order.map((s) => `${agents.filter((a) => a.state === s).length} ${STATE_WORD[s].toLowerCase()}`).join(", ")}>
      {order.map((s) => {
        const n = agents.filter((a) => a.state === s).length;
        return n ? <i key={s} data-state={s} style={{ flexGrow: n }} /> : null;
      })}
    </span>
  );
}

/** What waits on the viewer: held calls as cards (up to three), exceptions as rows under them. */
function NeedsYou({ h, onOpen, onDone }: { h: HomeData; onOpen: (a: Approval) => void; onDone: (a: Approval) => void }) {
  const waiting = [...h.waiting].sort((a, b) => Date.parse(a.expiresAt) - Date.parse(b.expiresAt));
  if (!waiting.length && !h.exceptions.length)
    return (
      <Section title="Needs you" meta="Nothing is waiting">
        <EmptyLine>When an agent needs a yes, it shows up here with what it does, what it reaches and what it costs.</EmptyLine>
      </Section>
    );
  const meta = [waiting.length && `${waiting.length} held ${waiting.length === 1 ? "call" : "calls"}`, h.exceptions.length && `${h.exceptions.length} to look at`].filter(Boolean).join(" · ");
  return (
    <Section
      title="Needs you"
      meta={meta}
      actions={
        waiting.length > 3 ? (
          <Link to="/governance" className="btn btn-secondary btn-sm press rounded-full">
            All {waiting.length} approvals
          </Link>
        ) : null
      }
    >
      {waiting.length ? (
        <div className="cards3">
          {waiting.slice(0, 3).map((a) => (
            <ApprovalCard key={a.handle} a={a} onDone={onDone} onOpen={() => onOpen(a)} />
          ))}
        </div>
      ) : null}
      {h.exceptions.length ? (
        <ul className="exc" aria-label="Things to look at">
          {h.exceptions.map((x) => (
            <li key={x.id}>
              <Link to={x.href} className="exc-r rounded-lg">
                <Warning size={16} className="shrink-0 text-warning" />
                <span className="min-w-0 flex-1 truncate">{x.text}</span>
                <span className="t-meta tabular shrink-0 text-faint">{short(x.at)}</span>
                <ArrowRight size={14} className="shrink-0 text-faint" />
              </Link>
            </li>
          ))}
        </ul>
      ) : null}
    </Section>
  );
}

type Tab = "all" | "running" | "waiting" | "done" | "failed";
const IN_TAB: Record<Tab, (w: LiveWork) => boolean> = {
  all: () => true,
  running: (w) => w.state === "running" || w.state === "queued",
  waiting: (w) => w.state === "waiting",
  done: (w) => w.state === "succeeded",
  failed: (w) => w.state === "failed" || w.state === "canceled",
};
const RANGES = [
  { days: 1, label: "Today" },
  { days: 7, label: "Last 7 days" },
  { days: 30, label: "Last 30 days" },
  { days: 0, label: "All time" },
] as const;
const PAGE = 8;

/** Work across products, one table: tabs with counts, search, a date range, and pages of eight. */
export function WorkTable({ work }: { work: LiveWork[] }) {
  const [tab, setTab] = useState<Tab>("all");
  const [q, setQ] = useState("");
  const [days, setDays] = useState<number>(7);
  const [page, setPage] = useState(1);
  const inRange = useMemo(() => work.filter((w) => !days || Date.parse(w.updatedAt) >= now() - days * 86_400_000), [work, days]);
  const matched = useMemo(() => {
    const needle = q.trim().toLowerCase();
    return needle ? inRange.filter((w) => `${w.title} ${w.agent.name} ${appName(w.app)} ${w.kind}`.toLowerCase().includes(needle)) : inRange;
  }, [inRange, q]);
  const rows = matched.filter(IN_TAB[tab]);
  const pages = Math.max(1, Math.ceil(rows.length / PAGE));
  const at = Math.min(page, pages);
  const shown = rows.slice((at - 1) * PAGE, at * PAGE);
  const count = (t: Tab) => matched.filter(IN_TAB[t]).length;
  const range = RANGES.find((r) => r.days === days)!;
  const done = inRange.filter((w) => w.state === "succeeded").length;
  const reset = () => setPage(1);

  return (
    <Section title="Work across products" meta={`Newest first · showing ${shown.length} of ${rows.length}`} flush>
      <div className="tbar">
        <Tabs
          label="Work by state"
          value={tab}
          onChange={(t) => {
            setTab(t);
            reset();
          }}
          options={[
            { value: "all", label: "All", count: count("all") },
            { value: "running", label: "Running", count: count("running") },
            { value: "waiting", label: "Waiting", count: count("waiting") },
            { value: "done", label: "Done", count: count("done") },
            { value: "failed", label: "Failed", count: count("failed") },
          ]}
        />
        <div className="tbar-r">
          <SearchField
            label="Search work"
            value={q}
            onChange={(v) => {
              setQ(v);
              reset();
            }}
            className="w-56 max-md:w-full"
          />
          <Menu
            label="Date range"
            items={RANGES.map((r) => ({
              label: r.label,
              checked: r.days === days,
              onSelect: () => {
                setDays(r.days);
                reset();
              },
            }))}
            trigger={({ open, toggle, ref }) => (
              <button ref={ref} type="button" className="btn btn-secondary press rounded-lg" aria-haspopup="menu" aria-expanded={open} onClick={toggle}>
                <Calendar size={16} className="text-faint" />
                {range.label}
                <ChevronDown size={14} className="text-faint" />
              </button>
            )}
          />
        </div>
      </div>
      {shown.length ? (
        <table className="dt">
          <thead>
            <tr>
              <th scope="col">Work</th>
              <th scope="col">Agent</th>
              <th scope="col">Status</th>
              <th scope="col">Started</th>
              <th scope="col">Progress</th>
              <th scope="col" className="num">
                Spend
              </th>
              <th scope="col">
                <span className="sr-only">Actions</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {shown.map((w) => (
              <WorkRowT key={`${w.urn}:${w.startedAt}`} w={w} />
            ))}
          </tbody>
        </table>
      ) : (
        <EmptyLine>{q ? `Nothing matches “${q}” in ${range.label.toLowerCase()}.` : work.length ? `Nothing ${tab === "all" ? "" : `${tab} `}in ${range.label.toLowerCase()}.` : "Work your agents do in any product shows up here as it happens."}</EmptyLine>
      )}
      <div className="tfoot">
        <span className="t-meta tabular text-faint">
          {shown.length} of {rows.length} · {done} done in {range.label.toLowerCase()}
        </span>
        <Pager page={at} pages={pages} onPage={setPage} />
      </div>
    </Section>
  );
}

function WorkRowT({ w }: { w: LiveWork }) {
  const href = `/l/${w.urn}`;
  return (
    <tr data-state={w.state}>
      <td className="c-work">
        <a href={href} className="cell-link">
          <BrandLogo brand={w.app} size={28} />
          <span className="min-w-0">
            <span className="cell-t">{w.title}</span>
            <span className="cell-s">
              {appName(w.app)} · {w.kind.replace(/_/g, " ")}
            </span>
          </span>
        </a>
      </td>
      <td className="c-agent">
        <Link to={`/agents/${w.agent.id}`} className="inline-flex max-w-full min-w-0 items-center gap-2 hover:underline">
          <Orb agent={{ id: w.agent.id, state: w.state === "running" ? "working" : "idle" }} size={20} />
          <span className="truncate">{w.agent.name}</span>
        </Link>
      </td>
      <td className="c-status">
        <StatusChip state={w.state} />
      </td>
      <td className="c-when">
        <span className="when rounded-lg tabular">
          <Calendar size={12} />
          {stamp(w.startedAt)}
        </span>
      </td>
      <td className="c-prog">
        {w.steps ? (
          <span className="inline-flex items-center gap-2">
            <TickMeter value={w.steps.done} max={w.steps.total} ticks={14} label={`${w.steps.done} of ${w.steps.total} steps`} tone={w.state === "failed" ? "danger" : w.state === "succeeded" ? "success" : "accent"} />
            <span className="t-meta tabular text-muted-foreground">
              {w.steps.done}/{w.steps.total}
            </span>
          </span>
        ) : null}
      </td>
      <td className="c-spend num tabular">{w.spendMicros ? money(w.spendMicros) : <span className="text-faint">$0.00</span>}</td>
      <td className="c-menu">
        <RowMenu
          label={`Actions for ${w.title}`}
          items={[
            { label: `Open in ${appName(w.app)}`, href },
            { label: `Open ${w.agent.name}`, href: `/agents/${w.agent.id}` },
            { label: "Copy link", onSelect: () => void navigator.clipboard?.writeText(`${location.origin}${href}`) },
          ]}
        />
      </td>
    </tr>
  );
}

/** Who spent what this month, against each agent's own budget where it has one. */
function SpendByAgent({ agents, budgetMicros }: { agents: Agent[]; budgetMicros: number | null }) {
  const ranked = [...agents].sort((a, b) => b.spendMicros - a.spendMicros).slice(0, 7);
  const top = Math.max(1, ...ranked.map((a) => a.budgetMicros ?? a.spendMicros));
  const total = agents.reduce((n, a) => n + a.spendMicros, 0);
  return (
    <Section
      title="Spend by agent"
      meta={`This month · ${money(total)}${budgetMicros ? ` of ${money(budgetMicros, { cents: false })}` : ""}`}
      actions={
        <Link to="/billing" className="btn btn-ghost btn-sm press rounded-full">
          Billing
        </Link>
      }
      flush
    >
      <ul className="spend">
        {ranked.map((a) => {
          const over = a.budgetMicros !== null && a.spendMicros > a.budgetMicros;
          return (
            <li key={a.id}>
              <Link to={`/agents/${a.id}`} className="spend-r">
                <Orb agent={a} size={24} />
                <span className="min-w-0">
                  <span className="cell-t">{a.name}</span>
                  <span className="cell-s">{a.budgetMicros ? `Budget ${money(a.budgetMicros, { cents: false })}` : `${a.home.label}, workspace budget`}</span>
                </span>
                <span className="spend-m">
                  <TickMeter value={a.spendMicros} max={a.budgetMicros ?? top} ticks={20} label={`${a.name}: ${money(a.spendMicros)}${a.budgetMicros ? ` of ${money(a.budgetMicros)}` : ""}`} tone={a.budgetMicros ? "ink" : "accent"} />
                </span>
                <span className="spend-v tabular">
                  {money(a.spendMicros)}
                  {over ? (
                    <Chip tone="danger" icon={Warning}>
                      Over
                    </Chip>
                  ) : null}
                </span>
              </Link>
            </li>
          );
        })}
      </ul>
    </Section>
  );
}

/** What changed since the viewer was last here, newest first. */
function Activity({ changes, agents }: { changes: WorkItem[]; agents: Agent[] }) {
  // Activity names its actor but carries no id (events spec): an agent is found by name among the viewer's
  // agents so its orb is its real one; one that cannot be found gets the bot glyph, never a guessed orb.
  const byName = new Map(agents.map((a) => [a.name, a]));
  return (
    <Section
      title="Recent activity"
      meta="Across every product"
      actions={
        <Link to="/work" className="btn btn-ghost btn-sm press rounded-full">
          All work
        </Link>
      }
      flush
    >
      {changes.length ? (
        <ol className="feed">
          {changes.map((w) => {
            const who = w.actor.name ?? (w.actor.kind === "system" ? appName(w.app) : "Someone");
            return (
              <li key={w.id} className="feed-r">
                {w.actor.kind === "user" ? <Avatar name={who} size={24} /> : w.actor.kind === "agent" ? byName.get(who) ? <Orb agent={byName.get(who)!} size={24} /> : <span className="feed-bot rounded-full"><Bot size={14} /></span> : <BrandLogo brand={w.app} size={24} />}
                <span className="min-w-0 flex-1">
                  <span className="feed-t">
                    <b>{who}</b> {sentence(w.type)}
                    {w.title ? <> {w.title}</> : null}
                  </span>
                  <span className="cell-s">
                    {appName(w.app)} · {short(w.time) === "now" ? "just now" : `${short(w.time)} ago`}
                  </span>
                </span>
                <BrandLogo brand={w.app} size={18} className="max-sm:hidden" />
              </li>
            );
          })}
        </ol>
      ) : (
        <EmptyLine>Nothing changed across your products.</EmptyLine>
      )}
    </Section>
  );
}

/** First run: three real rows, each closing itself when its state is true (read from the platform). */
function FirstRun({ setup }: { setup: HomeData["setup"] }) {
  const steps = [
    { done: setup.agents, to: "/agents?add=1", icon: Agents, title: "Bring your first agent", sub: "Made in Govern, running in a product, or from another platform", cta: "Add agent" },
    { done: setup.connections, to: "/connections", icon: Connections, title: "Connect a tool it can use", sub: "GitHub, Vercel, Cloudflare, Gmail and more", cta: "Connect" },
    { done: setup.budget, to: "/billing", icon: Billing, title: "Set what it may spend", sub: "A daily or monthly limit it cannot pass", cta: "Set a budget" },
  ];
  const left = steps.filter((s) => !s.done).length;
  return (
    <Section title={setup.agents ? "Finish setting up" : "Get set up"} meta={`${3 - left} of 3 done`}>
      <ol className="setup">
        {steps.map((s, i) => (
          <li key={s.title} className="setup-r rounded-xl" data-done={s.done ? "" : undefined}>
            <span className="setup-n tabular rounded-full">{s.done ? <CheckCircle size={16} /> : i + 1}</span>
            <span className="min-w-0 flex-1">
              <span className="cell-t">{s.title}</span>
              <span className="cell-s">{s.done ? "Done" : s.sub}</span>
            </span>
            {s.done ? null : (
              <Link to={s.to} className={`btn ${steps.findIndex((x) => !x.done) === i ? "btn-primary" : "btn-secondary"} btn-sm press rounded-full`}>
                {s.cta}
              </Link>
            )}
          </li>
        ))}
      </ol>
    </Section>
  );
}
