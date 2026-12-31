// Screen: anyone asks "what needs me, and is my agents' work going right?". Primary: answer the oldest
// waiting decision (Approve, inline). Behind a disclosure: the full queue (Approvals), every work item
// (Work), every agent's spend (Billing).
// Anatomy from the owner's reference dashboard: a header with one line of state, a KPI row, an "up next"
// strip (here: what needs you), a dense table with tabs, search, a date filter, chips, inline meters,
// row menus and pagination, then two side-by-side sections.
import { useState } from "react";
import { Link, useSearchParams } from "react-router";
import type { Agent, Approval, Home as HomeData, WorkItem } from "../client/types";
import { Orb, StateBar } from "../components/agent";
import { ApprovalCard, ApprovalSheet } from "../components/approval";
import { FeedRow } from "../components/feed";
import { WorkTable } from "../components/work-table";
import { Agents, ArrowRight, Billing, CheckCircle, Connections, Drive, Governance, TrendDown, TrendUp, Wallet, Warning } from "../components/icons";
import { PageHead, Section, Sparkbars, StatTile, TickMeter } from "../components/data";
import { LiveNumber } from "../components/live-number";
import { Load } from "../components/load";
import { useResource } from "../lib/data";
import { dashboardPilot, switchWorkspaceUrl, workspacePage } from "../lib/dashboard";
import { appName, money, short } from "../lib/format";
import { accountsUrl } from "../lib/links";
import { useShell } from "../shell";
import { Badge, buttonCls } from "../components/ui";
import { EmptyNote } from "../components/page";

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
  if (dashboardPilot && viewer && home.status === "error" && home.error.code === "pending") {
    return <WorkspaceHome slug={viewer.workspace.slug} name={viewer.workspace.name} />;
  }
  const shown = open ?? (deep && home.status === "ready" ? (home.data.waiting.find((a) => a.handle === deep) ?? null) : null);

  return (
    <div className="panel-scroll">
      <div className="page">
        <PageHead
          title="Home"
          sub={home.status === "ready" ? subtitle(home.data) : " "}
          actions={
            <>
              <Link to="/chat" className={buttonCls("secondary", "sm", "max-sm:hidden")}>
                Ask an agent
              </Link>
              <Link to="/agents?add=1" className={buttonCls("primary", "sm")}>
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

// The aggregate Home API is pending. Keep the existing sections usable
// independently. An absent feed says nothing about agent health or spend.
function WorkspaceHome({ slug, name }: { slug: string; name: string }) {
  const setup = useResource("setup", (c) => c.setup());
  const activity = useResource("work:everything", (c) => c.work("everything"));
  const products = workspacePage(slug, "products");
  return (
    <div className="panel-scroll">
      <div className="page">
        <PageHead title="Home" sub={name} actions={
          <a href={switchWorkspaceUrl} className={buttonCls("secondary", "sm")}>Switch workspace</a>
        } />
        <Section title={name} actions={
          <a className={buttonCls("secondary", "sm")} href="/dashboard/overview">Account overview</a>
        }>
          <ol className="setup grid-cols-1">
            <li className="setup-r min-w-0 rounded-xl max-sm:flex-wrap">
              <Drive size={16} />
              <span className="min-w-0 flex-1">
                <span className="cell-t">Files</span>
                <span className="cell-s">Documents, folders and shared files in {name}</span>
              </span>
              <Link to="/files" className={buttonCls("primary", "sm", "max-sm:w-full")}>Open Files</Link>
            </li>
            <li className="setup-r min-w-0 rounded-xl max-sm:flex-wrap">
              <Connections size={16} />
              <span className="min-w-0 flex-1">
                <span className="cell-t">Products</span>
                <span className="cell-s">{setup.status === "ready" && !setup.error
                  ? setup.data.products.map(appName).join(", ") || "No products installed in this workspace."
                  : "View products and workspace access."}</span>
              </span>
              <a href={products} className={buttonCls("secondary", "sm", "max-sm:w-full")}>Browse products</a>
            </li>
            <li className="setup-r min-w-0 rounded-xl max-sm:flex-wrap">
              <Agents size={16} />
              <span className="min-w-0 flex-1">
                <span className="cell-t">Agents</span>
                <span className="cell-s">View access and recent activity.</span>
              </span>
              <a href={workspacePage(slug, "agents")} className={buttonCls("secondary", "sm", "max-sm:w-full")}>View agents</a>
            </li>
          </ol>
        </Section>
        <Load r={activity} rows={3}>
          {(page) => <Activity changes={page.items.slice(0, 5)} agents={[]} />}
        </Load>
        <a href={workspacePage(slug, "activity")} className={buttonCls("secondary", "sm")}>Workspace activity</a>
      </div>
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
/** What waits on the viewer: held calls as cards (up to three), exceptions as rows under them. */
function NeedsYou({ h, onOpen, onDone }: { h: HomeData; onOpen: (a: Approval) => void; onDone: (a: Approval) => void }) {
  const waiting = [...h.waiting].sort((a, b) => Date.parse(a.expiresAt) - Date.parse(b.expiresAt));
  if (!waiting.length && !h.exceptions.length)
    return (
      <Section title="Needs you" meta="Nothing is waiting">
        <EmptyNote>When an agent needs a yes, it shows up here with what it does, what it reaches and what it costs.</EmptyNote>
      </Section>
    );
  const meta = [waiting.length && `${waiting.length} held ${waiting.length === 1 ? "call" : "calls"}`, h.exceptions.length && `${h.exceptions.length} to look at`].filter(Boolean).join(" · ");
  return (
    <Section
      title="Needs you"
      meta={meta}
      actions={
        waiting.length > 3 ? (
          <Link to="/governance" className={buttonCls("secondary", "sm")}>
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
        <Link to="/billing" className={buttonCls("ghost", "sm")}>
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
                    <Badge tone="danger" icon={Warning}>
                      Over
                    </Badge>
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
  const byName = new Map(agents.map((a) => [a.name, a]));
  return (
    <Section
      title="Recent activity"
      meta={dashboardPilot ? "Connected products" : "Across every product"}
      actions={
        <Link to="/work" className={buttonCls("ghost", "sm")}>
          All work
        </Link>
      }
      flush
    >
      {changes.length ? (
        <ol className="feed">
          {changes.map((w) => (
            <FeedRow key={w.id} w={w} byName={byName} />
          ))}
        </ol>
      ) : (
        <EmptyNote>{dashboardPilot ? "No product activity has been reported for this workspace." : "Nothing changed across your products."}</EmptyNote>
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
              <Link to={s.to} className={buttonCls(steps.findIndex((x) => !x.done) === i ? "primary" : "secondary", "sm")}>
                {s.cta}
              </Link>
            )}
          </li>
        ))}
      </ol>
    </Section>
  );
}
