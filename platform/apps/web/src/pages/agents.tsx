// Screen: an agent's owner asks "are my agents up, and are they doing well?". Primary: add an agent.
// Behind a disclosure: paused and offline agents fold; runs, mandates and spend are one level down.
// Adapted from yoji (Apache-2.0): grouped list with sticky group headers and the row anatomy.
import { useState } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router";
import type { Agent, AgentState } from "../client/types";
import { Orb, STATE_WORD } from "../components/agent";
import { Add, ArrowRight, Chat, ChevronLeft, Pause, Play } from "../components/icons";
import { LiveNumber } from "../components/live-number";
import { Load } from "../components/load";
import { Button, EmptyLine, EmptyState, Figure, Group, IconButton, Pill, Row, Sheet, ViewHeader } from "../components/ui";
import { useClient, useOnline, useResource } from "../lib/data";
import { appName, dollars, money, relative, short } from "../lib/format";
import { useShell } from "../shell";

const ORDER: AgentState[] = ["working", "idle", "paused", "offline"];

/** Share of graded claims that were met, or null when nothing was graded. */
export function metShare(a: Agent): number | null {
  const s = a.scorecard;
  if (!s) return null;
  const graded = s.met + s.missed + s.refuted;
  return graded ? s.met / graded : null;
}

export function AgentsPage() {
  const { openNav } = useShell();
  const agents = useResource("agents", (c) => c.agents());
  const [params, setParams] = useSearchParams();
  const adding = params.has("add");
  const sub = agents.status === "ready" ? `${agents.data.length} ${agents.data.length === 1 ? "agent" : "agents"}${agents.data.some((a) => a.state === "working") ? `, ${agents.data.filter((a) => a.state === "working").length} working` : ""}` : undefined;
  return (
    <>
      <ViewHeader title="Agents" sub={sub} onMenu={openNav} actions={<Button variant="primary" size="sm" icon={Add} onClick={() => setParams({ add: "1" })}>Add agent</Button>} />
      <div className="panel-scroll">
        <Load r={agents} rows={6}>
          {(list) =>
            list.length ? (
              <div className="tl">
                {ORDER.map((state) => {
                  const rows = list.filter((a) => a.state === state);
                  if (!rows.length) return null;
                  return (
                    <Group key={state} title={STATE_WORD[state]} count={<LiveNumber value={rows.length} />} defaultOpen={state !== "offline"}>
                      {rows.map((a) => (
                        <AgentRow key={a.id} a={a} />
                      ))}
                    </Group>
                  );
                })}
              </div>
            ) : (
              <EmptyState title="No agents yet" line="Agents you own or may use show up here, wherever they run." action={<Button variant="primary" icon={Add} onClick={() => setParams({ add: "1" })}>Add agent</Button>} />
            )
          }
        </Load>
      </div>
      <AddAgentSheet open={adding} onClose={() => setParams({}, { replace: true })} />
    </>
  );
}

function AgentRow({ a }: { a: Agent }) {
  const met = metShare(a);
  return (
    <Row
      href={`/agents/${a.id}`}
      lead={<Orb agent={a} />}
      title={a.name}
      sub={a.state === "working" ? <span className="t-shimmer">{a.doing}</span> : (a.doing ?? `Last active ${relative(a.lastActiveAt)}`)}
      end={
        <>
          <span className="max-md:hidden">
            <Pill>{a.home.label}</Pill>
          </span>
          {met !== null ? <span className="t-meta tabular w-16 text-right text-muted-foreground max-sm:hidden">{Math.round(met * 100)}% met</span> : null}
          <span className="tabular w-16 text-right text-[0.8125rem]">{money(a.spendMicros)}</span>
        </>
      }
    />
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
    <Sheet open={open} onClose={onClose} title="Add an agent">
      <div className="py-2">
        {ways.map((w) => (
          <Row key={w.title} href={w.href} title={w.title} sub={w.sub} end={w.href ? <ArrowRight size={16} className="text-faint" /> : <Pill>Coming</Pill>} />
        ))}
      </div>
    </Sheet>
  );
}

// Screen: an agent's owner asks "is this agent up, what did it do, what may it do?". Primary: pause or resume.
export function AgentPage() {
  const { id = "" } = useParams();
  const { openNav } = useShell();
  const client = useClient();
  const online = useOnline();
  const navigate = useNavigate();
  const r = useResource(`agent:${id}`, (c) => c.agent(id));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const a = r.status === "ready" ? r.data.agent : null;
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
    <>
      <ViewHeader
        onMenu={openNav}
        title={
          <span className="flex items-center gap-2">
            <IconButton icon={ChevronLeft} label="Agents" onClick={() => navigate("/agents")} className="-ml-2 max-sm:hidden" />
            {a ? <Orb agent={a} size={20} /> : null}
            {a?.name ?? "Agent"}
          </span>
        }
        sub={a ? `${STATE_WORD[a.state]}, ${a.home.label}` : undefined}
        actions={
          a ? (
            <>
              <Link to={`/chat/${a.id}`} className="press hit grid size-7 place-items-center rounded-lg text-muted-foreground hover:bg-[var(--section)]" aria-label={`Chat with ${a.name}`} title={`Chat with ${a.name}`}>
                <Chat size={16} />
              </Link>
              <Button size="sm" variant={a.state === "paused" ? "primary" : "secondary"} icon={a.state === "paused" ? Play : Pause} disabled={busy || !online} onClick={toggle}>
                {a.state === "paused" ? "Resume" : "Pause"}
              </Button>
            </>
          ) : null
        }
      />
      <div className="panel-scroll">
        <Load r={r}>
          {({ agent, runs, mandates, connections }) => {
            const met = metShare(agent);
            return (
              <>
                {error ? <p role="alert" className="border-b border-border px-6 py-2 text-[0.8125rem] text-destructive">{error}</p> : null}
                {agent.doing ? <p className="px-6 pt-5 text-[0.9375rem]">{agent.state === "working" ? <span className="t-shimmer">{agent.doing}</span> : agent.doing}</p> : null}
                <div className="grid grid-cols-2 border-b border-border md:grid-cols-4">
                  <Figure label="Spent this period">
                    <LiveNumber value={dollars(agent.spendMicros)} format={{ style: "currency", currency: "USD" }} />
                  </Figure>
                  <Figure label="Calls today">
                    <LiveNumber value={agent.callsToday} />
                  </Figure>
                  <Figure label="Asked people, 30 days">
                    <LiveNumber value={agent.asked30d} />
                  </Figure>
                  <Figure label="Claims met" hint={agent.scorecard ? `${agent.scorecard.met} of ${agent.scorecard.met + agent.scorecard.missed + agent.scorecard.refuted} graded` : "Nothing graded yet"}>
                    {met !== null ? <LiveNumber value={met} format={{ style: "percent" }} /> : <span className="text-faint">None</span>}
                  </Figure>
                </div>
                <div className="tl">
                  <Group title="Runs" count={runs.length}>
                    {runs.length ? (
                      runs.map((run) => (
                        <Row
                          key={run.id}
                          title={run.title}
                          sub={`${appName(run.app)}, started ${relative(run.startedAt)}`}
                          end={
                            <>
                              <Pill tone={run.outcome === "failed" ? "danger" : run.outcome === "held" ? "warning" : run.outcome === "succeeded" ? "success" : undefined}>
                                {run.outcome === "running" ? "Running" : run.outcome === "held" ? "Waiting on you" : run.outcome === "failed" ? "Failed" : "Done"}
                              </Pill>
                              <span className="t-meta tabular w-8 text-right text-faint">{short(run.startedAt)}</span>
                            </>
                          }
                        />
                      ))
                    ) : (
                      <EmptyLine>No runs yet.</EmptyLine>
                    )}
                  </Group>
                  <Group title="May do" count={mandates.length}>
                    {mandates.length ? (
                      mandates.map((m) => <Row key={m.id} href={`/governance/mandates?mandate=${m.id}`} title={m.tools.join(", ")} sub={`${m.limits}, until ${new Date(m.expiresAt).toLocaleDateString("en-US", { month: "short", day: "numeric" })}`} end={<span className="t-meta tabular text-faint">{Math.round(m.usedShare * 100)}% used</span>} />)
                    ) : (
                      <EmptyLine>No standing mandates. Each change it makes asks first.</EmptyLine>
                    )}
                  </Group>
                  <Group title="Can use" count={connections.length}>
                    {connections.length ? connections.map((c) => <Row key={c.id} href="/connections" title={c.label} sub={c.account ?? undefined} />) : <EmptyLine>No connections granted.</EmptyLine>}
                  </Group>
                </div>
              </>
            );
          }}
        </Load>
      </div>
    </>
  );
}
