import { useState } from "react";
import { useSearchParams } from "react-router";
import { ArrowUpRight, RefreshCw } from "lucide-react";
import { PageHead } from "../components/data";
import { actorName, FeedRow } from "../components/feed";
import { Load } from "../components/load";
import { Empty } from "../components/ui";
import { useResource } from "../lib/data";
import { appName, sentence } from "../lib/format";
import { accountsUrl } from "../lib/links";
import { useShell } from "../shell";

export function WorkPage() {
  const { viewer, setup } = useShell();
  const [params] = useSearchParams();
  const [q, setQuery] = useState(params.get("q") ?? "");
  const [app, setApp] = useState("");
  const [actor, focus] = useState(params.get("actor") === "agent" ? "agent" : "all");
  const work = useResource("work:everything", c => c.work("everything"));
  const applications = [...new Set((work.data?.items ?? []).map(w => w.app))].sort();
  const needle = q.trim().toLowerCase();
  const list = (work.data?.items ?? []).filter(w =>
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
        <div className="view-title"><h1>Workspace activity</h1><p>Search the latest events from your apps.</p></div>
        <div className="activity-controls">
          <input className="orbit-field" type="search" placeholder="Search events" value={q} aria-label="Search events"
            onChange={e => setQuery(e.target.value)}/>
          <select className="orbit-field" aria-label="Filter by app" value={app} onChange={e => setApp(e.target.value)}>
            <option value="">Every app</option>{applications.map(a => <option key={a} value={a}>{appName(a)}</option>)}
          </select>
          <div className="orbit-segments" role="group" aria-label="Activity type">
            {[["all","All"],["user","People"],["agent","Agents"],["system","System"]].map(([id,label]) =>
              <button type="button" key={id} aria-pressed={actor === id} onClick={() => focus(id!)}>{label}</button>)}
          </div>
        </div>
        <Load r={work} rows={6}>{data =>
          list.length ? <section className="desk-surface">
            <header><h2>Recent events</h2><span role="status">{list.length} of {data.items.length}</span></header>
            {list.map(w => <FeedRow key={w.id} w={w}/>)}
          </section> : data.items.length ? <Empty title="No matching events"
            action={<button className="orbit-button" onClick={() => { setQuery(""); setApp(""); focus("all"); }}>Clear filters</button>}/>
          : <Empty title="No activity yet">Your first workspace events will appear here.</Empty>}
        </Load>
      </div>
    </div>
  </>;
}
