import { RowAction } from "../components/actions";
// Screen: a person asks "what are my agents doing across my products, and how is it going?". Primary: open
// the piece of work that needs them. The records are one table (state tabs, search, product, agent, date);
// under it, the activity feed says who did what, day by day.
import { useMemo, useState } from "react";
import { useCollab } from "../lib/collab";
import { dashboardPilot } from "../lib/dashboard";
import { Link, useSearchParams } from "react-router";
import type { WorkFilter } from "../client/port";
import type { Agent, LiveWork, WorkItem } from "../client/types";
import { actorName, FeedRow } from "../components/feed";
import { CircleCheck as CheckCircle, WorkspaceHourglass as Hourglass, Play, Wallet } from "@orbit/core/icons";
import { FilterMenu, PageHead, SearchField, Section, Sparkbars, StatTile, TickMeter } from "../components/data";
import { LiveNumber } from "../components/live-number";
import { Load } from "../components/load";
import { buttonCls, Empty, Segmented } from "../components/ui";
import { FileAssignments } from "./files/work-items";
import { WorkTable } from "../components/work-table";
import { useClient, useResource } from "../lib/data";
import { appName, money, now, sentence } from "../lib/format";
import { EmptyNote } from "../components/page";

export function dayOf(iso: string, at: number = now()): string {
  const d = new Date(iso);
  const today = new Date(at);
  const start = (x: Date) => Date.UTC(x.getUTCFullYear(), x.getUTCMonth(), x.getUTCDate());
  const days = Math.round((start(today) - start(d)) / 86_400_000);
  if (days <= 0) return "Today";
  if (days === 1) return "Yesterday";
  return d.toLocaleDateString("en-US", { weekday: "long", month: "short", day: "numeric", timeZone: "UTC" });
}

export function groupByDay(items: WorkItem[], at?: number): [string, WorkItem[]][] {
  const out = new Map<string, WorkItem[]>();
  for (const w of items) {
    const k = dayOf(w.time, at);
    out.set(k, [...(out.get(k) ?? []), w]);
  }
  return [...out];
}

const WEEK = 7 * 86_400_000;

/** The line under the title: how much work, where, and what of it needs the person. */
export function workSummary(list: LiveWork[]): string {
  if (!list.length) return "Nothing yet";
  const apps = new Set(list.map((w) => w.app)).size;
  const n = (s: LiveWork["state"][]) => list.filter((w) => s.includes(w.state)).length;
  const weekFailed = list.filter((w) => (w.state === "failed" || w.state === "canceled") && Date.parse(w.updatedAt) >= now() - WEEK).length;
  return [
    `${list.length} pieces of work in ${apps} ${apps === 1 ? "product" : "products"}`,
    n(["running", "queued"]) ? `${n(["running", "queued"])} running` : null,
    n(["waiting"]) ? `${n(["waiting"])} waiting on you` : null,
    weekFailed ? `${weekFailed} stopped this week` : null,
  ]
    .filter(Boolean)
    .join(" · ");
}

export function WorkPage() {
  const [params] = useSearchParams();
  const collaboration = useCollab();
  if (params.get("fileWork") === "open") return (
    <div className="panel-scroll">
      <div className="page">
        <PageHead title="File assignments" actions={dashboardPilot
          ? <Link to="/files?view=inbox" className={buttonCls("secondary", "sm")}>Files inbox</Link>
          : <Link to="/work" className={buttonCls("secondary", "sm")}>All work</Link>} />
        {collaboration ? <FileAssignments work /> :
          <Empty title="File assignments are unavailable">Open the Files inbox to see requests and activity in this workspace.</Empty>}
      </div>
    </div>
  );
  return <AllWork />;
}

function AllWork() {
  const records = useResource("records", (c) => c.records());
  const agents = useResource("agents", (c) => c.agents());
  const waiting = records.status === "ready" ? records.data.filter((w) => w.state === "waiting").length : 0;
  return (
    <div className="panel-scroll">
      <div className="page">
        <PageHead
          title="Work"
          sub={records.status === "ready" && records.data.length ? workSummary(records.data) : " "}
          actions={
            waiting ? (
              <Link to="/governance" className={buttonCls("primary", "sm")}>
                Review {waiting} waiting
              </Link>
            ) : null
          }
        />
        <FileAssignments work />
        {dashboardPilot && records.status === "error" && records.error.code === "pending"
          ? <Activity agents={agents.status === "ready" ? agents.data : []} />
          : <Load r={records} rows={8}>
          {(list) =>
            list.length ? (
              <>
                <WorkKpis list={list} />
                <Records list={list} />
                <Activity agents={agents.status === "ready" ? agents.data : []} />
              </>
            ) : (
              <Empty title="No work yet from agents">What your agents do in any product shows up here as it happens: deals, pull requests, calls, tasks.</Empty>
            )
          }
        </Load>}
      </div>
    </div>
  );
}

function WorkKpis({ list }: { list: LiveWork[] }) {
  const running = list.filter((w) => w.state === "running" || w.state === "queued");
  const stepsDone = running.reduce((n, w) => n + (w.steps?.done ?? 0), 0);
  const stepsAll = running.reduce((n, w) => n + (w.steps?.total ?? 0), 0);
  const waiting = list.filter((w) => w.state === "waiting");
  const oldest = [...waiting].sort((a, b) => Date.parse(a.updatedAt) - Date.parse(b.updatedAt))[0];
  const week = list.filter((w) => Date.parse(w.updatedAt) >= now() - WEEK);
  const finished = week.filter((w) => w.state === "succeeded" || w.state === "failed");
  const done = finished.filter((w) => w.state === "succeeded").length;
  const perDay = Array.from({ length: 7 }, (_, i) => {
    const end = now() - (6 - i) * 86_400_000;
    const day = week.filter((w) => w.state === "succeeded" && Date.parse(w.updatedAt) <= end && Date.parse(w.updatedAt) > end - 86_400_000).length;
    return day;
  });
  const top = Math.max(1, ...perDay);
  const spent = week.reduce((n, w) => n + w.spendMicros, 0);
  const priciest = [...week].sort((a, b) => b.spendMicros - a.spendMicros)[0];
  return (
    <div className="kpis">
      <StatTile
        icon={Play}
        label="Running now"
        value={<LiveNumber value={running.length} />}
        meter={stepsAll ? <TickMeter value={stepsDone} max={stepsAll} label="Steps done across running work" tone="accent" /> : null}
        foot={stepsAll ? `${stepsDone} of ${stepsAll} declared steps done` : "Nothing declared its steps"}
      />
      <StatTile
        icon={Hourglass}
        label="Waiting on you"
        tone={waiting.length ? "attention" : undefined}
        value={<LiveNumber value={waiting.length} />}
        foot={oldest ? `Oldest: ${oldest.title}` : "Nothing is held"}
        href={waiting.length ? "/governance" : undefined}
      />
      <StatTile
        icon={CheckCircle}
        label="Done this week"
        value={
          <>
            <LiveNumber value={done} />
            {finished.length ? <span className="st-of"> of {finished.length} finished</span> : null}
          </>
        }
        meter={<Sparkbars values={perDay.map((d) => d / top)} label={`Work done per day: ${perDay.join(", ")}`} />}
        foot={finished.length - done ? `${finished.length - done} failed` : "None failed"}
      />
      <StatTile
        icon={Wallet}
        label="Spent this week"
        value={<LiveNumber value={spent / 1_000_000} format={{ style: "currency", currency: "USD" }} />}
        foot={priciest && priciest.spendMicros ? `Most on ${priciest.title}, ${money(priciest.spendMicros)}` : "No spend this week"}
      />
    </div>
  );
}

function Records({ list }: { list: LiveWork[] }) {
  const [app, setApp] = useState("any");
  const [agent, setAgent] = useState("any");
  const apps = useMemo(() => [...new Set(list.map((w) => w.app))].sort((a, b) => appName(a).localeCompare(appName(b))), [list]);
  const agents = useMemo(() => [...new Map(list.map((w) => [w.agent.id, w.agent.name])).entries()].sort((a, b) => a[1].localeCompare(b[1])), [list]);
  const narrowed = useMemo(() => list.filter((w) => (app === "any" || w.app === app) && (agent === "any" || w.agent.id === agent)), [list, app, agent]);
  return (
    <WorkTable
      work={narrowed}
      title="All work"
      size={12}
      initialDays={30}
      empty={app !== "any" || agent !== "any" ? "No work here with these filters." : undefined}
      filters={
        <>
          <FilterMenu label="Product" value={app} options={[{ value: "any", label: "Every product" }, ...apps.map((a) => ({ value: a, label: appName(a) }))]} onChange={setApp} />
          <FilterMenu label="Agent" value={agent} options={[{ value: "any", label: "Every agent" }, ...agents.map(([id, name]) => ({ value: id, label: name }))]} onChange={setAgent} />
        </>
      }
    />
  );
}

const FEEDS: { value: WorkFilter; label: string }[] = [
  { value: "everything", label: "Everything" },
  { value: "agents", label: "Agents" },
  { value: "mine", label: "Mine" },
];

/** Who did what across products, day by day, with more on request (the activity API pages by cursor). */
function Activity({ agents }: { agents: Agent[] }) {
  const client = useClient();
  const [filter, setFilter] = useState<WorkFilter>("everything");
  const [params] = useSearchParams();
  const query = params.get("q") ?? "";
  const [search, setSearch] = useState({ query, text: query });
  const q = search.query === query ? search.text : query;
  const setQ = (text: string) => setSearch({ query, text });
  const first = useResource(`work:${filter}`, (c) => c.work(filter));
  const [more, setMore] = useState<{ key: string; items: WorkItem[]; next: string | null } | null>(null);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const byName = useMemo(() => new Map(agents.map((a) => [a.name, a])), [agents]);
  const loadMore = async (next: string) => {
    setBusy(true);
    setFailed(false);
    try {
      const page = await client.work(filter, next);
      setMore((m) => ({ key: filter, items: [...(m?.key === filter ? m.items : []), ...page.items], next: page.next }));
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Section title="Activity" meta={dashboardPilot ? "Connected products" : "Who did what, across every product"} flush>
      <div className="tbar">
        <Segmented label="Whose activity" value={filter} onChange={setFilter} options={dashboardPilot ? FEEDS.filter((f) => f.value !== "mine") : FEEDS} />
        <div className="tbar-r">
          <SearchField label="Search activity" value={q} onChange={setQ} className="w-44 max-md:w-full" />
        </div>
      </div>
      <Load r={first} rows={6}>
        {(page) => {
          const extra = more?.key === filter ? more : null;
          const items = [...page.items, ...(extra?.items ?? [])];
          const next = extra ? extra.next : page.next;
          const needle = q.trim().toLowerCase();
          const shown = needle ? items.filter((w) => `${actorName(w)} ${sentence(w.type)} ${w.title ?? ""} ${appName(w.app)}`.toLowerCase().includes(needle)) : items;
          return (
            <>
              {shown.length ? (
                <div className="feed">
                  {groupByDay(shown).map(([day, rows]) => (
                    <section key={day} aria-label={day}>
                      <h3 className="feed-day">{day}</h3>
                      <ol>
                        {rows.map((w) => (
                          <FeedRow key={w.id} w={w} byName={byName} />
                        ))}
                      </ol>
                    </section>
                  ))}
                </div>
              ) : (
                <EmptyNote>{needle ? `Nothing matches “${q}”.` : filter === "mine" ? "You have not changed anything yet." : dashboardPilot ? "No matching product activity has been reported." : "Nothing has happened yet."}</EmptyNote>
              )}
              <div className="tfoot">
                <span className="t-meta tabular text-faint">
                  {shown.length} {shown.length === 1 ? "change" : "changes"}
                  {failed ? " · the next page did not load" : ""}
                </span>
                {next ? (
                  <RowAction type="button" className={buttonCls("secondary", "sm")} disabled={busy} onClick={() => void loadMore(next)}>
                    {failed ? "Try again" : busy ? "Loading" : "Show older"}
                  </RowAction>
                ) : (
                  <span className="t-meta text-faint">That is everything</span>
                )}
              </div>
            </>
          );
        }}
      </Load>
    </Section>
  );
}
