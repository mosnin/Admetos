import { useState } from "react";
import { Link, useSearchParams } from "react-router";
import { ArrowUpRight, ChevronRight, RefreshCw } from "lucide-react";
import { SegmentedControl } from "../apollo/components/SegmentedControl";
import type { Subject } from "../client/collab";
import type { WorkItem } from "../client/types";
import { Discussion, PresenceStack } from "../components/collab";
import { PageHead } from "../components/data";
import { actorName, FeedRow } from "../components/feed";
import { Load } from "../components/load";
import { Sheet } from "../components/sheet";
import { Empty } from "../components/ui";
import { useResource } from "../lib/data";
import { appName, sentence } from "../lib/format";
import { accountsUrl, destinationFor, parseUrn } from "../lib/links";
import { useShell } from "../shell";

// Only resolve rooms from records returned for this workspace. A deep link is
// a selector, never an instruction to create a room for an arbitrary object.
function recordOf(w: WorkItem): Subject | null {
  if (!w.subject) return null;
  const r = parseUrn(w.subject);
  if (!r) return null;
  const title = w.title || appName(w.app) + " · " + sentence(w.type);
  if (r.app === "drive") return r.kind === "file" ? { kind: "file", id: r.id, title } : null;
  if (r.kind === "call_approval" && ["govern","mcp"].includes(r.app)) return { kind: "approval", id: r.id, title };
  if (r.kind === "agent" && ["govern","accounts","agents"].includes(r.app)) return { kind: "agent", id: r.id, title };
  return { kind: "work", id: w.subject, title };
}

function Details({ w, items, open }: { w: WorkItem; items: WorkItem[]; open: (w: WorkItem) => void }) {
  const { setup } = useShell();
  const target = w.subject && destinationFor(w.subject, setup?.issuer);
  const subject = recordOf(w);
  const siblings = items.filter(other => other.id !== w.id && (
    (w.subject && other.subject === w.subject) || (w.traceId && other.traceId === w.traceId)
  ));
  return <>
    <div className="event-summary">
      <div><small>{appName(w.app)}</small><PresenceStack subject={subject}/></div>
      <h2>{w.title || w.type}</h2>
      <p>{actorName(w)} · {sentence(w.type)}</p>
      <time dateTime={w.time}>{new Date(w.time).toLocaleString()}</time>
      {target && target.kind === "app" && <Link className="orbit-button" to={target.path}>Open record<ChevronRight/></Link>}
      {target && target.kind === "product" && <a className="orbit-button" href={target.href}>
        Open in {appName(w.app)}<ArrowUpRight/>
      </a>}
      <details><summary>Event details</summary>
        <dl>{[["Event",w.id],["Type",w.type],["Record",w.subject],["Trace",w.traceId]].map(([label,value]) =>
          value && <div key={label}><dt>{label}</dt><dd><code>{value}</code></dd></div>)}</dl>
      </details>
    </div>
    {subject && <Discussion subject={subject}/>}
    {siblings.length > 0 && <section className="event-related">
      <h3>Related activity</h3>
      {siblings.map(item => <FeedRow key={item.id} w={item} open={open}/>)}
    </section>}
  </>;
}

const people = [
  { value: "all", label: "All" }, { value: "user", label: "People" },
  { value: "agent", label: "Agents" }, { value: "system", label: "System" },
];

export function WorkPage() {
  const { viewer, setup } = useShell();
  const [params, setParams] = useSearchParams();
  const request = params.get("work");
  const search = params.get("q") || "";
  const [typing, setTyping] = useState({ initial: search, value: search });
  if (typing.initial !== search) setTyping({ initial: search, value: search });
  const q = typing.value;
  const app = params.get("app") || "";
  const actor = people.find(p => p.value === params.get("actor"))?.value ?? "all";
  const filter = (change: Record<string, string>) => {
    const next = new URLSearchParams(params);
    for (const [key, value] of Object.entries(change)) value ? next.set(key, value) : next.delete(key);
    setParams(next, { replace: true, preventScrollReset: true });
  };
  const work = useResource("work:everything", c => c.work("everything"));
  const items = work.data?.items ?? [];
  const applications = [...new Set(items.map(w => w.app))].sort();
  const selected = request && items.find(w => w.id === request || w.subject === request);
  const open = (w: WorkItem) => filter({ work: w.id });
  const needle = q.trim().toLowerCase();
  const list = items.filter(w =>
    (!app || app === w.app) && (actor === "all" || actor === w.actor.kind) &&
    [w.title, w.type, sentence(w.type), w.app, appName(w.app), actorName(w), w.subject]
      .some(value => value?.toLowerCase().includes(needle)));
  return <>
    <PageHead title="Activity" actions={<>
      <button className="orbit-button" data-icon data-variant="ghost" data-size="sm" onClick={work.reload} title="Refresh activity" aria-label="Refresh activity">
        <RefreshCw/>
      </button>
      {viewer && <a className="orbit-button" data-size="sm" data-variant="outline"
        href={accountsUrl(viewer.workspace, "activity", setup?.issuer)}>In Accounts<ArrowUpRight/></a>}
    </>}/>
    <div className="panel-scroll">
      <div className="page">
        <div className="view-title"><h1>Workspace activity</h1><p>Search events or open a record to see related work.</p></div>
        <div className="activity-controls">
          <input className="orbit-field" type="search" placeholder="Search events" value={q} aria-label="Search events"
            onChange={e => setTyping({ initial: search, value: e.target.value })}/>
          <select className="orbit-field" aria-label="Filter by app" value={app} onChange={e => filter({ app: e.target.value })}>
            <option value="">Every app</option>
            {app && !applications.includes(app) && <option value={app}>{appName(app)}</option>}
            {applications.map(a => <option key={a} value={a}>{appName(a)}</option>)}
          </select>
          <SegmentedControl label="Activity type" options={people} value={actor} onChange={value => filter({ actor: value === "all" ? "" : value })}/>
        </div>
        <Load r={work} rows={6}>{data =>
          list.length ? <section className="desk-surface">
            <header><h2>Recent events</h2><span role="status">{list.length} of {data.items.length}</span></header>
            {list.map(w => <FeedRow key={w.id} w={w} open={open}/>)}
          </section> : data.items.length ? <Empty title="No matching events"
            action={<button className="orbit-button" onClick={() => { setTyping({ initial: search, value: "" }); filter({ q: "", app: "", actor: "" }); }}>Clear filters</button>}/>
          : <Empty title="No activity yet">Your first workspace events will appear here.</Empty>}
        </Load>
      </div>
    </div>
    <Sheet open={!!request && !!work.data} title="Activity" onClose={() => filter({ work: "" })}>
      {selected ? <Details key={selected.id} w={selected} items={items} open={open}/>
        : <Empty title="Event unavailable">This record is outside the recent activity you can see in this workspace.</Empty>}
    </Sheet>
  </>;
}
