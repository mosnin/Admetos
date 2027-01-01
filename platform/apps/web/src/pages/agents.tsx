import { useState } from "react";
import { Link, useLocation, useParams } from "react-router";
import { Activity, ArrowLeft, ArrowRight, ArrowUpRight, Bot, ChevronRight, MessagesSquare, ShieldCheck } from "lucide-react";
import { ColourPicker, Orb } from "../components/agent";
import { useClient, useOnline, useRefresh } from "../lib/data";
import { PageHead } from "../components/data";
import { Empty } from "../components/ui";
import { accountsUrl, ISSUER } from "../lib/links";
import { useShell } from "../shell";
import type { WorkspaceAgent } from "../client/types";

export function AgentsPage() {
  const { viewer, setup } = useShell();
  const params = useParams();
  const location = useLocation();
  const messaging = location.pathname.startsWith("/chat");
  const [query, find] = useState("");
  if (!viewer || !setup) return null;
  const ws = viewer.workspace;
  const issuer = setup.issuer || ISSUER;
  const manager = ws.role !== "member";
  const agents: WorkspaceAgent[] = setup.principals ?? [];
  const roster = agents.filter(a => a.name.toLowerCase().includes(query.toLowerCase().trim()));
  const agent = agents.find(a => a.id === params.id);
  const action = manager && !setup.agent
    ? <Link className="orbit-button" to="/welcome?step=agent">Set up an agent<ArrowRight/></Link>
    : <Link to="/mcp" className="orbit-button">Connect an assistant<ArrowRight/></Link>;
  const permissions = issuer + "/mcp-permissions?" + new URLSearchParams({ org: ws.slug });
  return <>
    <PageHead title={messaging ? "Messages" : "Agents"} actions={setup.services?.messaging
      ? <a className="orbit-button" data-size="sm" data-variant="outline" href={issuer + "/messaging#route-" + encodeURIComponent(ws.slug)}>
          Channels<ArrowUpRight/></a> : null}/>
    <div className="panel-scroll">
      <div className="page">
        {messaging && <section className="desk-surface agent-channels">
          <header><h2>Message an agent</h2></header>
          <p>{setup.services?.messaging
            ? "Connect a verified channel in Accounts and choose an agent to receive your messages."
            : "Use an approved assistant to talk to your workspace. Messaging channels are unavailable here."}</p>
          {setup.services?.messaging
            ? <a className="desk-item" href={issuer + "/messaging#route-" + encodeURIComponent(ws.slug)}><MessagesSquare/><span>Set up messaging</span><ArrowUpRight/></a>
            : <Link className="desk-item" to="/mcp"><Bot/><span>Choose an assistant</span><ArrowRight/></Link>}
        </section>}
        {params.id ? agent ? <>
          <Link className="desk-text-link" to="/agents"><ArrowLeft size={16}/>Agents</Link>
          <div className="app-detail">
            <Orb agent={agent} size={64}/>
            <div className="view-title"><h1>{agent.name}</h1><p>{agent.revoked ? "Revoked" : "Registered"} · {ws.name}</p></div>
            <section className="desk-surface">
              <header><h2>Agent identity</h2></header>
              <p><code>{agent.id}</code></p>
              {manager && !agent.revoked && setup.agent?.id === agent.id && <AgentColor agent={setup.agent}/>}
              {!agent.revoked && setup.services?.messaging && <a className="desk-item" href={issuer + "/messaging#route-" + encodeURIComponent(ws.slug)}>
                <MessagesSquare/><span>Choose a messaging agent<small>Review routing for {ws.name} in Accounts</small></span><ArrowUpRight/>
              </a>}
              {!agent.revoked && manager && <a className="desk-item"
                href={permissions + "&target=" + encodeURIComponent("agent:" + agent.id)}>
                <ShieldCheck/><span>Review tool and input limits</span><ArrowUpRight/>
              </a>}
              {manager && setup.services?.approvals && <a className="desk-item" href={accountsUrl(ws, "autonomy", issuer)}>
                <Activity/><span>Workspace decision history</span><ArrowUpRight/></a>}
              <Link to="/work?actor=agent" className="desk-item"><Bot/><span>All agent activity</span><ChevronRight/></Link>
            </section>
          </div>
        </> : <Empty title="Agent unavailable" action={<Link to="/agents" className="orbit-button">Open agents</Link>}>
          This identity is outside the current list. Check your role and workspace.
        </Empty> : <>
          <div className="view-title"><h1>Workspace agents</h1>
            <p>{manager ? "Review who can act in " + ws.name + " and set limits for each agent."
              : "Owners and admins manage the agent directory. You can connect a personal assistant with your own permissions."}</p>
          </div>
          {agents.length > 0 ? <>
            <div className="activity-controls">
              <input type="search" value={query} className="orbit-field" placeholder="Search agents" aria-label="Search agents"
                onChange={e => find(e.target.value)}/>
              <a href={permissions} className="orbit-button" data-variant="outline">Manage permissions<ArrowUpRight/></a>
            </div>
            <section className="desk-surface">
              <header><h2>Registered identities</h2><span>{roster.length}</span></header>
              {roster.map(a => <Link key={a.id} className="desk-item" to={"/agents/" + encodeURIComponent(a.id)}>
                <Orb agent={a} size={30}/><span>{a.name}<small>ID ending {a.id.slice(-6)}</small></span>
                <small>{a.revoked ? "Revoked" : "Registered"}</small><ChevronRight/>
              </Link>)}
              {!roster.length && <p>No agents match this search.</p>}
            </section>
          </> : <Empty icon={<Bot size={28}/>} title={manager && setup.principals ? "No agents registered" : "Work through your assistant"} action={action}>
            {manager && setup.principals ? "Start with an agent identity or connect your own assistant." : "Choose a client and review your permissions."}
          </Empty>}
        </>}
      </div>
    </div>
  </>;
}
function AgentColor({ agent }: { agent: { id: string; name: string; orb: number } }) {
  const client = useClient();
  const refresh = useRefresh();
  const online = useOnline();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState(false);
  async function save(color: number) {
    if (saving || !online) return;
    setSaving(true);
    setError(false);
    try {
      await client.setAgentColor(agent.id, color);
      refresh();
    } catch { setError(true); }
    finally { setSaving(false); }
  }
  return <div className="agent-appearance">
    <ColourPicker agent={agent} disabled={saving || !online} label="Identity color" onPick={save}/>
    {error && <p role="alert">Couldn’t save the color. Try again.</p>}
  </div>;
}
