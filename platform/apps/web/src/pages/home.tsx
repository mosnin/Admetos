import { useState } from "react";
import { Link } from "react-router";
import { ArrowRight, ArrowUpRight, Avatar, Bot, Check, Copy, Folder, Grid2x2, Key, ShieldCheck, Skeleton, Users, WorkspacePlug } from "../apollo";
import type { Home as HomeData, SetupState, Workspace } from "../client/types";
import { ColourPicker, Orb } from "../components/agent";
import { useClient, useResource } from "../lib/data";
import { clientPage, productPage, switchWorkspaceUrl, workspacePage } from "../lib/dashboard";
import { appName, money } from "../lib/format";
import { accountsUrl } from "../lib/links";
import { useShell } from "../shell";
import { FeedRow } from "../components/feed";
import { PageHeader } from "../components/page";
import { buttonCls, Empty, useCrumb } from "../components/ui";
import { BrandLogo } from "../components/brand-logo";
import { Load } from "../components/load";

export function subtitle(h: HomeData): string {
  const waiting = h.waiting.filter((a) => a.mayVote).length;
  const working = h.agents.filter((a) => a.state === "working").length;
  const parts: string[] = [];
  if (waiting) parts.push(`${waiting} ${waiting === 1 ? "decision waits" : "decisions wait"} on you`);
  if (working) parts.push(`${working} ${working === 1 ? "agent" : "agents"} working`);
  if (h.spend.budgetMicros) parts.push(`${money(h.spend.periodSpendMicros)} of ${money(h.spend.budgetMicros)} spent this month`);
  return parts.join(", ") || "Nothing needs you";
}


function Access({ws, state, onSaved, reload}: {ws:Workspace;state?:SetupState;onSaved:(state:SetupState)=>void;reload:()=>void}) {
  const [copied, mark] = useState(false);
  const agent = state?.agent;
  const client = useClient();
  const [saving, busy] = useState(false);
  const [message, report] = useState("");
  async function pick(color:number) {
    if (!agent || !state || saving || ws.role === "member") return;
    busy(true);
    report("");
    try {
      const {orb} = await client.setAgentColor(agent.id, color);
      if (orb !== null) onSaved({ ...state, agent:{...agent,orb} });
      else reload();
      report("Color saved");
    } catch {
      report("Couldn’t save the color. Try again.");
    } finally { busy(false); }
  }
  const [copyFailed, fallback] = useState(false);
  const copy = async () => {
    if (!state?.mcpUrl) return;
    try {
      await navigator.clipboard.writeText(state.mcpUrl);
      mark(true); fallback(false);
      setTimeout(()=>mark(false), 1800);
    } catch {fallback(true);}
  };
  return <section className="ws-access">
    <h3>Agent access</h3>
    {agent
      ? <a className="ws-action" href={workspacePage(ws.slug,"agents")+"&agent="+encodeURIComponent(agent.id)}>
          <Orb agent={agent} label={agent.name} size={32}/>
          <span><strong>{agent.name}</strong><small>View permissions and activity</small></span><ArrowRight size={16}/>
        </a>
      : state && ws.role !== "member" ? <Link className="ws-action" to="/welcome">
        <Bot size={19}/><span><strong>Set up an agent</strong><small>Name it and choose its products</small></span><ArrowRight size={16}/>
      </Link> : <a className="ws-action" href={workspacePage(ws.slug,"agents")}><Bot size={18}/>Review agent access<ArrowRight size={16}/></a>}
    {agent && ws.role !== "member" && <details className="agent-color">
      <summary>Agent color</summary>
      <ColourPicker agent={agent} label="Agent color" onPick={pick} disabled={saving}/>
      <span role="status">{message}</span>
    </details>}
    <a className="ws-action" href={clientPage(ws.slug)}>
      <Key size={18}/><span><strong>Connect an AI client</strong><small>Choose its access and expiration</small></span><ArrowUpRight size={16}/>
    </a>
    {state?.mcpUrl && <div className="mcp-copy">
      <label htmlFor="mcp-url">MCP server address</label>
      <div><input id="mcp-url" readOnly value={state.mcpUrl} onFocus={e=>e.currentTarget.select()}/>
      <button type="button" className="ws-icon" aria-label="Copy MCP server address" onClick={copy}>
        {copied ? <Check size={16}/> : <Copy size={16}/>}
      </button></div>
      <span role="status">{copied ? "Copied" : copyFailed ? "Select the address and copy it from the field." : ""}</span>
    </div>}
  </section>;
}

function Products({ws,state}:{ws:Workspace;state:SetupState}) {
  const browse = workspacePage(ws.slug,"products");
  if (!state.products.length) return <Empty icon={<Grid2x2 size={24}/>} title="Connect your first product"
    action={<a href={browse} className={buttonCls("primary")}>Browse products</a>}>
    {ws.role === "member" ? "Explore the catalog and ask your workspace owner for access." : "Choose a product and review the access it requests."}
  </Empty>;
  return <div className="ws-products">{state.products.map(id=>
    <a className="ws-product" key={id} href={productPage(ws.slug,id)}>
      <BrandLogo brand={id} size={39}/><span>{appName(id)}</span><ArrowUpRight size={16}/>
    </a>
  )}</div>;
}

export function HomePage() {
  const {viewer} = useShell();
  const setup = useResource("setup", c => c.setup());
  const activity = useResource("work:everything", c => c.work("everything"));
  useCrumb("Home");
  if (!viewer) return null;
  const ws = viewer.workspace;
  const state = setup.data;
  const browse = workspacePage(ws.slug,"products");
  return <div className="panel-scroll">
    <PageHeader title="Home" subtitle={ws.personal ? "Personal workspace" : ws.name}/>
    <div className="page ws-home">
      <div className="ws-identity">
        <div><h2>{ws.name}</h2><p>{ws.personal ? "Personal workspace" : "Shared workspace"} · {ws.role}</p></div>
        <a className={buttonCls("secondary","sm")} href={switchWorkspaceUrl}>Switch workspace</a>
      </div>
      {state && !state.done && ws.role !== "member" && <Link to="/welcome" className="ws-start">
        <Avatar seed={ws.id} kind="agent" shape="square" size={40} name="Setup"/>
        <span><strong>Finish setting up {ws.name}</strong><small>Choose products, create an agent and connect your AI client.</small></span>
        <ArrowRight size={19}/>
      </Link>}
      <section aria-labelledby="apps-title">
        <header><h3 id="apps-title">Connected products</h3>
          <a href={browse}>Browse products <ArrowRight size={15}/></a></header>
        {state ? <Products ws={ws} state={state}/> : setup.status==="loading" ?
          <Skeleton height={80} radius={14}/> :
          <a className="ws-action" href={browse}><Grid2x2 size={19}/>View workspace products and permissions<ArrowUpRight size={16}/></a>}
      </section>
      <div className="ws-overview">
        <section>
          <header><h3>Recent activity</h3><Link to="/work">View all <ArrowRight size={15}/></Link></header>
          {activity.status === "error" ?
            <Empty title="The product feed could not load." action={<a className={buttonCls("secondary")} href={workspacePage(ws.slug,"activity")}>Open workspace activity</a>}/> :
            <Load r={activity} rows={4}>{page=> page.items.length ?
              <ol className="feed">{page.items.slice(0,6).map(w=><FeedRow key={w.id} w={w} byName={new Map()}/>)}</ol> :
              <Empty title="No recent product activity" action={<Link className={buttonCls("secondary")} to="/drive">Open Drive</Link>}>
                New events from your connected products will appear here.
              </Empty>}
            </Load>}
        </section>
        <Access ws={ws} state={state} onSaved={setup.set} reload={setup.reload}/>
      </div>
      <section>
        <header><h3>Workspace tools</h3></header>
        <div className="ws-shortcuts">
          <Link to="/drive"><Folder size={18}/>Drive</Link>
          <a href={workspacePage(ws.slug,"approvals")}><ShieldCheck size={18}/>Approvals</a>
          <Link to="/connections"><WorkspacePlug size={18}/>Connections</Link>
          {ws.personal ? <a href={accountsUrl(ws,"account")}><Users size={18}/>Account security</a> : <Link to="/org"><Users size={18}/>Members</Link>}
        </div>
      </section>
    </div>
  </div>;
}
