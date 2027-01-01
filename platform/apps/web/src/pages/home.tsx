import { Link } from "react-router";
import { ArrowRight, ArrowUpRight, ChevronRight, CircleCheck, FileBox, FolderOpen, LayoutGrid, ShieldCheck, UsersRound } from "lucide-react";
import { hosts } from "../apollo/clients";
import { PageHead } from "../components/data";
import { FeedRow } from "../components/feed";
import { Load } from "../components/load";
import { BrandLogo } from "../components/brand-logo";
import { useResource } from "../lib/data";
import { appName } from "../lib/format";
import { ISSUER, accountsUrl } from "../lib/links";
import { useShell } from "../shell";

function Activity() {
  const work = useResource("work:everything", c => c.work("everything"));
  return <section className="desk-surface">
    <header><h2>Latest activity</h2><Link to="/work">View activity<ChevronRight size={15}/></Link></header>
    <Load r={work} rows={4}>{({ items }) =>
      items.length ? <div>{items.slice(0,6).map(w => <FeedRow key={w.id} w={w}/>)}</div>
        : <div className="desk-quiet"><FileBox size={24}/><h3>No activity yet</h3><p>Events from installed apps will appear here.</p>
          <Link className="orbit-link" to="/apps">Explore apps<ArrowRight size={14}/></Link></div>
    }</Load>
  </section>;
}

export function HomePage() {
  const { viewer, setup } = useShell();
  if (!viewer || !setup) return null;
  const { workspace, person } = viewer;
  const manager = workspace.role !== "member";
  const issuer = setup.issuer || ISSUER;
  const choose = issuer + "/connect?org=" + encodeURIComponent(workspace.slug);
  const first = person.name.trim().split(/\s+/)[0];
  const installed = setup.products;
  const ready = setup.done || !manager;
  const suggestions = manager && !installed.length ? (setup.available ?? []).slice(0, 4) : [];
  return <>
    <PageHead title="Home" actions={
      <Link className="orbit-button" data-size="sm" data-variant="outline" to="/apps"><LayoutGrid/>Apps</Link>
    }/>
    <div className="panel-scroll">
      <div className="page desk">
        <header className="desk-heading">
          <div><h1>{first ? (ready ? "Welcome back, " : "Welcome, ") + first : workspace.name}</h1>
            <p>{workspace.personal ? "Your personal workspace" : workspace.name} · {workspace.slug}</p>
          </div>
          {manager && <Link to="/welcome" className="orbit-link">{ready ? "Workspace setup" : "Finish setup"}<ArrowRight size={15}/></Link>}
        </header>
        <section className="desk-invite">
          <div>
            <h2>{ready ? "Bring your assistant into " + workspace.name : "Set up your workspace"}</h2>
            <p>{ready ? "Choose an assistant and decide which tools it can use. Review each connection in Accounts."
              : "Name the workspace and register your first agent. You can choose apps after setup."}</p>
            <div><Link to={ready ? "/mcp" : "/welcome"} className="orbit-button">
              {ready ? "Connect an assistant" : "Start setup"}<ArrowRight/></Link>
              <a href={choose} className="desk-text-link">Review access<ArrowUpRight size={14}/></a></div>
          </div>
          <div className="desk-network">
            <div aria-hidden="true"><img src="/brand-mark-96.png" width={54} height={54} alt=""/></div>
            {hosts.filter(h => h.id !== "kit" && h.id !== "grok-cli").map(host =>
              <Link to={"/mcp?client=" + host.id} key={host.id} aria-label={"Set up " + host.title} title={host.title}>
                <img data-client={host.id} src={host.mark} alt="" width={25} height={25}/>
              </Link>)}
          </div>
        </section>
        <nav className="desk-actions" aria-label="Workspace shortcuts">
          {setup.driveEnabled !== false && <Link to="/drive"><FolderOpen/><span>Open Drive</span><ArrowRight/></Link>}
          <Link to="/mcp?view=tasks"><CircleCheck/><span>Plan a task</span><ArrowRight/></Link>
          {setup.services?.approvals
            ? <a href={accountsUrl(workspace, "approvals", issuer)}><ShieldCheck/><span>Check approvals</span><ArrowUpRight/></a>
            : <Link to="/governance"><ShieldCheck/><span>Review permissions</span><ArrowRight/></Link>}
          {!workspace.personal && <Link to="/org"><UsersRound/><span>View members</span><ArrowRight/></Link>}
        </nav>
        <div className="desk-sections">
          <Activity/>
          <section className="desk-surface">
            <header><h2>{suggestions.length ? "Add your first app" : "Installed apps"}</h2><Link to="/apps">All apps<ChevronRight size={15}/></Link></header>
            {suggestions.length ? <>
              <p>Review what each app can access before you install it in {workspace.name}.</p>
              {suggestions.map(app => <Link className="desk-item" key={app.id} to={"/apps?app=" + encodeURIComponent(app.id)}>
                <BrandLogo brand={app.id} size={29}/><span>{app.name}</span><ChevronRight size={15}/>
              </Link>)}
            </> : installed.length ? installed.slice(0,6).map(id =>
              <Link className="desk-item" key={id} to={"/apps?app=" + encodeURIComponent(id)}>
                <BrandLogo brand={id} size={29}/><span>{appName(id)}</span><ChevronRight size={15}/>
              </Link>)
              : <div className="desk-quiet"><LayoutGrid size={24}/><h3>No installed apps</h3>
                <p>{manager ? "Choose an available app and review its access." : "Ask an owner to add apps to this workspace."}</p>
                <Link to="/apps" className="orbit-link">Open the directory<ArrowRight size={14}/></Link></div>}
          </section>
        </div>
      </div>
    </div>
  </>;
}
