import { useState } from "react";
import { ArrowUpRight, UsersRound } from "lucide-react";
import { useSearchParams } from "react-router";
import { Avatar } from "../apollo/components/Avatar";
import { PageHead } from "../components/data";
import { Load } from "../components/load";
import { Empty } from "../components/ui";
import { useResource } from "../lib/data";
import { relative } from "../lib/format";
import { accountsUrl, ISSUER } from "../lib/links";
import { useShell } from "../shell";

export function OrgPage() {
  const { viewer, setup } = useShell();
  if (!viewer) return null;
  if (viewer.workspace.personal) return <>
    <PageHead title="Personal workspace"/>
    <Empty title={viewer.workspace.name} action={<a className="orbit-button" href={setup?.issuer || ISSUER}>Your account<ArrowUpRight/></a>}>
      Switch to a team workspace to invite others.
    </Empty>
  </>;
  return <Directory/>;
}

function Directory() {
  const { viewer, setup } = useShell();
  const resource = useResource("members", c => c.members());
  const [params] = useSearchParams();
  const [query, setQuery] = useState("");
  const [team, choose] = useState(params.get("team") || "");
  const [person, select] = useState(params.get("person") || "");
  if (!viewer || !setup) return null;
  const manager = viewer.workspace.role !== "member";
  const manage = accountsUrl(viewer.workspace,"members",setup.issuer);
  return <>
    <PageHead title="Members" actions={<a className="orbit-button" data-size="sm" href={manage}>
      {manager ? "Manage members" : "Workspace"}<ArrowUpRight/></a>}/>
    <div className="panel-scroll">
      <div className="page">
        <div className="view-title"><h1>People and teams</h1><p>{viewer.workspace.name}</p></div>
        <Load r={resource}>{({ members, teams }) => {
          const visible = members.filter(m =>
            (!person || m.id === person) && (!team || m.teams.includes(team))
            && (m.name + " " + m.email).toLowerCase().includes(query.trim().toLowerCase()));
          const selected = members.find(m => m.id === person);
          return <>
            <div className="activity-controls">
              <input type="search" value={query} onChange={e => setQuery(e.target.value)}
                aria-label="Search members" placeholder="Search members" className="orbit-field"/>
              <select className="orbit-field" aria-label="Filter by team" value={team} onChange={e => choose(e.target.value)}>
                <option value="">All teams</option>
                {teams.map(t => <option key={t.id} value={t.id}>{t.name} ({t.members})</option>)}
              </select>
              {(person || team || query) && <button type="button" data-variant="secondary" className="orbit-button"
                onClick={() => { setQuery(""); choose(""); select(""); }}>Clear filters</button>}
            </div>
            <div className="desk-sections">
              <section className="desk-surface">
                <header><h2>{selected ? "Member details" : "Members"}</h2><span>{visible.length}</span></header>
                {visible.map(m => <button key={m.id} className="desk-item" type="button" onClick={() => select(person === m.id ? "" : m.id)}>
                  <Avatar name={m.name} seed={m.id} size="medium" decorative/>
                  <span>{m.name}{m.id === viewer.person.id && " (you)"}
                    {m.email !== m.name && <small>{m.email}</small>}
                    {m.lastSeenAt && <small>Last active {relative(m.lastSeenAt)}</small>}
                  </span>
                  <small>{m.invited ? "Invited" : m.role}</small>
                </button>)}
                {!visible.length && <p>No members match these filters.</p>}
              </section>
              <section className="desk-surface">
                <header><h2>{selected ? "Member’s teams" : "Teams"}</h2></header>
                {teams.filter(t => !selected || selected.teams.includes(t.id)).map(t =>
                  <button type="button" key={t.id} className="desk-item" aria-pressed={t.id === team}
                    onClick={() => { choose(t.id === team ? "" : t.id); select(""); }}>
                    <UsersRound/><span>{t.name}</span><small>{t.members}</small>
                  </button>)}
                {(!teams.length || (selected && !selected.teams.length)) && <p>No teams listed.</p>}
                {manager && <a className="desk-item" href={manage}><span>Manage teams and invitations</span><ArrowUpRight/></a>}
              </section>
            </div>
          </>;
        }}</Load>
      </div>
    </div>
  </>;
}
