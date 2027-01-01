import ecosystem from "../../../../packages/site-kit/ecosystem.json" with { type: "json" };
import workflows from "../../../../integrations/mcp/workflows.lock.json" with { type: "json" };
import { useState } from "react";
import { WorkspaceProduct } from "../products/workspace";
import actions from "../products/titles.json" with { type: "json" };
import { Link, useSearchParams } from "react-router";
import { ArrowLeft, ArrowUpRight, Boxes, ChevronRight, Folder, Link2, ShieldCheck } from "lucide-react";
import { agentInstalls, brands, type Brand, type AgentId } from "@admetos/site-kit";
import { Copy } from "../apollo/components/Copy";
import { SegmentedControl } from "../apollo/components/SegmentedControl";
import { products } from "../apollo/clients";
import { PageHead } from "../components/data";
import { BrandLogo } from "../components/brand-logo";
import { Empty } from "../components/ui";
import { useCollab } from "../lib/collab";
import { appName } from "../lib/format";
import { ISSUER, accountsUrl } from "../lib/links";
import { useShell } from "../shell";

const titles = new Map(Object.entries(actions));
const catalog = new Map(brands.filter(b => b.id !== "admetos" && b.domain).map(b => [b.id, b]));
function name(id: string) {
  return catalog.get(id)?.name ?? appName(id);
}
const services = new Map<string,string>(products);
const jobs = Object.fromEntries(ecosystem.workspaceApps.map(a => [a.id, a.description]));
function DirectConnection({ product }: { product: Brand }) {
  const [host, select] = useState<AgentId>("claude");
  const choices = agentInstalls(product);
  const choice = choices?.find(option => option.id === host);
  if (!product.mcp || !choices || !choice) return null;
  return <section className="desk-surface direct-connection">
    <header><h2>Connect directly to {product.name}</h2></header>
    <p>This server belongs to {product.name}. It uses a separate login and permissions. Check the address in your client before you authorize it.</p>
    <div className="server-address"><code>{product.mcp}</code><Copy text={product.mcp} label="Copy address"/></div>
    <SegmentedControl label="Connection instructions" value={host} onChange={select}
      options={choices.map(c => ({ value: c.id, label: c.id === "claude" ? "Claude Code" : c.id === "grok" ? "xAI API" : c.name }))}/>
    <div className="server-command">
      <span>{choice.language === "shell" ? "Run in a trusted terminal" : "Add to your server-side request"}</span>
      <pre><code>{choice.command}</code></pre>
      <Copy label={choice.language === "shell" ? "Copy command" : "Copy configuration"} text={choice.command}/>
    </div>
    <Link to="/mcp" className="desk-item"><Link2/><span>Use the shared Admetos server<small>Connect to installed workspace services</small></span><ChevronRight/></Link>
  </section>;
}

export function AppsPage() {
  const { viewer, setup } = useShell();
  const [params] = useSearchParams();
  const collaboration = useCollab();
  const id = params.get("app");
  const [filter, choose] = useState("all");
  const [search, find] = useState("");
  if (!viewer || !setup) return null;
  const ws = viewer.workspace;
  const issuer = setup.issuer || ISSUER;
  const manager = ws.role !== "member";
  const installable = manager ? setup.available ?? [] : [];
  const installed = setup.products;
  const names = new Map(installable.map(app => [app.id, app.name]));
  const label = (app: string) => names.get(app) || services.get(app) || name(app);
  const ids = [...new Set([...installed, ...names.keys(), ...catalog.keys(), ...services.keys()])];
  const available = ids.filter(item => !installed.includes(item) && names.has(item));
  const other = ids.filter(item => !installed.includes(item) && !names.has(item));
  const independent = other.filter(id => !services.has(id));
  const tools = other.filter(id => services.has(id));
  const sections = [
    { id: "installed", title: "Installed", ids: installed, intro: "Active installations in " + ws.name + "." },
    { id: "available", title: "Available to install", ids: available, intro: "Review each app’s permissions before you add it." },
    { id: "tools", title: "Tool catalog", ids: tools, intro: "Browse supported services. Actual availability depends on installation and permissions." },
    { id: "directory", title: "Other products", ids: independent, intro: "Try a task here or visit the product. A listing gives it no workspace access." },
  ].filter(s => s.ids.length || s.id === "installed");
  const showing = sections.filter(s => filter === "all" || s.id === filter).map(s => ({
    ...s, ids: s.ids.filter(item => [item, label(item), catalog.get(item)?.tagline, jobs[item], titles.get(item)]
      .some(value => value?.toLowerCase().includes(search.trim().toLowerCase()))),
  })).filter(s => s.ids.length);
  const item = id && ids.includes(id) ? id : null;
  const tasks = workflows.filter(w => w.products.some(p => p.app === item));
  const product = item ? catalog.get(item) : undefined;
  const manage = accountsUrl(ws, "apps", issuer);
  const local: ReadonlyMap<string, string | undefined> = new Map(Object.entries({
    drive: setup.driveEnabled !== false ? "/drive" : undefined,
    connections: setup.services?.connections ? "/connections" : undefined,
    billing: manager ? "/billing" : undefined,
    cards: setup.services?.cards ? accountsUrl(ws, "cards", issuer) : undefined,
    messaging: setup.services?.messaging ? issuer + "/messaging#route-" + encodeURIComponent(ws.slug) : undefined,
    collab: collaboration && setup.driveEnabled !== false ? "/drive" : undefined,
    govern: "/governance",
    candor: "https://candor.sh/auth/login",
    mcp: "/mcp",
    accounts: issuer,
  }));
  const launch = item ? local.get(item) ?? (product?.domain && product.signIn ? "https://" + product.domain + product.signIn : undefined) : undefined;
  return <>
    <PageHead title="Apps" actions={<a className="orbit-button" data-variant="outline" data-size="sm" href={manage}>
      {manager ? "Manage apps" : "Workspace"}<ArrowUpRight/></a>}/>
    <div className="panel-scroll">
      <div className="page" key={item}>
        {item ? <>
          <Link to="/apps" className="desk-text-link"><ArrowLeft size={15}/>All apps</Link>
          <article className="app-detail">
            <BrandLogo brand={item} size={60}/>
            <div className="view-title"><h1>{label(item)}</h1>
              <p>{product?.tagline || jobs[item] || "Workspace app"}</p></div>
            <div className="workspace-buttons">
              {launch && (launch.startsWith("/") ?
                <Link className="orbit-button" to={launch}>
                  {item === "collab" ? "Open file discussions" : item === "govern" ? "Review approvals" : "Open " + label(item)}<ChevronRight/>
                </Link> :
                <a className="orbit-button" href={launch}>Open {label(item)}<ArrowUpRight/></a>)}
              {available.includes(item) && <a className="orbit-button" data-variant={launch ? "outline" : undefined}
                href={issuer + "/install?" + new URLSearchParams({ app: item, org: ws.slug })}>Review installation<ShieldCheck/></a>}
              {product?.domain && launch !== "https://" + product.domain + "/" && <a className="orbit-button" data-variant="outline" href={"https://" + product.domain}>
                Visit {product.name}<ArrowUpRight/></a>}
            </div>
            <WorkspaceProduct id={item}/>
            <section className="desk-surface">
              <header><h2>Workspace access</h2></header>
              <p>{installed.includes(item) ? "Installed in " + ws.name + ". Each client and user still needs separate permissions."
                : available.includes(item) ? "This app is available for review. No access is granted until an administrator finishes the installation."
                : tools.includes(item) ? "Assistant access to this service isn’t listed in " + ws.name + ". You can still explore its tools."
                : "No installation is listed in this workspace."}</p>
              {installed.includes(item) && <a href={manage.split("#")[0] + "#app-" + encodeURIComponent(item)} className="desk-item"><Boxes/><span>Review installation</span><ArrowUpRight/></a>}
              {installed.includes(item) && <a className="desk-item" href={issuer + "/mcp-permissions?" + new URLSearchParams({ org: ws.slug, app: item })}><Link2/><span>Review assistant access</span><ArrowUpRight/></a>}
              {services.has(item) && <Link className="desk-item" to={"/mcp?view=tools&app=" + encodeURIComponent(item)}>
                <Folder/><span>Browse {services.get(item)} tools</span><ChevronRight/></Link>}
            </section>
            {product?.mcp && <DirectConnection key={product.id} product={product}/>}
            {tasks.length > 0 && <section className="desk-surface">
              <header><h2>Tasks with {label(item)}</h2></header>
              {tasks.map(task => <Link className="desk-item" key={task.id} to={"/mcp?view=tasks&task=" + task.id}>
                <Link2/><span>{task.title}<small>{task.question}</small></span><ChevronRight/>
              </Link>)}
            </section>}
          </article>
        </> : <>
          <div className="view-title"><h1>Your apps</h1><p>Search for an app or an action, like “record a decision”.</p></div>
          <div className="activity-controls">
            <input type="search" value={search} placeholder="Search apps or actions" aria-label="Search apps" className="orbit-field" onChange={e => find(e.target.value)}/>
            <SegmentedControl label="Which apps" value={filter} onChange={choose}
              options={[{ id: "all", title: "All" }, ...sections].map(s => ({
                value: s.id, label: s.id === "available" ? "Available" : s.title,
              }))}/>
          </div>
          {!showing.length && <Empty title="No matching apps" action={
            <button className="orbit-button" onClick={() => { choose("all"); find(""); }}>Show all apps</button>
          }/>}
          {showing.map(s => <section key={s.id} className="launcher-section">
            <h2>{s.title}</h2><p>{s.intro}</p>
            <div className="launcher">
              {s.ids.map(app => <Link key={app} to={"/apps?app=" + encodeURIComponent(app)}>
                <BrandLogo brand={app} size={40}/>
                <span><strong>{label(app)}</strong><small>{titles.get(app) || jobs[app] || catalog.get(app)?.tagline || "View app details"}</small></span>
                <ChevronRight size={15}/>
              </Link>)}
            </div>
          </section>)}
        </>}
      </div>
    </div>
  </>;
}
