import { useState } from "react";
import { Link, useSearchParams } from "react-router";
import { ArrowLeft, ArrowUpRight, Boxes, ChevronRight, Folder, Link2, ShieldCheck } from "lucide-react";
import { brands } from "@admetos/site-kit";
import { SegmentedControl } from "../apollo/components/SegmentedControl";
import { products } from "../apollo/clients";
import { PageHead } from "../components/data";
import { BrandLogo } from "../components/brand-logo";
import { Empty } from "../components/ui";
import { appName } from "../lib/format";
import { ISSUER, accountsUrl } from "../lib/links";
import { useShell } from "../shell";

const catalog = new Map(brands.filter(b => b.id !== "admetos" && b.domain).map(b => [b.id, b]));
function name(id: string) {
  return catalog.get(id)?.name ?? appName(id);
}
const services = new Map<string,string>(products);
const jobs: Record<string,string> = {
  drive: "Store, search and share files with your team.",
  connections: "Choose which outside services your workspace can use.",
  billing: "Review balances, charges and workspace budgets.",
  collab: "Follow discussions and activity on shared files.",
  cards: "Review payment methods and spending access.",
  candor: "Work with evidence, access requests and disclosure controls.",
  messaging: "Connect communication channels to your agents.",
  research: "Review research tasks and results.",
};
export function AppsPage() {
  const { viewer, setup } = useShell();
  const [params] = useSearchParams();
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
    { id: "directory", title: "Other products", ids: independent, intro: "Visit the individual product. A listing here gives it no access to your workspace." },
  ].filter(s => s.ids.length || s.id === "installed");
  const showing = sections.filter(s => filter === "all" || s.id === filter).map(s => ({
    ...s, ids: s.ids.filter(item => [item, label(item), catalog.get(item)?.tagline, jobs[item]]
      .some(value => value?.toLowerCase().includes(search.trim().toLowerCase()))),
  })).filter(s => s.ids.length);
  const item = id && ids.includes(id) ? id : null;
  const product = item ? catalog.get(item) : undefined;
  const manage = accountsUrl(ws, "apps", issuer);
  const local: Record<string, string | undefined> = {
    drive: setup.driveEnabled !== false ? "/drive" : undefined,
    connections: setup.services?.connections ? "/connections" : undefined,
    billing: manager ? "/billing" : undefined,
    cards: setup.services?.cards ? accountsUrl(ws, "cards", issuer) : undefined,
    messaging: setup.services?.messaging ? issuer + "/messaging" : undefined,
    collab: setup.driveEnabled !== false ? "/drive" : undefined,
    govern: "/governance",
    candor: "https://candor.sh/",
    mcp: "/mcp",
    accounts: issuer,
  };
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
              {installed.includes(item) && local[item] &&
                <a className="orbit-button" href={local[item]}>{item === "collab" ? "Open file discussions" : "Open " + label(item)}<ArrowUpRight/></a>}
              {available.includes(item) && <a className="orbit-button"
                href={issuer + "/install?" + new URLSearchParams({ app: item, org: ws.slug })}>Review installation<ShieldCheck/></a>}
              {product?.domain && <a className="orbit-button" data-variant="outline" href={"https://" + product.domain}>
                Visit {product.name}<ArrowUpRight/></a>}
            </div>
            <section className="desk-surface">
              <header><h2>Workspace access</h2></header>
              <p>{installed.includes(item) ? "Installed in " + ws.name + ". Each client and user still needs separate permissions."
                : available.includes(item) ? "This app is available for review. No access is granted until an administrator finishes the installation."
                : tools.includes(item) ? "This tool catalog is for reference. No installation is listed in " + ws.name + "."
                : "No installation is listed in this workspace."}</p>
              {installed.includes(item) && <a href={manage.split("#")[0] + "#app-" + encodeURIComponent(item)} className="desk-item"><Boxes/><span>Review installation</span><ArrowUpRight/></a>}
              {installed.includes(item) && <a className="desk-item" href={issuer + "/mcp-permissions?" + new URLSearchParams({ org: ws.slug, app: item })}><Link2/><span>Review assistant access</span><ArrowUpRight/></a>}
              {services.has(item) && <Link className="desk-item" to={"/mcp?view=tools&app=" + encodeURIComponent(item)}>
                <Folder/><span>Browse {services.get(item)} tools</span><ChevronRight/></Link>}
            </section>
          </article>
        </> : <>
          <div className="view-title"><h1>Your apps</h1><p>Open an installed app or explore the Admetos ecosystem.</p></div>
          <div className="activity-controls">
            <input type="search" value={search} placeholder="Search apps" aria-label="Search apps" className="orbit-field" onChange={e => find(e.target.value)}/>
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
                <span><strong>{label(app)}</strong><small>{jobs[app] || catalog.get(app)?.tagline || "View app details"}</small></span>
                <ChevronRight size={15}/>
              </Link>)}
            </div>
          </section>)}
        </>}
      </div>
    </div>
  </>;
}
